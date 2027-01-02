import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { standInOptions } from '../config/__test-helpers__/stand-in-analyzer.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import type { DependencyConfig } from '../domain/config/dependency-config.contract.js';
import { withNativeFederation } from '../config/with-native-federation.js';
import { createRealBundlerAdapter } from './__test-helpers__/real-bundler-adapter.js';
import { federationBuilder } from './federation-builder.js';

// A record names the version its code has, also when that changes during a session.
// What is compared is the published record with the code in its file.
async function session(packages: Record<string, DependencyConfig>, mapping = {}) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'nf-versions-'));
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const abs = (file: string) => path.join(root, file);
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(abs(file)), { recursive: true });
    fs.writeFileSync(abs(file), text);
    return abs(file);
  };
  // Writes a package whose code names its version, and returns the files a save would report.
  const release = (dir: string, name: string, version: string) => [
    write(
      `${dir}/package.json`,
      JSON.stringify({ name, version, type: 'module', exports: './index.js' })
    ),
    write(`${dir}/index.js`, `export const code = 'code of ${version}';`),
  ];

  write('package.json', JSON.stringify({ name: 'w', version: '1.0.0', type: 'module' }));
  release('node_modules/lib', 'lib', '1.0.0');
  release('linked', 'dep', '1.0.0');
  release('mapped', '@org/m', '1.0.0');
  write(
    'app.ts',
    `import * as lib from 'lib'; import * as dep from 'dep'; import * as m from '@org/m';
     export const app = [lib, dep, m];`
  );
  const config = withNativeFederation({
    name: 'app',
    exposes: { './App': './app.ts' },
    shared: { packages },
    sharedMappings: {
      packages: { '@org/m': { entries: { '@org/m': 'mapped/index.js' }, ...mapping } },
    },
  });
  write('federation.config.mjs', `export default ${JSON.stringify(config)};`);
  const builder = await federationBuilder.init({
    options: {
      workspaceRoot: root,
      outputPath: 'dist',
      federationConfig: 'federation.config.mjs',
      ...standInOptions(nodeIo),
      cacheRoot: '.cache',
      dev: true,
    },
    adapter: createRealBundlerAdapter({ root, minify: false }),
  });
  onTestFinished(() => builder.close());
  await builder.build();

  const published = (name: string) => {
    const record = builder.federationInfo!.shared.find(({ packageName }) => packageName === name)!;
    const text = fs.readFileSync(abs(`dist/${record.entries[name]}`), 'utf8');
    return [record.version, record.requiredVersion, /code of [\w.+-]+/.exec(text)?.[0]];
  };
  return { builder, release, write, published };
}

const LINKED = { packageJson: 'linked/package.json' };
const POOL = { build: 'pool', pool: 'p' } as const;

