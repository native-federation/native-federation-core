import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { standInOptions } from '../config/__test-helpers__/stand-in-analyzer.js';
import { withNativeFederation } from '../config/with-native-federation.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { logger } from '../utils/logger.js';
import { createFakeBuildAdapter } from './build/__test-helpers__/fake-build-adapter.js';
import { federationBuilder } from './federation-builder.js';

// Whole builds in a temp folder, for how core reads paths: links, deleted files and spellings behave
// differently in the in-memory port.

beforeEach(() => {
  for (const level of ['info', 'notice', 'measure'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(nodeIo.realpath(os.tmpdir()), 'nf-paths-'));
  onTestFinished(() => nodeIo.removeDir(dir));
  return dir;
}

// Every file gets the same time, so a rebuild comes from the reported path and not from a newer file.
function writeFiles(root: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    nodeIo.mkdirp(path.dirname(file));
    nodeIo.writeText(file, text);
    fs.utimesSync(file, 1, 1);
  }
}

describe('a linked shared package outside the workspace', () => {
  const changes = {
    edit: (lib: string) => writeFiles(lib, { 'impl.js': 'after' }),
    delete: (lib: string) => nodeIo.remove(path.join(lib, 'impl.js')),
  };

  it.each([
    ['edit', 'real path'],
    ['edit', 'link path'],
    ['delete', 'real path'],
    ['delete', 'link path'],
  ] as const)('is rebuilt after a file changed: %s, by %s', async (change, reportedBy) => {
    const base = tempDir();
    const workspaceRoot = path.join(base, 'ws');
    const lib = path.join(base, 'lib');
    const link = path.join(workspaceRoot, 'node_modules/lib');
    const config = withNativeFederation({
      name: 'app',
      exposes: { './App': './app.ts' },
      shared: { packages: { lib: { requiredVersion: '^1.0.0' } } },
    });
    writeFiles(lib, {
      'package.json': JSON.stringify({ name: 'lib', version: '1.0.0', main: 'index.js' }),
      'index.js': `export {};`,
      'impl.js': 'before',
    });
    writeFiles(workspaceRoot, {
      'package.json': JSON.stringify({ name: 'ws', version: '1.0.0' }),
      'federation.config.mjs': `export default ${JSON.stringify(config)};`,
      'app.ts': `import 'lib';`,
    });
    nodeIo.mkdirp(path.dirname(link));
    fs.symlinkSync(lib, link, 'junction');

    // Every bundle holds the library as it is on disk at that moment.
    const libOnDisk = () => {
      const files = fs.readdirSync(lib).map(f => [f, nodeIo.readText(path.join(lib, f))]);
      return `export const lib = ${JSON.stringify(files)};`;
    };
    const fb = await federationBuilder.init({
      options: {
        workspaceRoot,
        outputPath: 'dist',
        federationConfig: 'federation.config.mjs',
        ...standInOptions(nodeIo),
      },
      adapter: createFakeBuildAdapter({ io: nodeIo, contents: libOnDisk }),
    });
    const published = () => {
      const file = fb.federationInfo.shared[0]!.entries['lib']!;
      return nodeIo.readText(path.join(workspaceRoot, 'dist', file));
    };
    await fb.build();
    const before = libOnDisk();
    expect(published()).toBe(before);

    changes[change](lib);
    await fb.build({ modifiedFiles: [path.join(workspaceRoot, 'app.ts')] });
    expect(published()).toBe(before);

    const reported = path.join(reportedBy === 'link path' ? link : lib, 'impl.js');
    await fb.build({ modifiedFiles: [reported] });
    expect(published()).toBe(libOnDisk());
  });
});
