// What the characterisation rows are written with: an app, its installed packages, and a config that
// exposes src/main.ts.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expect, it, onTestFinished } from 'vitest';
import { characterise as characteriseAt, type Files, type Outcome, type Row } from './harness.js';
import { INTENDED_DIFFS, type IntendedDiffId } from './intended-diffs.js';
import type { ConfigHelpers } from '../../../config/__test-helpers__/config-helpers.js';
import type { FederationConfig } from '../../../domain/config/federation-config.contract.js';

// Each row gets a folder of its own, so no lookup cache can carry one row's packages into another.
// It stays empty: the files live in the harness's memory io.
export function characterise(row: Row): Promise<Outcome> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-characterisation-')));
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  return characteriseAt(row, root);
}

export const AUTO = { singleton: true, strictVersion: true, requiredVersion: 'auto' } as const;

// The app: one exposed entry, src/main.ts, and the dependencies it declares.
export function app(dependencies: Record<string, string>, extra: Files = {}): Files {
  return {
    'package.json': JSON.stringify({ name: 'shell', version: '1.0.0', dependencies }),
    'tsconfig.json': JSON.stringify({ compilerOptions: {} }),
    'federation.config.js': '',
    'src/main.ts': '',
    ...extra,
  };
}

// An installed package: an ESM `exports` package with one entry unless `manifest` says otherwise.
// `files` are relative to the package folder; index.js defaults to an empty module.
export function installed(
  name: string,
  version: string,
  manifest: Record<string, unknown> = {},
  files: Record<string, string> = {},
  at = `node_modules/${name}`
): Files {
  const json = { name, version, type: 'module', exports: { '.': './index.js' }, ...manifest };
  return Object.fromEntries([
    [`${at}/package.json`, JSON.stringify(json)],
    ...Object.entries({ 'index.js': 'export {};', ...files }).map(([file, content]) => [
      `${at}/${file}`,
      content,
    ]),
  ]);
}

// Lazy, so a row that throws while the config evaluates reports it as its outcome.
export const exposing =
  (
    shared: (h: ConfigHelpers) => FederationConfig['shared'],
    extra: Partial<FederationConfig> | ((h: ConfigHelpers) => Partial<FederationConfig>) = {}
  ) =>
  (h: ConfigHelpers): FederationConfig => ({
    name: 'shell',
    exposes: { './Main': './src/main.ts' },
    shared: shared(h),
    ...(typeof extra === 'function' ? extra(h) : extra),
  });

export const intended = (id: IntendedDiffId, title: string, test: () => Promise<void>) =>
  it(`${id}: ${title}`, async () => {
    expect(INTENDED_DIFFS[id]).toBeDefined();
    await test();
  });
