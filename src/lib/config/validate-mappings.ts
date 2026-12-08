import * as path from 'path';
import type { ResolvedMappingPackages } from '../domain/config/federation-config.contract.js';
import { declaredPackageOf, mappingEntries } from './mapping-utils.js';
import { matchesName, matchesWildcard, parseWildcard, toPosix } from '../utils/path-patterns.js';
import { logger } from '../utils/logger.js';
import { inferPackageFromSecondary } from '../utils/normalize.js';
import { formatList } from '../utils/format-list.js';

/**
 * A trailing `.js`/`.ts`/... is a file import and resolves; any other dot in the last segment
 * (`helper.service`, `lib.v2`) does not. Kept identical to the Angular adapter's
 * `checkForInvalidImports` so the two cannot disagree about what is shareable.
 */
const IMPORTABLE_EXTENSIONS = new Set(['mjs', 'js', 'mts', 'ts', 'jsx', 'tsx', 'json']);

/** Offenders named in the thrown message; the warnings enumerate all of them. */
const MAX_LISTED = 5;

/**
 * A mapped path is advertised under its import specifier and kept bare, so the specifier
 * has to be one a browser import map can resolve. Only barrel-shaped specifiers are: a dot in
 * the last segment breaks resolution, see https://github.com/vitejs/vite/issues/21036.
 */
