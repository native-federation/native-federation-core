import * as path from 'path';
import type { IntegrityMap } from '../../domain/core/federation-info.contract.js';
import type { FileWriterPort } from '../../domain/utils/io-port.contract.js';
import type { NFAdapterOptions } from '../../domain/core/federation-options.contract.js';
import { resolveOutputPath } from '../../utils/output-path.js';

export function writeImportMapCore(
  io: FileWriterPort,
  imports: Record<string, string>,
  fedOption: NFAdapterOptions,
  fileIntegrity: IntegrityMap | undefined
) {
  const importMap: { imports: Record<string, string>; integrity?: IntegrityMap } = { imports };

  if (fileIntegrity) {
    const integrity: IntegrityMap = {};
    for (const url of Object.values(imports)) {
      const sri = fileIntegrity[url];
      if (sri) integrity[url] = sri;
    }
    if (Object.keys(integrity).length > 0) {
      importMap.integrity = integrity;
    }
  }

  const importMapPath = path.join(resolveOutputPath(fedOption), 'importmap.json');
  io.writeText(importMapPath, JSON.stringify(importMap, null, 2));
}