describe('a version that changes during a session', () => {
  it.each([
    ['a linked edit', { lib: {}, dep: LINKED }, true],
    ['a linked edit in its pool', { lib: POOL, dep: { ...LINKED, ...POOL } }, true],
    ['a build without a list', { lib: {}, dep: LINKED }, false],
  ])('publishes an upgraded package as what it is, on %s', async (_, packages, listed) => {
    const { builder, release, published } = await session(packages);
    release('node_modules/lib', 'lib', '2.0.0');
    const modifiedFiles = release('linked', 'dep', '1.0.1');

    await builder.build(listed ? { modifiedFiles } : {});

    expect(published('lib')).toEqual(['2.0.0', '~2.0.0', 'code of 2.0.0']);
    expect(published('dep')).toEqual(['1.0.1', '~1.0.0', 'code of 1.0.1']);
  });

  it('keeps version and code together while no shared bundle runs', async () => {
    const { builder, release, published } = await session({ lib: {}, dep: LINKED });
    release('node_modules/lib', 'lib', '2.0.0');

    await builder.build({ modifiedFiles: release('mapped', '@org/m', '1.0.1') });

    expect(published('lib')).toEqual(['1.0.0', '~1.0.0', 'code of 1.0.0']);
  });

  // What a library's watch build stamps; '*' admits no prerelease.
  it('follows a linked library into its watch build and out of it', async () => {
    const { builder, release, published } = await session({
      lib: {},
      dep: { ...LINKED, requiredVersion: { declared: '*' } },
    });

    await builder.build({ modifiedFiles: release('linked', 'dep', '0.0.0-watch+1') });
    expect(published('dep')).toEqual(['0.0.0-watch', '~0.0.0-watch', 'code of 0.0.0-watch+1']);

    await builder.build({ modifiedFiles: release('linked', 'dep', '1.1.0') });
    expect(published('dep')).toEqual(['1.1.0', '*', 'code of 1.1.0']);
  });

  it('keeps a version the config overrides', async () => {
    const { builder, release, published } = await session({
      lib: {},
      dep: { ...LINKED, requiredVersion: { version: '1.0.0' } },
    });

    await builder.build({ modifiedFiles: release('linked', 'dep', '2.0.0') });

    expect(published('dep')).toEqual(['1.0.0', '~1.0.0', 'code of 2.0.0']);
  });

  it('recovers on the next save from a package.json that was half written', async () => {
    const { builder, release, write, published } = await session({ lib: {}, dep: LINKED });

    const broken = write('linked/package.json', '');
    await expect(builder.build({ modifiedFiles: [broken] })).rejects.toThrow('Could not read');
    await builder.build({ modifiedFiles: release('linked', 'dep', '1.2.0') });

    expect(published('dep')).toEqual(['1.2.0', '~1.2.0', 'code of 1.2.0']);
  });

  it('reads again after a failed read, also when the repair was not reported', async () => {
    const { builder, release, write, published } = await session({ lib: {}, dep: LINKED });

    const broken = write('linked/package.json', '');
    await expect(builder.build({ modifiedFiles: [broken] })).rejects.toThrow('Could not read');
    release('linked', 'dep', '1.2.0');
    await builder.build({ modifiedFiles: [] });

    expect(published('dep')).toEqual(['1.2.0', '~1.2.0', 'code of 1.2.0']);
  });

  it('rebuilds a mapping saved together with a linked package that fails to build', async () => {
    const { builder, release, write, published } = await session({ lib: {}, dep: LINKED });

    const broken = write('linked/index.js', 'export const = ;');
    const mapped = release('mapped', '@org/m', '1.2.0');
    await expect(builder.build({ modifiedFiles: [broken, ...mapped] })).rejects.toThrow(
      'Build failed'
    );
    await builder.build({ modifiedFiles: release('linked', 'dep', '1.0.1') });

    expect(published('dep')).toEqual(['1.0.1', '~1.0.0', 'code of 1.0.1']);
    expect(published('@org/m')).toEqual(['1.2.0', '~1.2.0', 'code of 1.2.0']);
  });

  it('fails on an upgrade outside a range the config sets, as init does', async () => {
    const { builder, release } = await session({ lib: { requiredVersion: '^1.0.0' }, dep: LINKED });
    release('node_modules/lib', 'lib', '2.0.0');

    const build = builder.build({ modifiedFiles: release('linked', 'dep', '1.0.1') });

    await expect(build).rejects.toThrow("'lib' requires '^1.0.0'");
  });

  it('derives the range again as the config asks', async () => {
    const { builder, release, published } = await session({
      lib: {},
      dep: { ...LINKED, requiredVersion: { range: '^', floor: false } },
    });

    await builder.build({ modifiedFiles: release('linked', 'dep', '2.1.3') });

    expect(published('dep')).toEqual(['2.1.3', '^2.1.3', 'code of 2.1.3']);
  });

  // Not the version of the workspace, whose package.json is the next one up.
  it('fails on a mapping whose package.json is half written, and recovers', async () => {
    const { builder, release, write, published } = await session({ lib: {}, dep: LINKED });

    const broken = write('mapped/package.json', '');
    await expect(builder.build({ modifiedFiles: [broken] })).rejects.toThrow('mapped/package.json');
    await builder.build({ modifiedFiles: release('mapped', '@org/m', '1.2.0') });

    expect(published('@org/m')).toEqual(['1.2.0', '~1.2.0', 'code of 1.2.0']);
  });

  it('fails on a mapping that no longer has a version, as init does', async () => {
    const { builder, write } = await session({ lib: {}, dep: LINKED });
    const root = write('package.json', JSON.stringify({ name: 'w', type: 'module' }));
    const own = write('mapped/package.json', JSON.stringify({ name: '@org/m', type: 'module' }));

    const build = builder.build({ modifiedFiles: [root, own] });

    await expect(build).rejects.toThrow('These shared mapping packages have no version');
  });

  it.each([
    ['its own version', {}, ['2.0.0', '~2.0.0', 'code of 2.0.0']],
    [
      'a version the config sets',
      { requiredVersion: { version: '1.5.0' } },
      ['1.5.0', '~1.5.0', 'code of 2.0.0'],
    ],
  ])('publishes an edited mapping under %s', async (_, mapping, expected) => {
    const { builder, release, published } = await session({ lib: {}, dep: LINKED }, mapping);

    await builder.build({ modifiedFiles: release('mapped', '@org/m', '2.0.0') });

    expect(published('@org/m')).toEqual(expected);
  });
});
