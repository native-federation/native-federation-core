import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { beforeEach, describe, expect, it, onTestFinished, type TestContext, vi } from 'vitest';
import { standInOptions } from '../config/__test-helpers__/stand-in-analyzer.js';
import { withNativeFederation } from '../config/with-native-federation.js';
import type { NFBuildAdapter } from '../domain/core/build-adapter.contract.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { logger } from '../utils/logger.js';
import { EXPOSED_BUNDLE } from '../utils/normalize.js';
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
  // Native, since the temp folder of Windows can have a short name (`RUNNER~1`).
  const dir = fs.mkdtempSync(path.join(nodeIo.realpathNative(os.tmpdir()), 'nf-paths-'));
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

type Config = Parameters<typeof withNativeFederation>[0];

function writeWorkspace(root: string, config: Config, app: string): void {
  writeFiles(root, {
    'package.json': JSON.stringify({ name: 'ws', version: '1.0.0' }),
    'federation.config.mjs': `export default ${JSON.stringify(withNativeFederation(config))};`,
    'app.ts': app,
  });
}

async function start(workspaceRoot: string, adapter: NFBuildAdapter) {
  const fb = await federationBuilder.init({
    options: {
      workspaceRoot,
      outputPath: 'dist',
      federationConfig: 'federation.config.mjs',
      ...standInOptions(nodeIo),
    },
    adapter,
  });
  const published = (name: string) => {
    const { entries } = fb.federationInfo!.shared.find(({ packageName }) => packageName === name)!;
    return nodeIo.readText(path.join(workspaceRoot, 'dist', entries[name]!));
  };
  return { fb, published };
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
    writeFiles(lib, {
      'package.json': JSON.stringify({ name: 'lib', version: '1.0.0', main: 'index.js' }),
      'index.js': `export {};`,
      'impl.js': 'before',
    });
    const config = {
      name: 'app',
      exposes: { './App': './app.ts' },
      shared: { packages: { lib: { requiredVersion: '^1.0.0' } } },
    };
    writeWorkspace(workspaceRoot, config, `import 'lib';`);
    nodeIo.mkdirp(path.dirname(link));
    fs.symlinkSync(lib, link, 'junction');

    // Every bundle holds the library as it is on disk at that moment.
    const libOnDisk = () => {
      const files = fs.readdirSync(lib).map(f => [f, nodeIo.readText(path.join(lib, f))]);
      return `export const lib = ${JSON.stringify(files)};`;
    };
    const adapter = createFakeBuildAdapter({ io: nodeIo, contents: libOnDisk });
    const { fb, published } = await start(workspaceRoot, adapter);
    await fb.build();
    const before = libOnDisk();
    expect(published('lib')).toBe(before);

    changes[change](lib);
    await fb.build({ modifiedFiles: [path.join(workspaceRoot, 'app.ts')] });
    expect(published('lib')).toBe(before);

    const reported = path.join(reportedBy === 'link path' ? link : lib, 'impl.js');
    await fb.build({ modifiedFiles: [reported] });
    expect(published('lib')).toBe(libOnDisk());
  });
});

describe('a mapped library', () => {
  interface Layout {
    workspace?: string;
    libs?: string;
    // How the adapter option spells the workspace.
    open?: (workspace: string, skip: TestContext['skip']) => string;
  }
  const layouts: Record<string, Layout> = {
    'in a workspace opened through a link': {
      open: workspace => {
        const link = `${workspace}-link`;
        fs.symlinkSync(workspace, link, 'junction');
        return link;
      },
    },
    'outside the workspace': { libs: '../libs' },
    'in a folder with spaces and brackets': { workspace: 'My app (v1) [x] {a,b}' },
    'in a workspace opened in another letter case': {
      open: (workspace, skip) => {
        const spelling = workspace.toLowerCase();
        skip(!nodeIo.exists(spelling), 'the disk respects letter case');
        return spelling;
      },
    },
  };

  // A bundler names files as they are on disk, a save names them as the workspace was opened.
  it.for(Object.entries(layouts))(
    'is shared, also when imported by its path, and rebuilt after an edit: %s',
    async ([, { workspace: folder = 'Workspace', libs = 'libs', open }], { skip }) => {
      const workspace = path.join(tempDir(), folder);
      const lib = path.join(workspace, libs, 'ui');
      const app = path.join(workspace, 'app.ts');
      const impl = path.join(lib, 'impl.ts');
      const config = {
        name: 'app',
        exposes: { './App': './app.ts' },
        sharedMappings: {
          packages: {
            // With glob, core also has to find the library on disk.
            '@org/*': { entries: { '@org/*': `${libs}/*` }, secondaries: { glob: true } },
          },
        },
      };
      writeWorkspace(workspace, config, `import '@org/ui';`);
      writeFiles(lib, {
        'package.json': JSON.stringify({ name: '@org/ui', version: '1.0.0' }),
        'index.ts': `export * from './impl';`,
        'impl.ts': `export const impl = 'before';`,
      });

      const adapter = createFakeBuildAdapter({
        io: nodeIo,
        contents: () => nodeIo.readText(impl),
        inputs: name => (name === EXPOSED_BUNDLE ? [app] : [path.join(lib, 'index.ts'), impl]),
      });
      const opened = open?.(workspace, skip) ?? workspace;
      const { fb, published } = await start(opened, adapter);
      await fb.build();
      expect(published('@org/ui')).toContain('before');
      const exposed = adapter.calls.setup.find(({ name }) => name === EXPOSED_BUNDLE)!;
      expect(exposed.options.resolveMappingImport!(impl, app)).toBe('@org/ui');

      writeFiles(lib, { 'impl.ts': `export const impl = 'after';` });
      await fb.build({ modifiedFiles: [path.join(opened, libs, 'ui/impl.ts')] });
      expect(published('@org/ui')).toContain('after');
      // Both bundles, then only the library: a path core does not recognise counts as a new file, which
      // would rebuild more.
      expect(adapter.calls.build).toHaveLength(3);
    }
  );
});
