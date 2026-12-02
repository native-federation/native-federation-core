import * as path from 'path';
import type { IoPort } from '../../../domain/utils/io-port.contract.js';
import type {
  NFBuildAdapter,
  NFBundleOptions,
  NFBundleOutput,
} from '../../../domain/core/build-adapter.contract.js';
import { isScript } from '../../../utils/script-file.js';

export interface FakeBuildAdapter extends NFBuildAdapter {
  readonly calls: {
    setup: Array<{ name: string; options: NFBundleOptions }>;
    build: Array<{ name: string; modifiedFiles?: string[] }>;
    dispose: Array<string | undefined>;
  };
}

// A result without `kind` is reported the way a real adapter classifies its outputs: one with
// `entry`, or named after an entry point's outName, is that entry; any other script is a chunk,
// and the rest (source maps included) are assets. Set `kind` to report anything else.
export type FakeResult = { fileName: string; kind?: NFBundleOutput['kind']; entry?: string };
type ResultsFor = FakeResult[] | ((name: string) => FakeResult[]);

// When `results` is omitted, `build()` echoes the most recent `setup()` for that
// name (one result per entry point); with `io`, those files are also written, with `contents`
// (default `export {};`). `inputs` is reported on every build, `[]` by default.
export function createFakeBuildAdapter(
  options: {
    io?: IoPort;
    results?: ResultsFor;
    contents?: (fileName: string) => string;
    inputs?: (name: string) => string[];
  } = {}
): FakeBuildAdapter {
  const calls: FakeBuildAdapter['calls'] = { setup: [], build: [], dispose: [] };
  const contexts = new Set<string>();

  const lastSetup = (name: string) => [...calls.setup].reverse().find(s => s.name === name);

  const echoFromSetup = (name: string): FakeResult[] => {
    const setup = lastSetup(name);
    if (!setup) return [];
    return setup.options.entryPoints.map(ep => ({
      fileName: path.join(setup.options.outdir, ep.outName),
    }));
  };

  const classify = (name: string, result: FakeResult): NFBundleOutput => {
    if (result.kind) return result as NFBundleOutput;
    if (result.entry !== undefined) return { ...result, kind: 'entry', entry: result.entry };
    const base = path.basename(result.fileName);
    const entry = lastSetup(name)?.options.entryPoints.find(ep => ep.outName === base);
    if (entry) return { ...result, kind: 'entry', entry: entry.outName };
    return { fileName: result.fileName, kind: isScript(base) ? 'chunk' : 'asset' };
  };

  return {
    externalsCacheKey: { adapter: 'fake' },
    calls,
    async setup(name, opts) {
      calls.setup.push({ name, options: opts });
      contexts.add(name);
    },
    async build(name, opts) {
      calls.build.push({ name, modifiedFiles: opts?.modifiedFiles });
      // Like a real adapter, so a build that skips setup fails the spec instead of returning nothing.
      if (!contexts.has(name)) throw new Error(`build('${name}') without setup`);
      const results = options.results
        ? typeof options.results === 'function'
          ? options.results(name)
          : options.results
        : echoFromSetup(name);
      if (options.io) {
        for (const r of results) {
          options.io.writeText(r.fileName, options.contents?.(r.fileName) ?? 'export {};\n');
        }
      }
      return {
        outputs: results.map(r => classify(name, r)),
        inputs: options.inputs?.(name) ?? [],
      };
    },
    async dispose(name) {
      calls.dispose.push(name);
      if (name === undefined) contexts.clear();
      else contexts.delete(name);
    },
  };
}
