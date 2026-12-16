import * as path from 'path';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import { nodeIo } from './node-io-adapter.js';
import { normalize } from '../normalize.js';
import { logger } from '../logger.js';

export function getPkgFolder(packageName: string): string {
  const parts = packageName.split('/');
  let folder = parts[0]!;
  if (folder.startsWith('@')) {
    folder += '/' + parts[1];
  }
  return folder;
}

export function createPackageJsonRepository(io: FileReaderPort = nodeIo): PackageJsonRepository {
  const readJson = (filePath: string) => JSON.parse(io.readText(filePath).replace(/^\uFEFF/, ''));

  function findDepPackageJson(packageName: string, projectRoot: string): string | null {
    const mainPkgName = getPkgFolder(packageName);
    if (!mainPkgName) throw new Error(`Package.json "${packageName}" is missing`);

    let directory = projectRoot;
    let mainPkgJsonPath = path.join(directory, 'node_modules', mainPkgName, 'package.json');

    while (path.dirname(directory) !== directory) {
      if (io.exists(mainPkgJsonPath)) break;
      // A relative walk ends at './', whose raw dirname '.' never equals it.
      const parent = normalize(path.dirname(directory), true);
      if (parent === directory) break;
      directory = parent;
      mainPkgJsonPath = path.join(directory, 'node_modules', mainPkgName, 'package.json');
    }

    if (!io.exists(mainPkgJsonPath)) {
      logger.verbose(
        'No package.json found for ' + packageName + ' in ' + path.dirname(mainPkgJsonPath)
      );
      return null;
    }
    return mainPkgJsonPath;
  }

  return {
    findDepPackageJson,
    readJson,
    exists: (filePath: string) => io.exists(filePath),
  };
}

export const sharedPackageJsonRepository = createPackageJsonRepository();
