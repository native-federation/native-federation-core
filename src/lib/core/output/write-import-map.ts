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
  // './' makes each url resolve against the import map's own location, so another host or remote
  // can load this importmap.json from wherever it is served.
  const relative = Object.fromEntries(
    Object.entries(imports).map(([key, file]) => [key, file.startsWith('./') ? file : `./${file}`])
  );
  const importMap: { imports: Record<string, string>; integrity?: IntegrityMap } = {
    imports: relative,
  };

  if (fileIntegrity) {
    // Every script, not only the mapped ones: a relative chunk import is checked by URL too.
    const integrity: IntegrityMap = {};
    for (const [file, sri] of Object.entries(fileIntegrity)) integrity[`./${file}`] = sri;
    if (Object.keys(integrity).length > 0) {
      importMap.integrity = integrity;
    }
  }

  const importMapPath = path.join(resolveOutputPath(fedOption), 'importmap.json');
  io.writeText(importMapPath, JSON.stringify(importMap, null, 2));
}
