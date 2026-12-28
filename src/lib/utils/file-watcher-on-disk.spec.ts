import { execFile } from 'child_process';
import { promisify } from 'util';
import { build } from 'esbuild';
import { describe, expect, it, vi, type TestContext } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createdFilesSource, createNfWatcher } from './file-watcher.js';
import { nodeIo } from './io/node-io-adapter.js';
import { logger } from './logger.js';
import { toPosix } from './path-patterns.js';

const WINDOWS = process.platform === 'win32';
const POLL_INTERVAL = 50;
const UI = 'dist/ui/fesm2022/ui.mjs';

const pause = (ms: number) => new Promise(done => setTimeout(done, ms));

// Real folders and real watches: whether a watch outlives its folder is up to the platform. The
// rules themselves are in file-watcher.spec.ts.
// Node 22.0.0 throws from its own recursive watch when a file under it is deleted.
describe.skipIf(process.version === 'v22.0.0')(
  'createNfWatcher: a watched folder that is replaced',
  { timeout: 30_000 },
  () => {
    const createWorkspace = ({ onTestFinished }: TestContext) => {
      const root = fs.mkdtempSync(path.join(nodeIo.realpath(os.tmpdir()), 'nf-watch-'));
      onTestFinished(() => nodeIo.removeDir(root));
      const at = (rel: string) => path.join(root, rel);
      const save = (rel: string, content: string) => {
        nodeIo.mkdirp(path.dirname(at(rel)));
        nodeIo.writeText(at(rel), content);
      };
      const steps: Record<string, (dir: string, to: string) => unknown> = {
        build(dir) {
          save(`${dir}/package.json`, 'built');
          save(`${dir}/fesm2022/ui.mjs`, 'built');
        },
        remove: dir => nodeIo.removeDir(at(dir)),
        rename: (dir, to) => fs.renameSync(at(dir), at(to)),
        link: (dir, to) => fs.symlinkSync(at(to), at(dir)),
        wait: () => pause(4 * POLL_INTERVAL),
      };
      const run = async (script: string) => {
        for (const step of script.split(', ')) {
          const [name, dir, to] = step.split(' ');
          await steps[name!]!(dir!, to!);
        }
      };
      const watch = (...paths: string[]) => {
        const watcher = createNfWatcher({ pollIntervalMs: POLL_INTERVAL });
        onTestFinished(() => watcher.close());
        watcher.addPaths(paths.map(at));
        const seen = (rel: string) =>
          vi.waitFor(() => expect([...watcher.get()]).toContain(toPosix(at(rel))), {
            timeout: 10_000,
            interval: 20,
          });
        // Until nothing more arrives, so that what follows proves the watch itself is alive.
        const settle = async () => {
          do {
            watcher.clear();
            await pause(150 + 2 * POLL_INTERVAL);
          } while (watcher.get().size);
        };
        return { watcher, seen, settle };
      };
      return { at, save, run, watch };
    };

    // Windows may refuse to rename a folder while one in it is watched, or to make a symlink.
    const swaps: [swap: string, onWindows?: string[]][] = [
      ['remove dist/ui, build dist/ui'],
      ['remove dist/ui, wait, build dist/ui'],
      ['remove dist, build dist/ui'],
      ['build next, rename dist/ui old, rename next dist/ui', ['dist/ui']],
      ['build next/ui, rename dist old, rename next dist', []],
      ['build other, remove dist/ui, link dist/ui other', []],
    ];
    const cases = swaps.flatMap(([swap, onWindows]) =>
      ((WINDOWS && onWindows) || ['dist/ui', UI]).map(watched => ({ swap, watched }))
    );
    it.concurrent.for(cases)(
      'watching $watched, reports "$swap" and later saves',
      async ({ swap, watched }, context) => {
        const { run, save, watch } = createWorkspace(context);
        await run('build dist/ui');
        const { seen, settle } = watch(watched);
        await settle();

        await run(swap);
        await seen(UI);
        await settle();

        save(UI, 'saved');
        await seen(UI);
      }
    );

    // In a busy loop Node's events of the deletion wait, and the check closes the watch.
    it.for([
      { watched: 'dist/ui', busyMs: 0, listed: true },
      { watched: 'dist/ui', busyMs: 3 * POLL_INTERVAL, listed: true },
      // One file: some Node versions report only the first one of a deleted folder.
      { watched: 'dist/ui/fesm2022', busyMs: 3 * POLL_INTERVAL, listed: false },
      { watched: 'dist/ui/package.json', busyMs: 3 * POLL_INTERVAL, listed: true },
    ])(
      'reports once that $watched is deleted, and then another save, busy for $busyMs ms, listed: $listed',
      async ({ watched, busyMs, listed }, context) => {
        const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
        context.onTestFinished(() => warn.mockRestore());
        const { run, save, watch } = createWorkspace(context);
        await run('build dist/ui');
        save('app/main.ts', 'v1');
        const { watcher, seen, settle } = watch(watched, 'app/main.ts');
        await settle();

        // The first build lists the folder.
        if (listed) createdFilesSource(watcher)!.snapshotCreated();
        // So that the check is the next thing the loop runs.
        await new Promise(done => setImmediate(done));
        const removed = run('remove dist/ui');
        const until = Date.now() + busyMs;
        while (Date.now() < until);
        await removed;
        await seen(listed ? 'dist/ui/package.json' : UI);
        await settle();

        save('app/main.ts', 'v2-longer');
        await seen('app/main.ts');
        expect(warn).not.toHaveBeenCalled();
      }
    );

    // In a process of its own, which ends when nothing keeps it alive; its own timers do not.
    it('stays alive while the only folder is gone, and ends when it is closed', async context => {
      const { at } = createWorkspace(context);
      const script = `
        import * as fs from 'fs';
        import { createNfWatcher } from './file-watcher.js';
        const dir = ${JSON.stringify(at('only'))};
        const file = dir + '/a.mjs';
        const write = () => { fs.mkdirSync(dir); fs.writeFileSync(file, ''); };
        const removeAndThen = next => {
          fs.rmSync(dir, { recursive: true });
          setTimeout(next, 400).unref();
        };
        const onChange = () => {
          if (!fs.existsSync(file) || !back) return;
          back = false;
          console.log('back');
          removeAndThen(() => { console.log('closed'); watcher.close(); });
        };
        let back = false;
        write();
        const watcher = createNfWatcher({ pollIntervalMs: 20, onChange });
        watcher.addPaths(dir);
        removeAndThen(() => { back = true; write(); });`;
      await build({
        stdin: { contents: script, resolveDir: import.meta.dirname },
        outfile: at('watch.mjs'),
        bundle: true,
        format: 'esm',
        platform: 'node',
        logLevel: 'error',
      });
      const { stdout } = await promisify(execFile)(process.execPath, [at('watch.mjs')], {
        timeout: 10_000,
      });
      expect(stdout.trim().split('\n')).toEqual(['back', 'closed']);
    });
  }
);
