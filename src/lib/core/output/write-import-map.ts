import * as path from 'path';
import type {
  ChunkInfo,
  IntegrityMap,
  SharedInfo,
} from '../../domain/core/federation-info.contract.js';
import type { FileWriterPort } from '../../domain/utils/io-port.contract.js';
import type { FederationOptions } from '../../domain/core/federation-options.contract.js';
import { toChunkImport } from '../../domain/core/chunk.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { resolveOutputPath } from '../../utils/output-path.js';

export function writeImportMapCore(
  io: FileWriterPort,
  sharedInfo: { externals: SharedInfo[]; chunks?: ChunkInfo },
  fedOption: FederationOptions,
  fileIntegrity?: IntegrityMap
) {
  const imports = sharedInfo.externals.reduce(
    (acc, cur) => {
      /**
       * relative resolution allows for sharing an importmap while preserving redirects
       * when the browser loads an importmap from a path like /remotes/shared-libraries/importmap.json
       * if the file path is ./abc.js it will go to /remotes/shared-libraries/abc.js
       * while otherwise it will go to my-remote/abc.js (which could be an older version of the library.
       */
      const relativeOutFileName = cur.outFileName.startsWith('./')
        ? cur.outFileName
        : `./${cur.outFileName}`;
      return {
        ...acc,
        [cur.packageName]: relativeOutFileName,
      };
    },
    {} as Record<string, string>
  );
  if (sharedInfo.chunks) {
    Object.values(sharedInfo.chunks).forEach(c => {
      c.forEach(e => {
        const relativeChunkFileName = e.startsWith('./') ? e : `./${e}`;
        const key: string = toChunkImport(e);
        imports[key] = relativeChunkFileName;
      });
    });
  }

  const importMap: { imports: Record<string, string>; integrity?: IntegrityMap } = { imports };

  if (fileIntegrity) {
    const integrity: IntegrityMap = {};
    for (const url of Object.values(imports)) {
      // integrity is keyed by the bare file name, the import map by its './'-relative url
      const sri = fileIntegrity[url.replace(/^\.\//, '')];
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
  sharedInfo: { externals: SharedInfo[]; chunks?: ChunkInfo },
  fedOption: FederationOptions,
  fileIntegrity?: IntegrityMap
) {
  writeImportMapCore(nodeIo, sharedInfo, fedOption, fileIntegrity);
}
