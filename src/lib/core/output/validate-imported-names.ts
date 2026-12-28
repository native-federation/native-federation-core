import * as path from 'path';
import type { NormalizedFederationConfig } from '../../domain/config/federation-config.contract.js';
import type { FederationInfo } from '../../domain/core/federation-info.contract.js';
import type { BuildContext } from '../../domain/core/federation-options.contract.js';
import type { FileReaderPort } from '../../domain/utils/io-port.contract.js';
import { nodeIo } from '../../utils/io/node-io-adapter.js';
import { lexModule } from '../../utils/lex-imports.js';
import { logger } from '../../utils/logger.js';
import { resolveOutputPath } from '../../utils/output-path.js';

// see docs/architecture/published-imports.md
export function validateImportedNames(
  config: NormalizedFederationConfig,
  fedOptions: BuildContext,
  federationInfo: FederationInfo,
  files: readonly string[]
): void {
  const missing = missingNames(nodeIo, resolveOutputPath(fedOptions), files, federationInfo);
  if (missing.length === 0) return;
  const message =
    `${missing.join('\n')}\nExport a type with \`export type\`. Otherwise fix the import, or stop ` +
    'sharing the package that lacks the export (`.skip`).';
  if (config.features.strictImports) {
    throw new Error(`${message} (features.strictImports; set it to false to only warn)`);
  }
  logger.warn(message);
}

// One bundle may write `ɵa` as `\u0275a` and another not.
const unescaped = (name: string) =>
  name.replace(/\\u(?:\{(\w+)\}|(\w{4}))/g, (_, long, short) =>
    String.fromCodePoint(parseInt(long ?? short, 16))
  );

// The default name and the braces of `import a, { b as c } from`. Any other form matches neither.
const CLAUSE = /^(?:import|export)\s*(?:([^\s*{"'/,]+)\s*(?:,|from\b)\s*)?(\{[^]*)?/;

// The lexer reads the names of `export { a as b } from 'x'`, but not those of the same import.
function namesAsked(statement: string): string[] {
  const [, byDefault, braces] = CLAUSE.exec(statement) ?? [];
  const named = braces ? lexModule(`export ${braces}`)[1] : [];
  return [
    ...(byDefault ? ['default'] : []),
    ...named.flatMap(e => ('importName' in e && e.importName ? unescaped(e.importName) : [])),
  ];
}

/** One line per name a file imports from a shared entry that does not export it. */
export function missingNames(
  io: FileReaderPort,
  outputDir: string,
  files: readonly string[],
  { shared }: FederationInfo
): string[] {
  const read = (fileName: string) => io.readText(path.join(outputDir, fileName));
  const exported = new Map<string, Set<string>>();
  for (const [specifier, entry] of shared.flatMap(({ entries }) => Object.entries(entries))) {
    if (!files.includes(entry)) continue;
    const names = lexModule(read(entry))[1];
    // The names of an `export * from` are another file's.
    if (names.some(e => e.type === 'reexport-all')) continue;
    exported.set(specifier, new Set(names.flatMap(e => ('name' in e ? unescaped(e.name) : []))));
  }
  return files.flatMap(fileName => {
    const source = read(fileName);
    return lexModule(source)[0].flatMap(imp => {
      const names = imp.type === 'static' && exported.get(imp.specifier);
      if (!names) return [];
      return namesAsked(source.slice(imp.importStart, imp.end + 1))
        .filter(name => !names.has(name))
        .map(name => `'${imp.specifier}' has no export '${name}' (imported by '${fileName}').`);
    });
  });
}
