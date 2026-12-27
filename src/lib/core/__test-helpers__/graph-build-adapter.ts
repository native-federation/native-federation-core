import * as path from 'path';
import type { IoPort } from '../../domain/utils/io-port.contract.js';
import type {
  NFBuildAdapter,
  NFBundleOptions,
  NFBundleResult,
} from '../../domain/core/build-adapter.contract.js';

// A bundler over the import graph of plain sources, enough to show what a rebuild must redo:
// - a relative static import goes to the resolver the bundle's setup received: a rewrite stays a
//   bare import, a decline inlines the file and makes it an input;
// - `./foo` resolves like a bundler: the file, `foo.ts`, `foo.js`, then `foo/index.ts`;
// - `#name` resolves through the `imports` of the nearest package.json, which it does not list, like
//   a bundler that does not report it: core adds it;
// - `import.meta.glob('<pattern>')` inlines every match, sorted;
// - `// embed: <path>` copies a file in at compile time without listing it (the author-coupling
//   Limit: a template or a const enum another package owns);
// - a relative `import()` splits its target into a chunk, `chunk-<basename>.js`, never asked; a bare
//   specifier is left as written.
// A module's output (an entry or a chunk) is one comment line per inlined file holding its text,
// then its bare imports and chunk imports, so any change to what it inlined or rewrote changes its
// bytes.
export interface GraphAdapterOptions {
  io: IoPort;
  // A file every build reads, as a tsconfig; listed or not in `inputs`.
  readsConfig?: { file: string; listed: boolean };
  // Reuses the last answer for an importer until a build is told of it in `modifiedFiles`; 'always'
  // reuses it then too.
  cachesResolutions?: boolean | 'always';
  // Keeps the text a bundle last read of a file until a build is told of it in `modifiedFiles`.
  cachesSources?: boolean;
}

const STATIC =
  /(?:^|[\s;])(?:import|export)\s[^'";]*?from\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]/g;
const DYNAMIC = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
const GLOB = /\bimport\.meta\.glob\(\s*['"]([^'"]+)['"]\s*\)/g;
const EMBED = /^\/\/ embed: (.+)$/gm;

export function createGraphBuildAdapter(options: GraphAdapterOptions): NFBuildAdapter {
  const { io } = options;
  const setups = new Map<string, NFBundleOptions>();
  const answers = new Map<string, string | null>();
  const sources = new Map<string, string>();

  const resolveFile = (base: string): string => {
    const found = [base, `${base}.ts`, `${base}.js`, path.join(base, 'index.ts')].find(file =>
      io.isFile(file)
    );
    if (!found) throw new Error(`Cannot resolve ${base}`);
    return found;
  };

  const resolveHash = (specifier: string, importer: string): string => {
    let dir = path.dirname(importer);
    while (!io.isFile(path.join(dir, 'package.json'))) dir = path.dirname(dir);
    const target = JSON.parse(io.readText(path.join(dir, 'package.json'))).imports[specifier];
    return resolveFile(path.join(dir, target));
  };

  const build = async (
    name: string,
    opts?: { modifiedFiles?: string[] }
  ): Promise<NFBundleResult> => {
    const setup = setups.get(name);
    if (!setup) throw new Error(`build('${name}') without setup`);
    const inputs = new Set<string>();
    // An empty or missing modifiedFiles says nothing of what changed: no cache is trusted.
    const told = opts?.modifiedFiles ?? [];
    const trusted = told.length > 0;
    // Whether the build reads the file or not: core tells of a change once.
    for (const file of told) {
      sources.delete(`${name}\0${file}`);
      if (options.cachesResolutions === 'always') continue;
      for (const key of answers.keys()) {
        if (key.startsWith(`${name}\0${file}\0`)) answers.delete(key);
      }
    }
    const read = (file: string) => {
      inputs.add(file);
      const key = `${name}\0${file}`;
      if (!options.cachesSources || !trusted || !sources.has(key)) {
        sources.set(key, io.readText(file));
      }
      return sources.get(key)!;
    };
    const config = options.readsConfig && io.readText(options.readsConfig.file);
    if (options.readsConfig?.listed) inputs.add(options.readsConfig.file);

    const outputs: NFBundleResult['outputs'] = [];
    const chunks = new Set<string>();
    const ask = (target: string, importer: string): string | null => {
      const key = `${name}\0${importer}\0${target}`;
      const cached =
        options.cachesResolutions === 'always' || (options.cachesResolutions && trusted);
      if (cached && answers.has(key)) return answers.get(key)!;
      const answer = setup.resolveMappingImport?.(target, importer) ?? null;
      answers.set(key, answer);
      return answer;
    };
    const emit = (entryFile: string, outName: string): string => {
      const lines: string[] = config ? [`// config ${JSON.stringify(config)}`] : [];
      const bare = new Set<string>();
      const seen = new Set<string>();
      const visit = (file: string): void => {
        if (seen.has(file)) return;
        seen.add(file);
        const source = read(file);
        const dir = path.dirname(file);
        lines.push(`// ${file} ${JSON.stringify(source)}`);
        for (const [, embedded] of source.matchAll(EMBED)) {
          lines.push(`// embedded ${JSON.stringify(io.readText(path.resolve(dir, embedded!)))}`);
        }
        for (const [, pattern] of source.matchAll(GLOB)) {
          for (const match of io.globFiles(pattern!, { cwd: dir }).sort()) {
            visit(path.resolve(dir, match));
          }
        }
        for (const [, dynamic] of source.matchAll(DYNAMIC)) {
          if (!dynamic!.startsWith('.')) {
            bare.add(`import(${JSON.stringify(dynamic)});`);
            continue;
          }
          const target = resolveFile(path.resolve(dir, dynamic!));
          const chunk = `chunk-${path.basename(target, path.extname(target))}.js`;
          if (!chunks.has(chunk)) {
            chunks.add(chunk);
            outputs.push({ fileName: emit(target, chunk), kind: 'chunk' });
          }
          bare.add(`import(${JSON.stringify(`./${chunk}`)});`);
        }
        for (const [, from, sideEffect] of source.matchAll(STATIC)) {
          const specifier = (from ?? sideEffect)!;
          if (specifier.startsWith('#')) {
            visit(resolveHash(specifier, file));
          } else if (!specifier.startsWith('.')) {
            bare.add(`import ${JSON.stringify(specifier)};`);
          } else {
            const target = resolveFile(path.resolve(dir, specifier));
            const rewrite = ask(target, file);
            if (rewrite) bare.add(`import ${JSON.stringify(rewrite)};`);
            else visit(target);
          }
        }
      };
      visit(entryFile);

      const out = path.join(setup.outdir, outName);
      io.writeText(out, [...lines, ...[...bare].sort(), 'export {};', ''].join('\n'));
      return out;
    };
    for (const { fileName, outName } of setup.entryPoints) {
      outputs.push({
        fileName: emit(resolveFile(fileName), outName),
        kind: 'entry',
        entry: outName,
      });
    }
    return { outputs, inputs: [...inputs] };
  };

  return {
    sharedCacheKey: { adapter: 'graph' },
    async setup(name, opts) {
      io.mkdirp(opts.outdir);
      setups.set(name, opts);
    },
    build,
    async dispose(name) {
      if (name === undefined) setups.clear();
      else setups.delete(name);
    },
  };
}
