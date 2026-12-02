import type {
  MappingConfigInput,
  SharedMappingConfigs,
  SharedMappingEntry,
  SharedMappingPackageEntry,
  SharedMappingSelection,
} from '../domain/config/federation-config.contract.js';
import { formatDifference } from '../utils/format-list.js';

type PatternEntry = string | [string[], MappingConfigInput];

export interface MappingDeclarations {
  selection: SharedMappingSelection;
  // Pattern -> config, for `[patterns, config]` entries only.
  configs: SharedMappingConfigs;
  // Declared package prefix -> its config.
  packages: SharedMappingConfigs;
}

// No TypeScript in this module: `withNativeFederation` runs while the config evaluates.
export function declareSharedMappings(entries?: SharedMappingEntry[]): MappingDeclarations {
  const { patternEntries, packages } = partitionEntries(entries ?? []);
  const { patterns, configs } = flattenEntries(patternEntries);
  return { selection: { patterns: entries ? patterns : null }, configs, packages };
}

// Declarations select nothing, so they are split off before the patterns are flattened.
function partitionEntries(entries: SharedMappingEntry[]): {
  patternEntries: PatternEntry[];
  packages: SharedMappingConfigs;
} {
  const patternEntries: PatternEntry[] = [];
  const packages: SharedMappingConfigs = Object.create(null);

  for (const entry of entries) {
    if (typeof entry === 'string' || Array.isArray(entry)) {
      patternEntries.push(entry);
      continue;
    }
    if (!isMappingPackageEntry(entry)) {
      throw new Error(
        `Invalid sharedMappings entry ${JSON.stringify(entry)}: expected a pattern, ` +
          `[patterns, config] or { package: '<prefix>', ...config }.`
      );
    }

    const { package: prefix, ...config } = entry;
    if ((config as MappingConfigInput).build !== undefined) {
      throw new Error(
        `Shared mapping package '${prefix}' sets build, which a declared package does not take: ` +
          `its entry points are always built in one bundle.`
      );
    }
    const seen = packages[prefix];
    const difference = seen && formatDifference(seen, config);
    if (difference) {
      throw new Error(
        `Shared mapping package '${prefix}' is declared twice with different configs ` +
          `(${difference}).`
      );
    }
    packages[prefix] = config;
  }

  return { patternEntries, packages };
}

function isMappingPackageEntry(entry: unknown): entry is SharedMappingPackageEntry {
  return (
    typeof entry === 'object' &&
    entry !== null &&
    typeof (entry as { package?: unknown }).package === 'string'
  );
}

function flattenEntries(entries: PatternEntry[]): {
  patterns: string[];
  configs: SharedMappingConfigs;
} {
  const patterns: string[] = [];
  // Prototype-free: patterns are user strings, so `in` must not answer for 'toString' & co.
  const configs: SharedMappingConfigs = Object.create(null);

  for (const entry of entries) {
    if (typeof entry === 'string') {
      patterns.push(entry);
      continue;
    }
    const [keys, config] = entry;
    for (const key of keys) {
      patterns.push(key);
      // Declaration order decides: a later entry never overrides an earlier one.
      if (!(key in configs)) configs[key] = config;
    }
  }

  return { patterns, configs };
}
