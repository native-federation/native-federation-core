import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import { type MappingEntry, mappingEntries } from '../../config/mapping-utils.js';
import { normalizePackageName } from '../../utils/normalize.js';

const DEFAULT_MAPPING_BUNDLE = 'mapping-bundle';

export interface MappingBundlePlan {
  bundleName: string;
  chunks: boolean;
  entries: MappingEntry[];
}

interface MappingGroup {
  entries: MappingEntry[];
  chunks?: { value: boolean; setBy: string };
}

/** Single source of truth for mapping -> bundle(name), the counterpart of `planSharedBundles`.
 *  'separate' gives one bundle per entry point, 'package' one per mapping package. A declared
 *  package selects no bundle. */
export function planMappingBundles(config: NormalizedFederationConfig): MappingBundlePlan[] {
  const groups = new Map<string, MappingGroup>();

  for (const entry of mappingEntries(config.sharedMappings)) {
    const { chunks } = entry.package;
    const bundleName = bundleNameFor(entry);
    const group = groups.get(bundleName) ?? { entries: [] };
    group.entries.push(entry);
    if (chunks !== undefined) {
      group.chunks = agreeOnChunks(group, bundleName, chunks, entry.specifier);
    }
    groups.set(bundleName, group);
  }

  return [...groups].map(([bundleName, { entries, chunks }]) => ({
    bundleName,
    chunks: chunks?.value ?? config.chunks,
    entries,
  }));
}

// `chunks` is set per bundle, so the mappings in one must agree; a mapping that leaves it out
// takes whatever the others set.
function agreeOnChunks(
  group: MappingGroup,
  bundleName: string,
  value: boolean,
  mappedImport: string
): MappingGroup['chunks'] {
  const agreed = group.chunks;
  if (!agreed) return { value, setBy: mappedImport };
  if (agreed.value === value) return agreed;
  // A named bundle holds two mappings only when their names spell one bundle name.
  const fix =
    bundleName === DEFAULT_MAPPING_BUNDLE
      ? "or give a mapping outside a declared package a bundle of its own with build: 'separate' or 'package'"
      : 'or rename one paths key: their names differ only in characters a bundle name drops';
  throw new Error(
    `Shared mappings '${agreed.setBy}' (chunks: ${agreed.value}) and '${mappedImport}' ` +
      `(chunks: ${value}) are built in one bundle, '${bundleName}', which can only take one ` +
      `chunks setting. Set the same value, ${fix}.`
  );
}

function bundleNameFor({ package: { build }, specifier, packageName }: MappingEntry): string {
  if (!build) return DEFAULT_MAPPING_BUNDLE;
  return `mapping-${normalizePackageName(build === 'separate' ? specifier : packageName)}`;
}
