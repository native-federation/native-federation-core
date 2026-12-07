import * as path from 'path';
import type { FileReaderPort } from '../domain/utils/io-port.contract.js';
import type { ExternalConfigInput } from '../domain/config/dependency-config.contract.js';
import { inferPackageFromSecondary } from '../utils/normalize.js';

// Package name -> the absolute package.json a `packageJson` field points it at.
export type PlacedPackages = ReadonlyMap<string, string>;

export function placedPackages(
  io: FileReaderPort,
  entries: Iterable<[string, ExternalConfigInput]>,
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
    placed.set(inferPackageFromSecondary(key), packageJson);
  }
  return placed;
}

// It would point every package the call names at one file.
export function assertNotPlacedMany(cfg: object, where: string): void {
  if (!Object.hasOwn(cfg, 'packageJson')) return;
  throw new Error(
    `${where} sets packageJson, which places one package: set it in ` +
      `.override({ name: { packageJson } }) or on a shared.packages key.`
  );
}
