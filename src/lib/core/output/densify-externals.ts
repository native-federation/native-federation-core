import type {
  DenseSharedInfo,
  FederationInfo,
  SharedInfo,
} from '../../domain/core/federation-info.contract.js';
import { inferPackageFromSecondary } from '../../utils/normalize.js';

export type DenseFederationInfo = Omit<FederationInfo, 'shared'> & { shared: DenseSharedInfo[] };

// One record per package; a build aligns config and versions first, so a package's entries never
// differ in metadata.
export function densifyExternals(
  shared: SharedInfo[],
  // The package of each mapping import; any other name is grouped under its npm package.
  mappingPackages: ReadonlyMap<string, string>
): DenseSharedInfo[] {
  const result: DenseSharedInfo[] = [];
  const groupIndex = new Map<string, number>();

  for (const entry of shared) {
    const { outFileName, packageName, dev, ...meta } = entry;
    const parent = mappingPackages.get(packageName) ?? inferPackageFromSecondary(packageName);
    // Denylist, so a field added to SharedInfo later splits groups instead of being dropped.
    const sig = JSON.stringify(meta, Object.keys(meta).sort());
    const key = parent + ' ' + sig;

    const existing = groupIndex.get(key);
    if (existing === undefined) {
      const dense: DenseSharedInfo = {
        ...meta,
        packageName: parent,
        entries: { [packageName]: outFileName },
      };
      if (dev !== undefined) dense.dev = dev;

      groupIndex.set(key, result.length);
      result.push(dense);
    } else {
      result[existing]!.entries[packageName] = outFileName;
    }
  }

  return result;
}
