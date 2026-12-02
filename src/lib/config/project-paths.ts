import * as path from 'path';
import { cwd } from 'process';
import { getConfigContext } from './configuration-context.js';
import { nodeIo } from '../utils/io/node-io-adapter.js';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import { toDiskCaseCore } from '../utils/disk-case.js';

// The build's own tsconfig, so sharing and compiling read the same `paths` (core#149). Resolved
// against the workspace root only; both adapters resolve it against the workspace root too.
export function resolveTsConfigCore(
  io: FileReaderPort,
  workspaceRoot: string,
  tsConfig: string
): string {
  const file = path.resolve(workspaceRoot, tsConfig);
  if (!io.isFile(file)) {
    const relative = path.isAbsolute(tsConfig)
      ? ''
      : ' A relative tsConfig is read against the workspace root.';
    throw new Error(
      `The tsconfig '${tsConfig}' resolves to ${file}, which does not exist.${relative}`
    );
  }
  return toDiskCaseCore(io, file);
}

// Without a tsConfig: the alias file next to the package.json nearest the workspace root, then
// nearest cwd. Null when neither has one; such a build has no aliases to share.
export function findAliasFileCore(io: FileReaderPort, workspaceRoot: string): string | null {
  for (const base of new Set([workspaceRoot, toDiskCaseCore(io, cwd())])) {
    const dir = nearestPackageJsonDir(io, base);
    const found =
      dir &&
      ['tsconfig.base.json', 'tsconfig.json']
        .map(file => path.join(dir, file))
        .find(file => io.isFile(file));
    if (found) return found;
  }
  return null;
}

export function findPackageJson(io: FileReaderPort, folder: string): string {
  const dir = nearestPackageJsonDir(io, folder);
  if (dir) return path.join(dir, 'package.json');
  throw new Error(
    'no package.json found. Searched the following folder and all parents: ' + folder
  );
}

function nearestPackageJsonDir(io: FileReaderPort, folder: string): string | undefined {
  for (let dir = folder; ; dir = path.dirname(dir)) {
    if (io.exists(path.join(dir, 'package.json'))) return dir;
    if (path.dirname(dir) === dir) return undefined;
  }
}

// Reads the workspace root from the config context, which is only set while a config evaluates.
export function inferProjectPath(projectPath?: string): string {
  return inferProjectPathCore(nodeIo, projectPath);
}

export function inferProjectPathCore(io: FileReaderPort, projectPath?: string): string {
  const { packageJson, workspaceRoot } = getConfigContext();
  const base = workspaceRoot || toDiskCaseCore(io, cwd());
  if (projectPath) return toDiskCaseCore(io, path.resolve(base, projectPath));
  if (packageJson) return path.dirname(packageJson);
  return base;
}
