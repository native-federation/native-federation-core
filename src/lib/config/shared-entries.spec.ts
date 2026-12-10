import { expect, it } from 'vitest';
import { sharedEntries } from './shared-entries.js';
import type { NormalizedSharedDependenciesConfig } from '../domain/config/dependency-config.contract.js';

const config = {
  singleton: true,
  strictVersion: true,
  requiredVersion: '^1.0.0',
  version: '1.0.0',
  build: 'package',
  platform: 'browser',
} as const;

it('sharedEntries gives every entry point its package config and name, without the policy', () => {
  const shared: NormalizedSharedDependenciesConfig = {
    rxjs: {
      ...config,
      packageJson: '/p.json',
      secondaries: { prune: false, include: [], exclude: [] },
      entryPoints: { rxjs: {}, 'rxjs/operators': { prune: false } },
    },
    // A package `exclude` emptied has no entry point to list.
    lib: {
      ...config,
      secondaries: { prune: true, include: [], exclude: ['.'] },
      entryPoints: {},
    },
  };

  expect(sharedEntries(shared)).toEqual({
    rxjs: { ...config, packageJson: '/p.json', packageName: 'rxjs' },
    'rxjs/operators': { ...config, packageJson: '/p.json', packageName: 'rxjs', prune: false },
  });
});
