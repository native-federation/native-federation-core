import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { standInOptions } from '../config/__test-helpers__/stand-in-analyzer.js';
import { withNativeFederation } from '../config/with-native-federation.js';
import type { DependencyConfig } from '../domain/config/dependency-config.contract.js';
import type { FederationInfo } from '../domain/core/federation-info.contract.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { logger } from '../utils/logger.js';
import { createRealBundlerAdapter } from './__test-helpers__/real-bundler-adapter.js';
import { federationBuilder } from './federation-builder.js';

const manifest = (name: string, fields: object) =>
  JSON.stringify({ name, version: '1.0.0', type: 'module', ...fields });

interface Case {
  platform?: 'browser' | 'node';
  elements?: DependencyConfig;
  files?: Record<string, string>;
}

// `elements` reaches `base/directive.js` only behind `#internals/button.js`, as
// `igniteui-webcomponents` reaches `lit/async-directive.js`.
const inElements = (dir: string, target: unknown) => ({
  [`${dir}/package.json`]: manifest('elements', {
    exports: './index.js',
    imports: { '#internals/*': target },
    dependencies: { base: '^1.0.0' },
  }),
  [`${dir}/index.js`]: `
    export { base } from 'base';
    export { button } from '#internals/button.js';`,
  [`${dir}/internals/button.js`]: `
    import { directive } from 'base/directive.js';
    export const button = [directive];`,
  [`${dir}/other/button.js`]: `export const button = [];`,
});

async function publishedBy({ platform, elements, files }: Case): Promise<string[]> {
  for (const level of ['info', 'notice'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
  const root = fs.mkdtempSync(path.join(nodeIo.realpath(os.tmpdir()), 'nf-package-imports-'));
  onTestFinished(() => nodeIo.removeDir(root));
  const config = withNativeFederation({
    name: 'app',
    platform,
    exposes: { './One': './app/one.ts' },
    shared: { packages: { elements: elements ?? {}, base: {} } },
  });
  const all = {
    'package.json': manifest('workspace', {}),
    'federation.config.mjs': `export default ${JSON.stringify(config)};`,
    'app/one.ts': `export { base, button } from 'elements';`,
    'node_modules/base/package.json': manifest('base', {
      exports: { '.': './index.js', './directive.js': './directive.js', './theme': './theme.css' },
    }),
    'node_modules/base/index.js': `export const base = 1;`,
    'node_modules/base/directive.js': `export const directive = 2;`,
    'node_modules/base/theme.css': '',
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    nodeIo.mkdirp(path.dirname(path.join(root, file)));
    nodeIo.writeText(path.join(root, file), text);
  }

  const fb = await federationBuilder.init({
    options: {
      workspaceRoot: root,
      outputPath: 'dist',
      federationConfig: 'federation.config.mjs',
      ...standInOptions(nodeIo),
    },
    adapter: createRealBundlerAdapter({ root, minify: false }),
  });
  onTestFinished(() => fb.close());
  await fb.build();

  const remoteEntry = nodeIo.readText(path.join(root, 'dist/remoteEntry.json'));
  const { shared } = JSON.parse(remoteEntry) as FederationInfo;
  return Object.keys(shared.find(({ packageName }) => packageName === 'base')!.entries).sort();
}

const NODE_FIRST = { node: './internals/*', default: './other/*' };

it.each<[string, Case]>([
  ['an installed package', { files: inElements('node_modules/elements', './internals/*') }],
  [
    'an installed package, for Node',
    { platform: 'node', files: inElements('node_modules/elements', NODE_FIRST) },
  ],
  [
    'a package placed outside node_modules, for Node',
    {
      platform: 'node',
      elements: { packageJson: 'vendor/elements/package.json' },
      files: inElements('vendor/elements', NODE_FIRST),
    },
  ],
])('shares what only a `#name` reaches in %s', async (_, given) => {
  expect(await publishedBy(given)).toEqual(['base', 'base/directive.js']);
});

it('leaves a stylesheet behind a `#name` to the bundler', async () => {
  const dir = 'node_modules/elements';
  const files = {
    [`${dir}/package.json`]: manifest('elements', { imports: { '#theme': './theme.css' } }),
    [`${dir}/index.js`]: `
      import '#theme';
      export { base } from 'base';
      export const button = 1;`,
    [`${dir}/theme.css`]: `@import "base/theme";`,
  };
  expect(await publishedBy({ files })).toEqual(['base']);
});

it('shares an entry point that only its own package imports, by name', async () => {
  const files = {
    ...inElements('node_modules/elements', './internals/*'),
    'app/one.ts': `export { directive } from 'base/directive.js';`,
    'node_modules/base/directive.js': `export { base as directive } from 'base';`,
  };
  expect(await publishedBy({ files })).toEqual(['base', 'base/directive.js']);
});
