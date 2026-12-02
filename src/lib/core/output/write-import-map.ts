import * as path from 'path';
import type { IntegrityMap, SharedInfo } from '../../domain/core/federation-info.contract.js';
import type { FileWriterPort } from '../../domain/utils/io-port.contract.js';
import type { NFAdapterOptions } from '../../domain/core/federation-options.contract.js';
import { CHUNK_PREFIX, toChunkImport } from '../../domain/core/chunk.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { resolveOutputPath } from '../../utils/output-path.js';

export function writeImportMapCore(
  io: FileWriterPort,
  sharedInfo: { externals: SharedInfo[]; chunks?: string[] },
  fedOption: NFAdapterOptions,
  fileIntegrity: IntegrityMap | undefined,
  importPrefix: string
) {
  const imports = sharedInfo.externals.reduce(
    (acc, cur) => {
      return {
        ...acc,
        [cur.packageName]: cur.outFileName,
      };
    },
    {} as Record<string, string>
  );
  for (const file of sharedInfo.chunks ?? []) {
    imports[toChunkImport(file, importPrefix)] = file;
  }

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

export function writeImportMap(
  sharedInfo: { externals: SharedInfo[]; chunks?: string[] },
  fedOption: NFAdapterOptions,
  fileIntegrity?: IntegrityMap,
  importPrefix: string = CHUNK_PREFIX
) {
  writeImportMapCore(nodeIo, sharedInfo, fedOption, fileIntegrity, importPrefix);
}
