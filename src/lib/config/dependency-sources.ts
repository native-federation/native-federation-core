import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import { logger } from '../utils/logger.js';

export interface DependencySource {
  range: string;
  // The package.json that declares it.
  packageJson: string;
}

// The `dependencies` of each package.json file; the first file declaring a name wins. Read on
// every call, so a re-init sees an edit.
export function readDependencySources(
  io: FileReaderPort,
  files: readonly string[]
): Map<string, DependencySource> {
  const repo = createPackageJsonRepository(io);
  const sources = new Map<string, DependencySource>();
  for (const packageJson of files) {
    if (!io.isFile(packageJson)) throw new Error(`Could not resolve '${packageJson}'.`);
    const dependencies: Record<string, string> = repo.readJson(packageJson)['dependencies'] ?? {};
    for (const [name, range] of Object.entries(dependencies)) {
      const first = sources.get(name);
      if (!first) {
        sources.set(name, { range, packageJson });
      } else if (first.range !== range) {
        logger.warn(
          `'${name}' is declared as '${first.range}' in ${first.packageJson} and as '${range}' ` +
            `in ${packageJson}; the first file that declares it wins.`
        );
      }
    }
  }
  return sources;
}
