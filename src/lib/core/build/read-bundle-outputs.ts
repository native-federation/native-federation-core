import path from 'path';
import type { NFBundleOutput, NFBundleResult } from '../../domain/core/build-adapter.contract.js';
import { formatList } from '../../utils/format-list.js';
import { isScript } from '../../utils/script-file.js';

export interface BundleOutputs {
  // Keyed by the EntryPoint.outName each was built from.
  entries: Map<string, string>;
  chunks: string[];
  assets: string[];
}

// The one place a result is read: core never infers from a file name what a file is.
export function readBundleOutputs(
  result: NFBundleResult,
  outNames: readonly string[]
): BundleOutputs {
  // A 4.x adapter returns an array.
  if (!Array.isArray(result?.outputs) || !Array.isArray(result.inputs)) {
    throw new Error('NFBuildAdapter.build must resolve to { outputs, inputs } (NFBundleResult).');
  }
  assertAbsolute(
    'fileName',
    result.outputs.map(output => output.fileName)
  );
  assertAbsolute('input', result.inputs);

  const read: BundleOutputs = { entries: new Map(), chunks: [], assets: [] };
  const seen = new Set<string>();
  for (const output of result.outputs) {
    // Renamed twice, a file finds its source gone the second time.
    if (seen.has(output.fileName)) {
      throw new Error(`NFBuildAdapter.build reported '${output.fileName}' twice.`);
    }
    seen.add(output.fileName);
    switch (output.kind) {
      case 'asset':
        read.assets.push(output.fileName);
        break;
      case 'chunk':
        assertScript(output);
        read.chunks.push(output.fileName);
        break;
      case 'entry':
        assertScript(output);
        if (read.entries.has(output.entry)) {
          throw new Error(
            `NFBuildAdapter.build returned two results for entry '${output.entry}': ` +
              `'${read.entries.get(output.entry)}' and '${output.fileName}'.`
          );
        }
        read.entries.set(output.entry, output.fileName);
        break;
      default: {
        const { fileName, kind } = output as { fileName: string; kind: unknown };
        throw new Error(
          `NFBuildAdapter.build reported '${fileName}' with kind '${String(kind)}'; use 'entry', ` +
            "'chunk' or 'asset'."
        );
      }
    }
  }

  const missing = outNames.filter(outName => !read.entries.has(outName));
  if (missing.length > 0) {
    const reported = [...read.entries.keys()];
    throw new Error(
      `NFBuildAdapter.build reported no output with kind 'entry' and entry ` +
        `${formatList(missing, 3)}; it reported ` +
        `${reported.length > 0 ? `entry ${formatList(reported, 3)}` : 'no entry'}.`
    );
  }

  const asked = new Set(outNames);
  const unasked = [...read.entries.keys()].filter(entry => !asked.has(entry));
  if (unasked.length > 0) {
    throw new Error(
      `NFBuildAdapter.build reported entry ${formatList(unasked, 3)}, which no ` +
        'EntryPoint.outName asks for; report a dynamically imported module as a chunk.'
    );
  }
  return read;
}

// Core rewrites and renames an entry or chunk as a script; anything else is an asset.
function assertScript({ fileName, kind }: NFBundleOutput): void {
  if (isScript(fileName)) return;
  throw new Error(
    `NFBuildAdapter.build reported '${fileName}' with kind '${kind}', but it is not a script; ` +
      "report it as an 'asset'."
  );
}

// A relative path is read against cwd: integrity would skip such a file without a word.
function assertAbsolute(field: 'fileName' | 'input', paths: readonly string[]): void {
  const relative = paths.find(file => !path.isAbsolute(file));
  if (relative !== undefined) {
    throw new Error(
      `NFBuildAdapter.build returned a relative ${field} '${relative}'; it must be absolute.`
    );
  }
}