export function isNonBarrelImport(importName: string): boolean {
  if (!importName.includes('.')) return false;

  const queryIndex = importName.search(/[?#]/);
  const sanitized = queryIndex >= 0 ? importName.slice(0, queryIndex) : importName;

  const lastSegment = sanitized.slice(sanitized.lastIndexOf('/') + 1);
  const dotIndex = lastSegment.lastIndexOf('.');
  if (dotIndex < 0) return false;

  return !IMPORTABLE_EXTENSIONS.has(lastSegment.slice(dotIndex + 1));
}

/**
 * Runs on the final mapping set, which is exactly what gets advertised in `remoteEntry.json`.
 * Anything still here will be published and resolved from an import map, so a specifier that
 * cannot be resolved is a build error. Sources that legitimately decline to share — pruning,
 * and the `resolveGlob` guess — have already dropped their non-barrel candidates by now, so
 * this never fires for a path nobody asked to publish.
 */
export function assertBarrelMappings(specifiers: readonly string[]): void {
  const invalid = specifiers.filter(isNonBarrelImport);
  if (invalid.length === 0) return;

  for (const importName of invalid) {
    logger.warn(`Only barrel imports can be shared as a sharedMapping: '${importName}'.`);
  }

  // The warnings above already name every offender; keep the thrown message readable.
  throw new Error(
    `Invalid 'shared mappings' config. Only barrel imports can be shared as a sharedMapping: ` +
      `${formatList(invalid, MAX_LISTED)}.`
  );
}

// validate-npm-package-name's rules for new packages: lowercase, no leading '.'/'_', no ~'!()*.
const NPM_NAME = /^(?:@[a-z0-9-][a-z0-9-._]*\/)?[a-z0-9-][a-z0-9-._]*$/;

export function isNpmStylePackage(importName: string): boolean {
  // A wildcard stands in for a name segment and is not itself the offence.
  return NPM_NAME.test(inferPackageFromSecondary(importName.replace(/\*/g, 'x')));
}

// `build: 'package'` bundles a mapping under the package its import name implies, so a name like
// '@shared' or '~app/utils' has no sound package to bundle under. A `.package()` declaration
// cannot set `build`, so its mappings are exempt.
export function warnNonNpmMappingNames(
  specifiers: readonly string[],
  declaredPrefixes: readonly string[]
): void {
  const offenders = [
    ...new Set(
      specifiers
        .filter(importName => !isNpmStylePackage(importName))
        .filter(importName => declaredPackageOf(importName, declaredPrefixes) === undefined)
        .map(inferPackageFromSecondary)
    ),
  ];
  for (const packageName of offenders) {
    logger.warn(
      `Shared mapping '${packageName}' does not follow npm package naming. Name mappings ` +
        `'package' or '@company/package' (lowercase). Subpaths and wildcards ` +
        `('@company/package/*') are allowed, but belong to that package: ` +
        `build: 'package' bundles them together.`
    );
  }
}

// Each package is its own import map entry, so a file shared under two packages evaluates twice in
// a remote that imports both.
export function warnSharedEntryPoints(
  packages: ResolvedMappingPackages,
  workspaceRoot: string
): void {
  const byEntryPoint = new Map<string, Array<[string, string]>>();
  for (const { specifier, entryPoint, packageName } of mappingEntries(packages)) {
    const onFile = byEntryPoint.get(entryPoint) ?? [];
    onFile.push([specifier, packageName]);
    byEntryPoint.set(entryPoint, onFile);
  }

  for (const [entryPoint, onFile] of byEntryPoint) {
    if (new Set(onFile.map(([, pkg]) => pkg)).size < 2) continue;
    const names = onFile.map(([specifier]) => `'${specifier}'`);
    const [all, imports, twice, other] =
      names.length === 2
        ? ['both', 'both', 'twice', 'other']
        : ['all', 'several', 'more than once', 'others'];
    logger.warn(
      `Shared mappings ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} ${all} ` +
        `point at ${toPosix(path.relative(workspaceRoot, entryPoint))}. A remote that imports ` +
        `${imports} evaluates that file ${twice}. Share one of them and leave the ${other} out ` +
        'with fromTsConfig(...).skip([...]).'
    );
  }
}

// At least as deep as the name rule, so a declared package is never coarser than it.
export function assertMappingPackagePrefixes(prefixes: readonly string[]): void {
  for (const prefix of prefixes) {
    const segments = prefix.split('/');
    const tooShallow = prefix.startsWith('@') && segments.length < 2;
    if (prefix.includes('*') || segments.includes('') || tooShallow) {
      throw new Error(
        `Shared mapping package '${prefix}' is not a package name: declare 'package' or ` +
          `'@company/package', optionally with subpaths ('@company/package/ui'), without a wildcard.`
      );
    }
  }
}

// A declared package's config goes ahead of every pattern, so one under its prefix never applies.
export function assertNoConfigUnderMappingPackage(
  patterns: readonly string[],
  prefixes: readonly string[]
): void {
  for (const pattern of patterns) {
    const prefix = declaredPackageOf(pattern, prefixes);
    if (prefix === undefined) continue;
    throw new Error(
      `Shared mapping config '${pattern}' sits under declared package '${prefix}', whose config ` +
        `applies instead. Configure it on the package: mappingsFromWorkspace().package('${prefix}', cfg).`
    );
  }
}

// Declarations are meant to live in one module every remote imports, so they are checked against
// every tsconfig key, not against what this remote selected.
export function warnUnmatchedMappingPackages(
  prefixes: readonly string[],
  keys: readonly string[]
): void {
  for (const prefix of prefixes) {
    if (!keys.some(key => keyReaches(key, prefix))) {
      logger.warn(`Shared mapping package '${prefix}' covers no tsconfig paths key.`);
    }
  }
}

// A tsconfig without the declared keys (another project's, or one whose `paths` an `extends` left
// out) would otherwise share nothing without a word (core#163).
export function warnUnmatchedMappingPatterns(
  patterns: readonly string[],
  keys: readonly string[],
  aliasSource: string | null
): void {
  const unmatched = patterns.filter(pattern => !keys.some(key => matchesWildcard(key, pattern)));
  if (unmatched.length === 0) return;

  const one = unmatched.length === 1;
  logger.warn(
    `Shared mapping${one ? '' : 's'} ${formatList(unmatched, MAX_LISTED)} ` +
      `${one ? 'matches' : 'match'} no paths key ` +
      (aliasSource
        ? `in ${aliasSource}${keys.length === 0 ? ', which defines no paths' : ''}`
        : 'as no tsconfig was found') +
      `, so ${one ? 'it is' : 'they are'} not shared.`
  );
}

// A wildcard can produce the prefix when its literal start sits under the prefix or begins it; an
// empty literal ('*') would reach anything and so proves nothing.
function keyReaches(key: string, prefix: string): boolean {
  const { prefix: literal, hasWildcard } = parseWildcard(key);
  if (!hasWildcard) return matchesName(key, prefix);
  return (
    literal.length > 0 && (literal.startsWith(prefix + '/') || (prefix + '/').startsWith(literal))
  );
}
