import * as path from 'path';
import type { ResolvedMappingPackages } from '../domain/config/federation-config.contract.js';
import { declaredPackageOf, mappingEntries } from './mapping-utils.js';
import { matchesName, matchesWildcard, parseWildcard, toPosix } from '../utils/path-patterns.js';
import { logger } from '../utils/logger.js';
import { formatList } from '../utils/format-list.js';

/**
 * A trailing `.js`/`.ts`/... is a file import and resolves; any other dot in the last segment
 * (`helper.service`, `lib.v2`) does not. Kept identical to the Angular adapter's
 * `checkForInvalidImports` so the two cannot disagree about what is shareable.
 */
const IMPORTABLE_EXTENSIONS = new Set(['mjs', 'js', 'mts', 'ts', 'jsx', 'tsx', 'json']);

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

// A name is an import map key and part of a bundle's file name, so only what breaks either fails.
const NAME_RULES: ReadonlyArray<(name: string) => string | undefined> = [
  name => {
    const reserved = /[ #?%:\\*<>|"]/.exec(name)?.[0];
    return reserved === undefined ? undefined : `has a reserved character ('${reserved}')`;
  },
  name =>
    name.split('/').some(segment => segment === '' || segment === '.' || segment === '..')
      ? "has an empty, '.' or '..' segment"
      : undefined,
  name =>
    isNonBarrelImport(name)
      ? 'is not a barrel: a dot in its last segment makes it a file path, which an import map ' +
        'does not resolve'
      : undefined,
];

// Runs on the final mapping set, which is exactly what remoteEntry.json advertises, so a name
// nobody asked to publish never fails here.
export function assertMappingNames(specifiers: readonly string[]): void {
  const byFoldedCase = new Map<string, string[]>();
  for (const name of specifiers) {
    const folded = name.toLowerCase();
    byFoldedCase.set(folded, [...(byFoldedCase.get(folded) ?? []), name]);
  }

  const offences = specifiers.flatMap(name => {
    const broken = NAME_RULES.map(rule => rule(name)).filter(
      (rule): rule is string => rule !== undefined
    );
    const others = byFoldedCase.get(name.toLowerCase())!.filter(other => other !== name);
    if (others.length > 0) {
      broken.push(`differs from ${others.map(o => `'${o}'`).join(', ')} only in case`);
    }
    return broken.length === 0 ? [] : [`- '${name}' ${broken.join('; ')}.`];
  });
  if (offences.length === 0) return;

  throw new Error(
    'These sharedMappings names cannot be published, since each is an import map key and part ' +
      `of a file name:\n${offences.join('\n')}`
  );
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
