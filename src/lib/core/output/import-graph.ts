import * as path from 'path';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { FileImports, ImportGraph } from '../../domain/core/federation-info.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import type { ModuleNavigator, ResolveScope } from '../../domain/core/providers.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import { stopAtExternals } from '../../config/discovery/walk.js';
import { packagesOf, walkImports } from '../../config/discovery/walk-imports.js';
import { moduleFileOf } from '../../config/select-mappings.js';
import { resolveModuleFile } from '../../utils/module-file.js';
import { getBareImports } from '../build/get-bare-imports.js';
import { packageEntryPoints } from '../build/shared-record.js';
import { toWorkspaceRelative } from '../cache/cache-persistence.js';

interface Deps {
  io: FileReaderPort;
  repo: PackageJsonRepository;
}

type NamedImports = [name: string, imports: string[]];

// `imports` is what each built script imports, by file name.
export function importGraphCore(
  deps: Deps,
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  imports: Record<string, FileImports>
): ImportGraph {
  const { sharedFiles = {}, builtBundles = {}, navigator } = fedOptions.federationCache;
  const bundles = [
    ...Object.values(sharedFiles),
    ...Object.values(builtBundles).map(built => built.files),
  ].map(files =>
    Object.fromEntries(
      files
        .filter(({ fileName }) => imports[fileName])
        .map(({ fileName }) => [fileName, imports[fileName]!])
    )
  );
  // No navigator is opened when nothing is shared or mapped; `sources` is then empty.
  const sources = navigator
    ? [
        ...siblingImports(deps, navigator, config),
        ...entryPointImports(deps.io, navigator, config, fedOptions),
      ]
    : [];
  return {
    bundles: bundles.filter(bundle => Object.keys(bundle).length > 0),
    sources: Object.fromEntries(sources.filter(([, names]) => names.length > 0)),
  };
}

// A package's bundle hides which of its own entry points import each other.
function siblingImports(
  { io, repo }: Deps,
  navigator: ModuleNavigator,
  { shared, platform }: NormalizedFederationConfig
): NamedImports[] {
  const scope = { aliases: {} };
  return Object.values(shared)
    .filter(pkg => Object.keys(pkg.entryPoints).length > 1)
    .flatMap(pkg => {
      const files = new Map(
        packageEntryPoints(pkg, repo, platform).map(
          ({ packageName, entryPoint }) =>
            [packageName, resolveModuleFile(io, entryPoint) ?? entryPoint] as const
        )
      );
      const names = new Map([...files].map(([name, file]) => [file, name] as const));
      return [...files].map(([name, file]): NamedImports => [
        name,
        importedNames(io, navigator, file, names, scope).filter(
          other => files.has(other) && files.get(other) !== file
        ),
      ]);
    });
}

// Core does not build these files, so no bundle shows what they import.
function entryPointImports(
  io: FileReaderPort,
  navigator: ModuleNavigator,
  config: NormalizedFederationConfig,
  { workspaceRoot, entryPoints }: BuildContext
): NamedImports[] {
  const moduleFile = (file: string) => moduleFileOf(io, workspaceRoot, file);
  const exposed = new Set(Object.values(config.exposes).map(({ file }) => moduleFile(file)));
  const names = new Map(
    Object.values(config.sharedMappings)
      .flatMap(pkg => Object.entries(pkg.entryPoints))
      .map(([name, file]) => [moduleFile(file), name] as const)
  );
  // A `paths` alias can point a name the adapter leaves bare at a file.
  const bareNavigator = stopAtExternals(navigator, getBareImports(config));
  const scope = { aliases: navigator.aliases() };
  return entryPoints.flatMap((entryPoint): NamedImports[] => {
    const file = moduleFile(entryPoint);
    if (!file || exposed.has(file)) return [];
    const name = toWorkspaceRelative(workspaceRoot, path.resolve(workspaceRoot, entryPoint));
    return [[name, importedNames(io, bareNavigator, file, names, scope)]];
  });
}

// The names the root's own files import; a file in `names` counts as its name, however it is imported.
function importedNames(
  io: FileReaderPort,
  navigator: ModuleNavigator,
  root: string,
  names: ReadonlyMap<string | null, string>,
  scope: ResolveScope
): string[] {
  const named: ModuleNavigator = {
    ...navigator,
    imports: (from, scope) =>
      navigator.imports(from, scope).map(edge => {
        const name = edge.file && names.get(edge.file);
        return name ? { ...edge, specifier: name, file: null } : edge;
      }),
  };
  return packagesOf(walkImports(io, named, [root], scope));
}
