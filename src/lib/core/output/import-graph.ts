import * as path from 'path';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { FileImports, ImportGraph } from '../../domain/core/federation-info.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import type { ModuleNavigator, ResolveScope } from '../../domain/core/providers.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import { stopAtExternals } from '../../config/discovery/walk.js';
import { packagesOf, walkImports } from '../../config/discovery/walk-imports.js';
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
  const sources = navigator ? hiddenImports(deps, navigator, config, fedOptions) : [];
  return {
    bundles: bundles.filter(bundle => Object.keys(bundle).length > 0),
    sources: Object.fromEntries(sources.filter(([, names]) => names.length > 0)),
  };
}

// A package's bundle hides which of its own entry points import each other, and core does not build
// the adapter's `entryPoints`.
function hiddenImports(
  { io, repo }: Deps,
  navigator: ModuleNavigator,
  config: NormalizedFederationConfig,
  { workspaceRoot, entryPoints }: BuildContext
): NamedImports[] {
  const moduleFile = (file: string) => {
    const absolute = path.resolve(workspaceRoot, file);
    return resolveModuleFile(io, absolute) ?? absolute;
  };
  const workspaceScope = { aliases: navigator.aliases() };
  const packageScope = { aliases: {} };
  const packages = [
    ...Object.values(config.shared).map(pkg => ({
      scope: packageScope,
      files: new Map(
        packageEntryPoints(pkg, repo, config.platform).map(
          ({ packageName, entryPoint }) => [packageName, moduleFile(entryPoint)] as const
        )
      ),
    })),
    ...Object.values(config.sharedMappings).map(pkg => ({
      scope: workspaceScope,
      files: new Map(
        Object.entries(pkg.entryPoints).map(([name, file]) => [name, moduleFile(file)] as const)
      ),
    })),
  ];
  const names = new Map(
    packages.flatMap(({ files }) => [...files].map(([name, file]) => [file, name] as const))
  );
  // A `paths` alias can point a name the adapter leaves bare at a file.
  const bareNavigator = stopAtExternals(navigator, getBareImports(config));
  // An entry point counts as its name, however it is imported, and the walk stops there.
  const named: ModuleNavigator = {
    ...navigator,
    imports: (from, scope) =>
      bareNavigator.imports(from, scope).map(edge => {
        const name = edge.file && names.get(edge.file);
        return name ? { ...edge, specifier: name, file: null } : edge;
      }),
  };
  const importsOf = (file: string, scope: ResolveScope) =>
    packagesOf(walkImports(io, named, [file], scope));

  const exposed = new Set(Object.values(config.exposes).map(({ file }) => moduleFile(file)));
  return [
    ...packages
      .filter(({ files }) => files.size > 1)
      .flatMap(({ files, scope }) =>
        [...files].map(([name, file]): NamedImports => [
          name,
          importsOf(file, scope).filter(other => files.has(other) && files.get(other) !== file),
        ])
      ),
    ...entryPoints
      .filter(file => !exposed.has(moduleFile(file)))
      .map((file): NamedImports => [
        toWorkspaceRelative(workspaceRoot, path.resolve(workspaceRoot, file)),
        importsOf(moduleFile(file), workspaceScope),
      ]),
  ];
}
