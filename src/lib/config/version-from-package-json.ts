import * as path from 'path';
import type { ConfigBuilder } from '../domain/config/config-builders.contract.js';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import { createPackageJsonRepository } from '../utils/io/package-json-repository.js';
import { workspaceRootOf } from './select-packages.js';

/**
 * The `version` of this package.json (default: the workspace root's), relative to the workspace
 * root, read when the build starts; a missing file or one without a version fails the build.
 */
export const versionFromPackageJson = (file = 'package.json'): ConfigBuilder<string> =>
  versionFromPackageJsonCore(nodeIo, file);

export function versionFromPackageJsonCore(
  io: FileReaderPort,
  file: string
): ConfigBuilder<string> {
  return {
    get: async context => {
      const absolute = path.resolve(workspaceRootOf(context, 'versionFromPackageJson'), file);
      if (!io.isFile(absolute)) throw new Error(`Could not resolve '${absolute}'.`);
      const version: unknown = createPackageJsonRepository(io).readJson(absolute).version;
      if (typeof version === 'string' && version) return version;
      throw new Error(
        `${absolute} has no version. Add one there, or set version to a string such as '1.2.3'.`
      );
    },
  };
}
