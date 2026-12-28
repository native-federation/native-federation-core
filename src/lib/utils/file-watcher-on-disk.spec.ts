import { execFile } from 'child_process';
import { promisify } from 'util';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createdFilesSource, createNfWatcher } from './file-watcher.js';
import { nodeIo } from './io/node-io-adapter.js';
import { logger } from './logger.js';
import { toPosix } from './path-patterns.js';
import type { NfFileWatcher } from '../domain/utils/file-watcher.contract.js';

const WINDOWS = process.platform === 'win32';
const POLL_INTERVAL = 50;

// Real folders and real watches: whether a watch outlives its folder is up to the platform.
// Node 22.0.0 throws from its own recursive watch when a file under it is deleted.
describe.skipIf(process.version === 'v22.0.0')(
  'createNfWatcher: a watched folder that is replaced',
  () => {
    let root: string;
    let watcher: NfFileWatcher;
    const at = (rel: string) => path.join(root, rel);
    const posix = (rel: string) => toPosix(at(rel));

    const write = (rel: string, content: string) => {
      fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
      fs.writeFileSync(at(rel), content);
    };
    const fill = (content: string, dir = 'dist/ui') => {
      write(`${dir}/package.json`, content);
      write(`${dir}/fesm2022/ui.mjs`, content);
    };
    const remove = (rel: string) => nodeIo.removeDir(at(rel));
    const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
    const seen = (rel: string) =>
      vi.waitFor(() => expect([...watcher.get()]).toContain(posix(rel)), {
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

    beforeEach(() => {
      root = fs.mkdtempSync(path.join(nodeIo.realpath(os.tmpdir()), 'nf-watch-'));
      fill('v1');
      watcher = createNfWatcher({ pollIntervalMs: POLL_INTERVAL });
    });
    afterEach(async () => {
      vi.restoreAllMocks();
      await watcher.close();
      nodeIo.removeDir(root);
    });

    const swaps: [name: string, swap: () => void | Promise<void>, renamed?: string][] = [
      [
        'removed and written at once',
        () => {
          remove('dist/ui');
          fill('v2');
        },
      ],
      [
        'removed, and written later',
        async () => {
          remove('dist/ui');
          await pause(4 * POLL_INTERVAL);
          fill('v2');
        },
      ],
      [
        'removed with its parent',
        () => {
          remove('dist');
          fill('v2');
        },
      ],
      [
        'swapped by a rename',
        () => {
          fill('v2', 'next');
          fs.renameSync(at('dist/ui'), at('old'));
          fs.renameSync(at('next'), at('dist/ui'));
        },
        'dist/ui',
      ],
      [
        'swapped by a rename of its parent',
        () => {
          fill('v2', 'next/ui');
          fs.renameSync(at('dist'), at('old'));
          fs.renameSync(at('next'), at('dist'));
        },
        'dist',
      ],
    ];

    describe.each([
      ['a folder', 'dist/ui', 'dist/ui'],
      ['a tracked file', 'dist/ui/fesm2022/ui.mjs', 'dist/ui/fesm2022'],
    ])('watched as %s', (_, watched, watchedDir) => {
      // Windows may refuse to rename a folder while one in it is watched.
      const possible = swaps.filter(
        ([, , renamed]) => !WINDOWS || !renamed || renamed === watchedDir
      );
      it.each(possible)(
        '%s: reports the swap, and later saves',
        async (_name, swap) => {
          watcher.addPaths(at(watched));
          await settle();

          await swap();
          await seen('dist/ui/fesm2022/ui.mjs');
          await settle();

          write('dist/ui/fesm2022/ui.mjs', 'v3-longer');
          await seen('dist/ui/fesm2022/ui.mjs');
        },
        30_000
      );
    });

    it('reports a file that only the new folder has', async () => {
      watcher.addPaths(at('dist/ui'));
      await settle();

      remove('dist/ui');
      fill('v2');
      await seen('dist/ui/fesm2022/ui.mjs');
      await settle();
      write('dist/ui/fesm2022/added.mjs', '');
      await seen('dist/ui/fesm2022/added.mjs');
    }, 30_000);

    it.skipIf(WINDOWS)(
      'follows a symlink to the folder it is pointed at',
      async () => {
        fill('v2', 'other');
        fs.symlinkSync(at('dist/ui'), at('link'));
        watcher.addPaths(at('link'));
        await settle();

        fs.unlinkSync(at('link'));
        fs.symlinkSync(at('other'), at('link'));
        await seen('link/fesm2022/ui.mjs');
        await settle();
        write('other/fesm2022/ui.mjs', 'v3-longer');
        await seen('link/fesm2022/ui.mjs');
      },
      30_000
    );

    // Node's events of the deletion then wait behind the check, which closes the watch.
    it.each(['dist/ui', 'dist/ui/package.json'])(
      'reports that %s is deleted while the event loop is busy',
      async watched => {
        watcher.addPaths(at(watched));
        await settle();

        // The first build lists the folder.
        createdFilesSource(watcher)!.snapshotCreated();
        // So that the check is the next thing the loop runs.
        await new Promise(done => setImmediate(done));
        remove('dist/ui');
        const until = Date.now() + 3 * POLL_INTERVAL;
        while (Date.now() < until);
        await seen('dist/ui/package.json');
      },
      30_000
    );

    it('stays quiet while a folder is gone, and still reports another save', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      await watcher.close();
      watcher = createNfWatcher({ pollIntervalMs: POLL_INTERVAL, debounceMs: 40 });
      write('app/main.ts', 'v1');
      watcher.addPaths([at('dist/ui'), at('dist/ui/package.json'), at('app/main.ts')]);
      await settle();

      remove('dist/ui');
      await settle();
      await pause(4 * POLL_INTERVAL);
      expect([...watcher.get()]).toEqual([]);

      write('app/main.ts', 'v2-longer');
      await seen('app/main.ts');
      expect(warn).not.toHaveBeenCalled();
    }, 30_000);

    // In a process of its own, which ends when nothing keeps it alive; its own timer does not.
    it.each([
      ['reports it once it is back', `fs.mkdirSync(dir); fs.writeFileSync(file, 'v2');`, 'seen'],
      ['ends when it is closed', `watcher.close();`, ''],
    ])(
      'stays alive while the only folder is gone, and %s',
      async (_, later, output) => {
        const script = `
        import * as fs from 'fs';
        import { createNfWatcher } from './file-watcher.js';
        const dir = ${JSON.stringify(at('only'))};
        const file = dir + '/a.mjs';
        fs.mkdirSync(dir);
        fs.writeFileSync(file, 'v1');
        const onChange = () => {
          if (!fs.existsSync(file)) return;
          console.log('seen');
          watcher.close();
        };
        const watcher = createNfWatcher({ pollIntervalMs: 20, onChange });
        watcher.addPaths(dir);
        fs.rmSync(dir, { recursive: true });
        setTimeout(() => { console.log('later'); ${later} }, 400).unref();`;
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
        expect(stdout.trim().split('\n')).toEqual(['later', output].filter(Boolean));
      },
      20_000
    );
  }
);
