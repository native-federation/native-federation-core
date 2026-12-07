import * as path from 'path';
import semver from 'semver';
import type {
  CustomDependencyConfig,
  SharedEntryConfig,
} from '../domain/config/dependency-config.contract.js';
import { matchesName } from '../utils/path-patterns.js';
import { PACKAGE_DEFAULTS } from './select-packages.js';
import { flooredTilde } from './version-lookup.js';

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
): Record<string, SharedEntryConfig> {
  return Object.fromEntries(
    Object.entries(custom).map(([key, cfg]) => {
      assertCustomEntry(key, cfg, packages);
      const { entryPoint, version, esm, prune, ...rest } = cfg;
      const entry: SharedEntryConfig = {
        ...PACKAGE_DEFAULTS,
        ...rest,
        requiredVersion: tildeOn(version),
        version,
        packageInfo: { entryPoint: path.resolve(workspaceRoot, entryPoint), version, esm: !!esm },
        ...(prune === false && { prune }),
      };
      return [key, entry];
    })
  );
}

function assertCustomEntry(
  key: string,
  cfg: CustomDependencyConfig,
  packages: readonly string[]
): void {
  const unknown = Object.keys(cfg).filter(field => !CUSTOM_FIELDS.has(field));
  if (unknown.length > 0) {
    throw new Error(
      `shared.custom '${key}' sets ${unknown.map(f => `'${f}'`).join(', ')}, which a custom ` +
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
        `so one specifier would be published twice. Remove it from custom, or .skip(['${owner}']).`
    );
  }
}

// A custom entry declares no range, so it gets the one `'auto'` falls back to.
const tildeOn = (version: string): string => {
  const valid = semver.valid(version);
  return valid ? flooredTilde(valid) : version;
};
