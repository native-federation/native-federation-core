// The entry that stands for each package: the one named like it, else the first one listed.
export function packageSources(
  names: Iterable<string>,
  packageOf: (name: string) => string
): Map<string, string> {
  const sources = new Map<string, string>();
  for (const name of names) {
    const packageName = packageOf(name);
    if (!sources.has(packageName) || name === packageName) sources.set(packageName, name);
  }
  return sources;
}
