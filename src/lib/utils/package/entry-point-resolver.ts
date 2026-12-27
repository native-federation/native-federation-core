import * as path from 'path';
import { logger } from '../logger.js';
import { findOptimalExport, resolveExportsEntry, type NotExported } from './exports-resolver.js';
import { getPkgFolder } from '../io/package-json-repository.js';
import type {
  PackageInfo,
  PartialPackageJson,
  PackageJsonRepository,
} from '../../domain/utils/package-json.contract.js';

interface ResolveContext {
  packageName: string;
  version: string;
  esm: boolean;
  mainPkgPath: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mainPkgJson: any;
  relSecondaryPath: string;
  secondaryPkgPath: string;
  secondaryPkgJson: PartialPackageJson | null;
  repo: PackageJsonRepository;
  platform: 'browser' | 'node';
}

// null tries the next strategy; NotExported ends the chain (see
// docs/architecture/package-resolution.md#strategy-chain).
type Strategy = (ctx: ResolveContext) => PackageInfo | NotExported | null;

const base = (ctx: ResolveContext, entryPoint: string, esm: boolean): PackageInfo => ({
  entryPoint,
  packageName: ctx.packageName,
  version: ctx.version,
  esm,
});

const STRATEGIES: Strategy[] = [
  ctx => {
    const entry = resolveExportsEntry(ctx.mainPkgJson?.exports, ctx.relSecondaryPath);
    if (entry === undefined) return null;
    return findOptimalExport(entry, base(ctx, ctx.mainPkgPath, ctx.esm), ctx.platform) ?? null;
  },
  ctx => {
    const field = ctx.secondaryPkgJson?.browser;
    if (ctx.platform !== 'browser' || typeof field !== 'string' || !field) return null;
    const file = path.join(ctx.secondaryPkgPath, field);
    const found = ['', '.js', '.mjs', '.cjs'].map(ext => file + ext).find(p => ctx.repo.exists(p));
    return found ? base(ctx, found, ctx.esm) : null;
  },
  ctx =>
    ctx.mainPkgJson['module'] && ctx.relSecondaryPath === '.'
      ? base(ctx, path.join(ctx.mainPkgPath, ctx.mainPkgJson['module']), true)
      : null,
  ctx =>
    ctx.secondaryPkgJson?.module
      ? base(ctx, path.join(ctx.secondaryPkgPath, ctx.secondaryPkgJson.module), true)
      : null,
  ctx => {
    const cand = path.join(ctx.secondaryPkgPath, 'index.mjs');
    return ctx.repo.exists(cand) ? base(ctx, cand, true) : null;
  },
  ctx =>
    ctx.secondaryPkgJson?.main
      ? base(ctx, path.join(ctx.secondaryPkgPath, ctx.secondaryPkgJson.main), ctx.esm)
      : null,
  ctx => {
    const cand = path.join(ctx.secondaryPkgPath, 'index.js');
    return ctx.repo.exists(cand) ? base(ctx, cand, ctx.esm) : null;
  },
  ctx => {
    const cand = ctx.secondaryPkgPath;
    if (ctx.relSecondaryPath === '.' || !/\.[cm]?js$/.test(cand) || !ctx.repo.exists(cand)) {
      return null;
    }
    // For a `.js` file the nearest `type` decides, not the package's: see isCjsCandidate.
    return base(ctx, cand, cand.endsWith('.mjs'));
  },
  ctx => {
    const cand = ctx.secondaryPkgPath + '.js';
    return ctx.repo.exists(cand) ? base(ctx, cand, ctx.esm) : null;
  },
  ctx => {
    const cand = ctx.secondaryPkgPath + '.mjs';
    return ctx.repo.exists(cand) ? base(ctx, cand, ctx.esm) : null;
  },
];

export function resolvePackageInfo(
  repo: PackageJsonRepository,
  packageName: string,
  directory: string,
  platform: 'browser' | 'node'
): PackageInfo | NotExported | null {
  const mainPkgJsonPath = repo.findDepPackageJson(packageName, directory);
  if (!mainPkgJsonPath) return null;
  return resolveInstalledPackageInfo(repo, packageName, mainPkgJsonPath, platform);
}

export function resolveInstalledPackageInfo(
  repo: PackageJsonRepository,
  packageName: string,
  mainPkgJsonPath: string,
  platform: 'browser' | 'node'
): PackageInfo | NotExported | null {
  const mainPkgName = getPkgFolder(packageName);
  if (!mainPkgName) throw new Error(`Could not resolve "${packageName}" in "${mainPkgJsonPath}"`);

  const mainPkgPath = path.dirname(mainPkgJsonPath);
  const mainPkgJson = repo.readJson(mainPkgJsonPath);

  const version = (mainPkgJson['version'] as string | undefined) ?? '';
  const esm = mainPkgJson['type'] === 'module';

  const pathToSecondary = path.relative(mainPkgName, packageName);
  const relSecondaryPath = !pathToSecondary ? '.' : './' + pathToSecondary.replace(/\\/g, '/');

  const secondaryPkgPath = path.join(mainPkgPath, relSecondaryPath);
  const secondaryPkgJsonPath = path.join(secondaryPkgPath, 'package.json');
  const secondaryPkgJson: PartialPackageJson | null = repo.exists(secondaryPkgJsonPath)
    ? repo.readJson(secondaryPkgJsonPath)
    : null;

  const ctx: ResolveContext = {
    packageName,
    version,
    esm,
    mainPkgPath,
    mainPkgJson,
    relSecondaryPath,
    secondaryPkgPath,
    secondaryPkgJson,
    repo,
    platform,
  };

  for (const strategy of STRATEGIES) {
    const result = strategy(ctx);
    if (result) return result;
  }

  logger.debug('No entry point found for ' + packageName + ' in ' + mainPkgPath);
  return null;
}
