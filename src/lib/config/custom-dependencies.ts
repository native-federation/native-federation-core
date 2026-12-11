import * as path from 'path';
import type { CustomDependencyConfig } from '../domain/config/dependency-config.contract.js';
import { matchesName, toPosix } from '../utils/path-patterns.js';
import { quotedList } from '../utils/format-list.js';
import { withPackageDefaults } from './select-packages.js';
import { derivedRange, exactVersion } from './required-version.js';
import { DEFAULT_SECONDARIES, type ListedPackage } from './package-secondaries.js';

const CUSTOM_FIELDS = new Set([
  'entryPoint',
  'version',
  'esm',
  'prune',
  'singleton',
  'strictVersion',
  'platform',
  'build',
  'pool',
  'chunks',
  'shareScope',
  'preload',
]);

// `packages` is the final set the calls left, so a custom key may reuse a skipped name.
export function customEntries(
  custom: Record<string, CustomDependencyConfig>,
  packages: readonly string[],
  workspaceRoot: string
): ListedPackage[] {
  return Object.entries(custom).map(([key, cfg]) => {
    assertCustomEntry(key, cfg, packages);
    const { entryPoint, esm, prune, ...rest } = cfg;
    const version = exactVersion(
      `shared.custom '${key}' sets version`,
      cfg.version,
      "A custom entry needs one, such as '1.4.2'."
    );
    return {
      name: toPosix(key),
      cfg: {
        ...withPackageDefaults(rest),
        requiredVersion: derivedRange(version, '~', true),
        version,
        ...(prune === false && { prune }),
      },
      custom: { file: path.resolve(workspaceRoot, entryPoint), esm: !!esm },
      entryPoints: [key],
      secondaries: DEFAULT_SECONDARIES,
    };
  });
}

function assertCustomEntry(
  key: string,
  cfg: CustomDependencyConfig,
  packages: readonly string[]
): void {
  const unknown = Object.keys(cfg).filter(field => !CUSTOM_FIELDS.has(field));
  if (unknown.length > 0) {
    throw new Error(
      `shared.custom '${key}' sets ${quotedList(unknown)}, which a custom ` +
        `entry does not take: it is one file, with no package around it. A package with a ` +
        `package.json belongs in fromPackageJson(), placed with .override({ name: { packageJson } }).`
    );
  }
  for (const field of ['entryPoint', 'version'] as const) {
    if (typeof cfg[field] !== 'string' || !cfg[field]) {
      throw new Error(`shared.custom '${key}' needs ${field}.`);
    }
  }
  const owner = packages.find(name => matchesName(key, name));
  if (owner) {
    throw new Error(
      `shared.custom '${key}' is ${owner === key ? '' : 'under '}the shared package '${owner}', ` +
        `so one specifier would be published twice. Remove it from custom, or stop sharing ` +
        `'${owner}' as a package.`
    );
  }
}
