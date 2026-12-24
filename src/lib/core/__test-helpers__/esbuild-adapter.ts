import * as path from 'path';
import * as esbuild from 'esbuild';
import type { NFBuildAdapter } from '../../domain/core/build-adapter.contract.js';
import { toRequireResult } from '../../utils/package/require-result.js';
import { matchesName } from '../../utils/path-patterns.js';

// The smallest adapter over a real bundler that follows docs/architecture/build-adapter.md.
export function createEsbuildAdapter(options: { root: string; minify: boolean }): NFBuildAdapter {
  const { root, minify } = options;
  const contexts = new Map<string, { context: esbuild.BuildContext; outNames: string[] }>();

  return {
    sharedCacheKey: { adapter: 'esbuild', options: { minify } },
    async setup(
      name,
      { entryPoints, bareImports, resolveMappingImport, outdir, chunks, platform }
    ) {
      await contexts.get(name)?.context.dispose();
      const imports: esbuild.Plugin = {
        name: 'imports',
        setup(build) {
          build.onResolve({ filter: /.*/ }, async ({ path: specifier, pluginData, ...from }) => {
            if (from.kind === 'entry-point' || pluginData === 'resolving') return undefined;
            if (bareImports.some(bare => matchesName(specifier, bare))) {
              if (from.kind !== 'require-call') return { path: specifier, external: true };
              const namespace = from.namespace === 'required' ? 'imported' : 'required';
              return { path: specifier, namespace };
            }
            if (from.kind !== 'import-statement' || !specifier.startsWith('.')) return undefined;
            const { kind, importer, resolveDir } = from;
            const found = await build.resolve(specifier, {
              kind,
              importer,
              resolveDir,
              pluginData: 'resolving',
            });
            const mapped = found.path && resolveMappingImport?.(found.path, importer);
            return mapped ? { path: mapped, external: true } : undefined;
          });
          // A `require` of a bare import gets a CommonJS module around an ES one that imports it.
          build.onLoad({ filter: /.*/, namespace: 'required' }, ({ path: specifier }) => ({
            contents: `module.exports = require(${JSON.stringify(specifier)}).result;`,
          }));
          build.onLoad({ filter: /.*/, namespace: 'imported' }, ({ path: specifier }) => ({
            contents: `
              import * as namespace from ${JSON.stringify(specifier)};
              export const result = (${toRequireResult})(namespace);`,
          }));
        },
      };
      const context = await esbuild.context({
        absWorkingDir: root,
        entryPoints: entryPoints.map(({ fileName, outName }) => ({
          in: fileName,
          out: outName.replace(/\.js$/, ''),
        })),
        outdir,
        platform: platform ?? 'browser',
        format: 'esm',
        bundle: true,
        splitting: chunks,
        minify,
        sourcemap: true,
        metafile: true,
        logLevel: 'silent',
        plugins: [imports],
      });
      contexts.set(name, { context, outNames: entryPoints.map(({ outName }) => outName) });
    },
    async build(name) {
      const { context, outNames } = contexts.get(name)!;
      const { inputs, outputs } = (await context.rebuild()).metafile!;
      return {
        inputs: Object.keys(inputs)
          .filter(file => !/^(required|imported):/.test(file))
          .map(file => path.resolve(root, file)),
        outputs: Object.keys(outputs).map(file => {
          const fileName = path.resolve(root, file);
          const entry = path.basename(file);
          if (outNames.includes(entry)) return { fileName, kind: 'entry', entry };
          return { fileName, kind: entry.endsWith('.js') ? 'chunk' : 'asset' };
        }),
      };
    },
    async dispose(name) {
      for (const [key, { context }] of contexts) {
        if (name !== undefined && key !== name) continue;
        contexts.delete(key);
        await context.dispose();
      }
    },
  };
}
