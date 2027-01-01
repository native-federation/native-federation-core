import * as path from 'path';
import * as esbuild from 'esbuild';
import type { NFBuildAdapter } from '../../domain/core/build-adapter.contract.js';
import { matchesName } from '../../utils/path-patterns.js';

// The smallest adapter over a real bundler that follows docs/architecture/build-adapter.md.
export function createRealBundlerAdapter(options: {
  root: string;
  minify: boolean;
}): NFBuildAdapter {
  const { root, minify } = options;
  const contexts = new Map<string, { context: esbuild.BuildContext; outNames: string[] }>();

  return {
    sharedCacheKey: { adapter: 'real-bundler', options: { minify } },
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
            const name = specifier.replace(/(?<=[^./])\/$/, '');
            if (bareImports.some(bare => matchesName(name, bare))) {
              return { path: name, external: true };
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
        inputs: Object.keys(inputs).map(file => path.resolve(root, file)),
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
