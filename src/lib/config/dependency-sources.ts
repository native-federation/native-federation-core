import * as path from 'path';
import type { PackageJsonRepository } from '../domain/utils/package-json.contract.js';
import { logger } from '../utils/logger.js';

export interface DependencySource {
  range: string;
  // The package.json that declares it.
  packageJson: string;
}

// The `dependencies` of each folder's own package.json; the first folder declaring a name wins.
export function readDependencySources(
  repo: PackageJsonRepository,
  folders: readonly string[]
): Map<string, DependencySource> {
  const sources = new Map<string, DependencySource>();
  for (const folder of folders) {
    const [own] = repo.getPackageJsonFiles(folder, folder);
    if (!own) continue;
    const packageJson = path.join(own.directory, 'package.json');
    const dependencies: Record<string, string> = own.content['dependencies'] ?? {};
    for (const [name, range] of Object.entries(dependencies)) {
      const first = sources.get(name);
      if (!first) {
        sources.set(name, { range, packageJson });
      } else if (first.range !== range) {
        logger.warn(
          `'${name}' is declared as '${first.range}' in ${first.packageJson} and as '${range}' ` +
            `in ${packageJson}; the first projectPath that declares it wins.`
        );
      }
    }
  }
  return sources;
}
