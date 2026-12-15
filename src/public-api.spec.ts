import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import ts from 'typescript';
import { lexImports } from './lib/utils/lex-imports.js';

// Every export of every package.json entry, so a change to the public surface shows up as a snapshot
// diff in review. See core#157 for what each entry is for.

const SRC = __dirname;

const ENTRIES = {
  '.': 'index.ts',
  './config': 'config.ts',
  './domain': 'domain.ts',
  './internal': 'internal.ts',
  './internal/browser': 'internal/browser.ts',
} as const;

type Entry = keyof typeof ENTRIES;

// Imported by the orchestrator and other browser bundles, so nothing they reach may need Node.
const BROWSER_SAFE: Entry[] = ['./domain', './internal/browser'];

const entryFile = (entry: Entry) => path.join(SRC, ENTRIES[entry]);

interface EntryTypes {
  types: Set<string>;
  deprecated: Set<string>;
}

const isDeprecated = (symbol: ts.Symbol, checker: ts.TypeChecker) =>
  symbol.getJsDocTags(checker).some(tag => tag.name === 'deprecated');

// Every test reads the same program; building it is the slow part.
let programOnce: ts.Program | undefined;
const entryProgram = () =>
  (programOnce ??= ts.createProgram(
    Object.values(ENTRIES).map(f => path.join(SRC, f)),
    {
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      target: ts.ScriptTarget.ESNext,
      strict: true,
      skipLibCheck: true,
      noEmit: true,
      types: ['node'],
    }
  ));

function typeExportsByEntry(): Map<Entry, EntryTypes> {
  const program = entryProgram();
  const checker = program.getTypeChecker();
  const result = new Map<Entry, EntryTypes>();
  for (const entry of Object.keys(ENTRIES) as Entry[]) {
    const source = program.getSourceFile(entryFile(entry));
    const moduleSymbol = source && checker.getSymbolAtLocation(source);
    if (!moduleSymbol) throw new Error(`TypeScript could not load ${ENTRIES[entry]}`);
    const types = new Set<string>();
    const deprecated = new Set<string>();
    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      const target =
        exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      if (target.flags & ts.SymbolFlags.Type) types.add(exported.name);
      // The tag is on the `export { }` specifier or on the declaration itself.
      if (isDeprecated(exported, checker) || isDeprecated(target, checker)) {
        deprecated.add(exported.name);
      }
    }
    result.set(entry, { types, deprecated });
  }
  return result;
}

// Values come from the module itself: a type-only re-export of a class is a type here, and only the
// runtime tells the two apart without walking every re-export chain.
async function surface(): Promise<Record<string, string[]>> {
  const byEntry = typeExportsByEntry();
  const result: Record<string, string[]> = {};
  for (const entry of Object.keys(ENTRIES) as Entry[]) {
    const { types, deprecated } = byEntry.get(entry)!;
    const values = new Set(Object.keys(await import(entryFile(entry))));
    const names = [...new Set([...values, ...types])].sort();
    result[entry] = names.map(name => {
      const kind = [values.has(name) && 'value', types.has(name) && 'type']
        .filter(Boolean)
        .join('+');
      return `${name}: ${kind}${deprecated.has(name) ? ', deprecated' : ''}`;
    });
  }
  return result;
}

// Relative imports a file keeps at runtime: type-only imports are erased by the build, so they are
// erased here too before the lexer reads the file.
function runtimeImports(file: string): string[] {
  const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
    fileName: file,
  });
  return lexImports(outputText, file)
    .map(i => i.n)
    .filter((n): n is string => n !== undefined);
}

function nonRelativeImportsReachedFrom(file: string): string[] {
  const seen = new Set<string>();
  const found: string[] = [];
  const visit = (current: string) => {
    if (seen.has(current)) return;
    seen.add(current);
    for (const specifier of runtimeImports(current)) {
      if (!specifier.startsWith('.')) {
        found.push(`${path.relative(SRC, current)} -> ${specifier}`);
        continue;
      }
      visit(path.resolve(path.dirname(current), specifier).replace(/\.js$/, '.ts'));
    }
  };
  visit(file);
  return found;
}

let surfaceOnce: Promise<Record<string, string[]>> | undefined;
const cachedSurface = () => (surfaceOnce ??= surface());

describe('public API', () => {
  it('exports exactly the snapshotted names from each entry point', async () => {
    expect(await cachedSurface()).toMatchSnapshot();
  }, 60_000);

  it('keeps ./internal a superset of ./internal/browser', async () => {
    const all = await cachedSurface();
    expect(all['./internal/browser']!.filter(e => !all['./internal']!.includes(e))).toEqual([]);
  }, 60_000);

  // The singleton's tags point at the builder, so a tag there would leave nothing to move to.
  it('deprecates the federationBuilder members, but not those of the builder init resolves to', () => {
    const program = entryProgram();
    const checker = program.getTypeChecker();
    const index = program.getSourceFile(entryFile('.'))!;
    const exported = checker.getExportsOfModule(checker.getSymbolAtLocation(index)!);
    const resolved = (name: string) =>
      checker.getAliasedSymbol(exported.find(symbol => symbol.name === name)!);
    const deprecatedIn = (type: ts.Type) =>
      type
        .getProperties()
        .filter(property => isDeprecated(property, checker))
        .map(property => property.name)
        .sort();

    const builder = checker.getDeclaredTypeOfSymbol(resolved('FederationBuilder'));
    const members = builder.getProperties().map(property => property.name);

    expect(deprecatedIn(checker.getTypeOfSymbol(resolved('federationBuilder')))).toEqual(
      members.sort()
    );
    expect(deprecatedIn(builder)).toEqual([]);
  }, 60_000);

  it.each(BROWSER_SAFE)('%s reaches no Node built-in or package at runtime', entry => {
    expect(nonRelativeImportsReachedFrom(entryFile(entry))).toEqual([]);
  });

  // Guards the walk itself: an empty result above only means something if it can find one.
  it('finds the Node imports ./internal reaches', () => {
    expect(nonRelativeImportsReachedFrom(entryFile('./internal'))).toContainEqual(
      expect.stringMatching(/ -> (node:)?fs$/)
    );
  });
});
