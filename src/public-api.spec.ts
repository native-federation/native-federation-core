import { describe, expect, expectTypeOf, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { isBuiltin } from 'module';
import { globSync } from 'tinyglobby';
import ts from 'typescript';
import { lexImports } from './lib/utils/lex-imports.js';
import { matchesName } from './lib/utils/path-patterns.js';
import type {
  DenseSharedInfo,
  FederationInfo,
  FederationOptions,
  NFAdapterOptions,
  NFBuildAdapterOptions,
  NFBuildAdapterResult,
  NFBundleOptions,
  NFBundleOutput,
  SharedInfo,
} from './domain.js';

// Every export of every package.json entry, so a change to the public surface shows up as a snapshot
// diff in review. See core#157 for what each entry is for.

const SRC = __dirname;

const ENTRIES = {
  '.': 'index.ts',
  './config': 'config.ts',
  './domain': 'domain.ts',
  './internal': 'internal.ts',
} as const;

type Entry = keyof typeof ENTRIES;

const entryFile = (entry: Entry) => path.join(SRC, ENTRIES[entry]);

interface EntryTypes {
  types: Set<string>;
  deprecated: Set<string>;
}

function typeExportsByEntry(): Map<Entry, EntryTypes> {
  const program = ts.createProgram(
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
  );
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
      // Read from the declaration and from the `export { }` specifier that names it (the first one an
      // `export *` chain reaches); a tag on any other re-export is not seen.
      if ([exported, target].some(s => s.getJsDocTags(checker).some(t => t.name === 'deprecated')))
        deprecated.add(exported.name);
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

describe('public API', () => {
  it('exports exactly the snapshotted names from each entry point', async () => {
    expect(await surface()).toMatchSnapshot();
  }, 60_000);

  // Imported by the orchestrator and other browser bundles, so nothing it reaches may need Node.
  it('./domain reaches no Node built-in or package at runtime', () => {
    expect(nonRelativeImportsReachedFrom(entryFile('./domain'))).toEqual([]);
  });

  // A devDependency, such as a bundler or a compiler, resolves here but not for users. Type imports
  // count: the emitted declarations repeat them.
  it('the shipped source imports only Node and dependencies', () => {
    const { dependencies } = JSON.parse(fs.readFileSync(path.join(SRC, '../package.json'), 'utf8'));
    const allowed = (name: string) =>
      name.startsWith('.') ||
      isBuiltin(name) ||
      Object.keys(dependencies).some(dep => matchesName(name, dep));
    const files = globSync(['**/*.ts', '!**/*.spec.ts', '!**/__test-helpers__/**'], { cwd: SRC });
    const other = files.flatMap(file =>
      ts
        .preProcessFile(fs.readFileSync(path.join(SRC, file), 'utf8'), true, true)
        .importedFiles.filter(({ fileName }) => !allowed(fileName))
        .map(({ fileName }) => `${file} -> ${fileName}`)
    );
    expect(files).not.toEqual([]);
    expect(other).toEqual([]);
  });

  // Guards the walk itself: an empty result above only means something if it can find one.
  it('finds the Node imports ./internal reaches', () => {
    expect(nonRelativeImportsReachedFrom(entryFile('./internal'))).toContainEqual(
      expect.stringMatching(/ -> (node:)?fs$/)
    );
  });
});

// public-api.md freezes these within 5.x beyond their names. The pins are stricter than the rule: a
// new optional member fails them too. Editing a line here is the review signal. `pnpm typecheck`
// catches a broken pin, not vitest, which runs the bodies empty.
describe('frozen within 5.x', () => {
  it('keeps how remoteEntry.json names chunks', () => {
    expectTypeOf<FederationInfo['chunks']>().toEqualTypeOf<
      | Record<
          string,
          {
            packages?: string[];
            eager?: string[];
            other?: string[];
            exposes?: Record<string, string[]>;
          }
        >
      | undefined
    >();
    expectTypeOf<FederationInfo['chunkImports']>().toEqualTypeOf<
      Record<string, string> | undefined
    >();
  });

  it('keeps the format remoteEntry.json names', () => {
    expectTypeOf<FederationInfo['$version']>().toEqualTypeOf<'v5'>();
  });

  it('keeps the deprecated aliases', () => {
    expectTypeOf<FederationOptions>().toEqualTypeOf<NFAdapterOptions>();
    expectTypeOf<NFBuildAdapterOptions>().toEqualTypeOf<NFBundleOptions>();
    expectTypeOf<NFBuildAdapterResult>().toEqualTypeOf<NFBundleOutput>();
    expectTypeOf<DenseSharedInfo>().toEqualTypeOf<SharedInfo>();
  });
});
