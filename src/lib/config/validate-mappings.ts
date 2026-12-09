/**
 * A trailing `.js`/`.ts`/... is a file import and resolves; any other dot in the last segment
 * (`helper.service`, `lib.v2`) does not. Kept identical to the Angular adapter's
 * `checkForInvalidImports` so the two cannot disagree about what is shareable.
 */
const IMPORTABLE_EXTENSIONS = new Set(['mjs', 'js', 'mts', 'ts', 'jsx', 'tsx', 'json']);

/**
 * A mapped path is advertised under its import specifier and kept bare, so the specifier
 * has to be one a browser import map can resolve. Only barrel-shaped specifiers are: a dot in
 * the last segment breaks resolution, see https://github.com/vitejs/vite/issues/21036.
 */
export function isNonBarrelImport(importName: string): boolean {
  if (!importName.includes('.')) return false;

  // A leading '#' starts a subpath-import name, not a fragment.
  const queryIndex = importName.search(/(?<!^)[?#]/);
  const sanitized = queryIndex >= 0 ? importName.slice(0, queryIndex) : importName;

  const lastSegment = sanitized.slice(sanitized.lastIndexOf('/') + 1);
  const dotIndex = lastSegment.lastIndexOf('.');
  if (dotIndex < 0) return false;

  return !IMPORTABLE_EXTENSIONS.has(lastSegment.slice(dotIndex + 1));
}

const NAME_RULES: ReadonlyArray<(name: string) => string | undefined> = [
  name => (name.includes(':') ? "has a ':', which can make a URL read it as a scheme" : undefined),
  name =>
    name.split('/').some(segment => segment === '' || segment === '.' || segment === '..')
      ? "has an empty, '.' or '..' segment, which can make a URL read it as a path"
      : undefined,
  name =>
    isNonBarrelImport(name)
      ? 'is not a barrel: a dot in its last segment makes it a file path'
      : undefined,
];

// Runs on the final mapping set, which is exactly what remoteEntry.json advertises, so a name
// nobody asked to publish never fails here.
export function assertMappingNames(specifiers: readonly string[]): void {
  const offences = specifiers.flatMap(name => {
    const broken = NAME_RULES.flatMap(rule => rule(name) ?? []);
    return broken.length === 0 ? [] : [`- '${name}' ${broken.join('; ')}.`];
  });
  if (offences.length === 0) return;

  throw new Error(
    `These sharedMappings names cannot be published:\n${offences.join('\n')}\n` +
      'Rename it (its paths key or entry), or leave it out of sharedMappings.'
  );
}
