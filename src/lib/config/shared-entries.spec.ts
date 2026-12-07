import { describe, expect, it } from 'vitest';
import { byPackage, sharedEntries } from './shared-entries.js';
import type { SharedEntry } from '../domain/config/dependency-config.contract.js';

const entry = (packageName: string, overrides: Partial<SharedEntry> = {}): SharedEntry => ({
  packageName,
  singleton: true,
  strictVersion: true,
  requiredVersion: '^1.0.0',
  build: 'default',
  platform: 'browser',
  ...overrides,
});

describe('byPackage', () => {
  it('holds the package config and packageJson once, and per entry point only what may differ', () => {
    const packageJson = '/ws/node_modules/rxjs/package.json';
    const shared = byPackage([
      ['rxjs', entry('rxjs', { packageJson })],
      ['rxjs/operators', entry('rxjs', { packageJson, platform: 'node', prune: false })],
      [
        'my-lib',
        entry('my-lib', { packageInfo: { entryPoint: '/ws/x.js', version: '1.0.0', esm: true } }),
      ],
    ]);

    expect(shared).toEqual({
      rxjs: {
        singleton: true,
        strictVersion: true,
        requiredVersion: '^1.0.0',
        build: 'default',
        packageJson,
        entryPoints: {
          rxjs: { platform: 'browser' },
          'rxjs/operators': { platform: 'node', prune: false },
        },
      },
      'my-lib': {
        singleton: true,
        strictVersion: true,
        requiredVersion: '^1.0.0',
        build: 'default',
        entryPoints: {
          'my-lib': {
            platform: 'browser',
            packageInfo: { entryPoint: '/ws/x.js', version: '1.0.0', esm: true },
          },
        },
      },
    });
  });

  // Packages follow their first entry point, entry points the order they came in.
  it('orders packages by their first entry point', () => {
    const shared = byPackage([
      ['b', entry('b')],
      ['a/x', entry('a')],
      ['b/y', entry('b')],
    ]);

    expect(Object.keys(shared)).toEqual(['b', 'a']);
    expect(Object.keys(shared['b']!.entryPoints)).toEqual(['b', 'b/y']);
  });
});

it('sharedEntries gives every entry point its package config and name back', () => {
  const entries: Array<[string, SharedEntry]> = [
    ['rxjs', entry('rxjs', { packageJson: '/p.json' })],
    ['rxjs/operators', entry('rxjs', { packageJson: '/p.json', prune: false })],
  ];

  expect(sharedEntries(byPackage(entries))).toEqual(Object.fromEntries(entries));
});
