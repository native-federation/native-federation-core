import * as path from 'path';
import type { ModuleAnalyzer } from '../../domain/core/analyzer.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import type { PackageJsonRepository } from '../../domain/utils/package-json.contract.js';
import { toDiskCaseCore } from '../disk-case.js';
import { resolveModuleFile } from '../module-file.js';
import { findOptimalExport } from './exports-resolver.js';

type Platform = 'browser' | 'node';

interface Deps {
  io: FileReaderPort;
  repo: Pick<PackageJsonRepository, 'readJson'>;
}

const DECLARATION = /\.d\.([mc]?)ts$/;

// An analyzer may name a declaration; what runs is the script it describes. See
// docs/architecture/shared-packages.md.
export function followingDeclarations(
  deps: Deps,
  analyzer: ModuleAnalyzer,
  platform: Platform
): ModuleAnalyzer {
  // Member by member: spreading a class instance would lose its methods.
  return {
    aliases: tsConfig => analyzer.aliases(tsConfig),
    imports: file => analyzer.imports(file),
    session: (roots, resolve) => analyzer.session(roots, resolve),
    resolver: aliases => {
      const resolve = analyzer.resolver(aliases);
      return (specifier, fromFile) => {
        const file = resolve(specifier, fromFile);
        if (!file) return null;
        // The case last: `scriptFor` compares with paths as package.json spells them.
        return toDiskCaseCore(deps.io, scriptFor(deps, path.normalize(file), platform));
      };
    },
  };
}

function scriptFor(deps: Deps, file: string, platform: Platform): string {
  const match = DECLARATION.exec(file);
  if (!match) return file;
  const script = file.slice(0, match.index) + `.${match[1]}js`;
  return deps.io.isFile(script) ? script : (packageScript(deps, file, platform) ?? file);
}

// The script of the entry point whose types name this declaration, as a bundler resolves it.
function packageScript(
  { io, repo }: Deps,
  declaration: string,
  platform: Platform
): string | undefined {
  const pkgJsonPath = nearestPackageJson(io, path.dirname(declaration));
  if (!pkgJsonPath) return undefined;
  let pkg;
  try {
    pkg = repo.readJson(pkgJsonPath);
  } catch {
    return undefined;
  }
  const dir = path.dirname(pkgJsonPath);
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

function nearestPackageJson(io: FileReaderPort, dir: string): string | undefined {
  for (let current = dir; ; current = path.dirname(current)) {
    const candidate = path.join(current, 'package.json');
    if (io.isFile(candidate)) return candidate;
    if (path.dirname(current) === current) return undefined;
  }
}

function typesNamed(entry: unknown, file: string, dir: string, underTypes = false): boolean {
  if (typeof entry === 'string') return underTypes && path.join(dir, entry) === file;
  if (!entry || typeof entry !== 'object') return false;
  return Object.entries(entry).some(([key, value]) =>
    typesNamed(value, file, dir, underTypes || key === 'types')
  );
}
