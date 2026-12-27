import * as path from 'path';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { DependencyConfig } from '../domain/config/dependency-config.contract.js';

export type PlacedPackages = ReadonlyMap<string, string>;

export function placedPackages(
  io: FileReaderPort,
  entries: Iterable<[string, DependencyConfig]>,
  workspaceRoot: string
): PlacedPackages {
  const placed = new Map<string, string>();
  for (const [key, cfg] of entries) {
    if (cfg.packageJson === undefined) continue;
    const packageJson = path.resolve(workspaceRoot, cfg.packageJson);
    if (!io.isFile(packageJson)) {
      throw new Error(
        `Shared package '${key}' sets packageJson '${cfg.packageJson}', and ${packageJson} ` +
          `is not a file.`
      );
    }
    placed.set(key, packageJson);
  }
  return placed;
}

export function assertNotPlacedMany(cfg: object, where: string): void {
  if (!Object.hasOwn(cfg, 'packageJson')) return;
  throw new Error(
    `${where} sets packageJson, which places one package: set it in ` +
      `.override({ name: { packageJson } }) or on a shared.packages key.`
  );
}
