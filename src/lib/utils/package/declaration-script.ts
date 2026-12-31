import * as path from 'path';
import type { AliasMap, ModuleAnalyzer, Resolve } from '../../domain/core/analyzer.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import { toDiskCaseCore } from '../disk-case.js';
import { resolveModuleFile } from '../module-file.js';
import { findOptimalExport, matchKey } from './exports-resolver.js';

type Platform = 'browser' | 'node';

interface Deps {
  io: FileReaderPort;
  repo: Pick<PackageJsonRepository, 'readJson'>;
}

export interface PlatformAnalyzer extends Omit<ModuleAnalyzer, 'resolver'> {
  /** `platform` only for the files of a shared package; workspace code is built for the browser. */
  resolver: (aliases?: AliasMap, platform?: Platform) => Resolve;
}

const DECLARATION = /\.d\.([mc]?)ts$/;

// An analyzer may name a declaration; what runs is the script it describes. See
// docs/architecture/shared-packages.md.
export function followingDeclarations(deps: Deps, analyzer: ModuleAnalyzer): PlatformAnalyzer {
  // Member by member: spreading a class instance would lose its methods.
  return {
    aliases: tsConfig => analyzer.aliases(tsConfig),
    imports: file => analyzer.imports(file),
    exports: file => analyzer.exports(file),
    onlyForwards: file => analyzer.onlyForwards(file),
    resolver: (aliases, packagePlatform) => {
      const resolve = analyzer.resolver(aliases);
      const platform = packagePlatform ?? 'browser';
      return (specifier, fromFile) => {
        const own = () =>
          specifier.startsWith('#') ? packageImport(deps, specifier, fromFile, platform) : null;
        // No alias applies in a package, so core reads its `imports` first: it knows the platform.
        const file = packagePlatform
          ? (own() ?? resolve(specifier, fromFile))
          : (resolve(specifier, fromFile) ?? own());
        if (!file) return null;
        // The case last: `scriptFor` compares with paths as package.json spells them.
        const script = scriptFor(deps, path.normalize(file), platform);
        // A package file is only read for its bare imports: not worth a `realpath` per import.
        return packagePlatform ? script : toDiskCaseCore(deps.io, script);
      };
    },
  };
}

// The script or declaration a package's own `#name` gives; any other file is the bundler's.
function packageImport(
  deps: Deps,
  name: string,
  fromFile: string,
  platform: Platform
): string | null {
  const nearest = nearestPackage(deps, path.dirname(fromFile));
  if (!nearest) return null;
  const { dir, pkg } = nearest;
  const info = { entryPoint: dir, packageName: '', version: '', esm: true };
  const found = findOptimalExport(matchKey({ ...pkg?.imports }, name), info, platform);
  const file = typeof found === 'object' ? resolveModuleFile(deps.io, found.entryPoint) : null;
  return file && /\.[mc]?[jt]sx?$/.test(file) ? file : null;
}

function scriptFor(deps: Deps, file: string, platform: Platform): string {
  const match = DECLARATION.exec(file);
  if (!match) return file;
  const script = file.slice(0, match.index) + `.${match[1]}js`;
  return deps.io.isFile(script) ? script : (packageScript(deps, file, platform) ?? file);
}

// The script of the entry point whose types name this declaration, as a bundler resolves it.
function packageScript(deps: Deps, declaration: string, platform: Platform): string | undefined {
  const { io } = deps;
  const nearest = nearestPackage(deps, path.dirname(declaration));
  if (!nearest) return undefined;
  const { dir, pkg } = nearest;
  const types = pkg?.types ?? pkg?.typings;
  const exports = pkg?.exports;
  const subpaths =
    exports && typeof exports === 'object' && Object.keys(exports).some(k => k.startsWith('.'))
      ? exports
      : { '.': exports };
  const subpath =
    typeof types === 'string' && path.join(dir, types) === declaration
      ? '.'
      : Object.keys(subpaths).find(
          key => !key.includes('*') && typesNamed(subpaths[key], declaration, dir)
        );
  if (!subpath) return undefined;

  let script: string | undefined;
  if (exports !== undefined) {
    const info = { entryPoint: dir, packageName: '', version: '', esm: true };
    const found = findOptimalExport(subpaths[subpath], info, platform);
    if (typeof found === 'object') script = found.entryPoint;
  } else if (subpath === '.') {
    const field = [pkg.module, pkg.main].find(value => typeof value === 'string' && value);
    script = resolveModuleFile(io, path.join(dir, field ?? 'index.js')) ?? undefined;
  }
  return script && !DECLARATION.test(script) && io.isFile(script) ? script : undefined;
}

// Undefined also when it cannot be read.
function nearestPackage({ io, repo }: Deps, from: string) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const file = path.join(dir, 'package.json');
    if (io.isFile(file)) {
      try {
        return { dir, pkg: repo.readJson(file) };
      } catch {
        return undefined;
      }
    }
    if (path.dirname(dir) === dir) return undefined;
  }
}

function typesNamed(entry: unknown, file: string, dir: string, underTypes = false): boolean {
  if (typeof entry === 'string') return underTypes && path.join(dir, entry) === file;
  if (!entry || typeof entry !== 'object') return false;
  return Object.entries(entry).some(([key, value]) =>
    typesNamed(value, file, dir, underTypes || key === 'types')
  );
}
