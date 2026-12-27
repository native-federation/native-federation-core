import { describe, expect, it } from 'vitest';
import { renameByContentCore } from './rename-by-content.js';
import { chunkStem, DEFAULT_CHUNK_FILES } from '../../domain/core/chunk.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';
import { decode, encode, type SourceMapSegment } from '@jridgewell/sourcemap-codec';

const CHUNK = /^chunk-[A-Z2-7]{8}\.js$/;

const RELATIVE = DEFAULT_CHUNK_FILES;
const BARE = { ...DEFAULT_CHUNK_FILES, relative: false };

// A map with one segment per occurrence of each name, named after it, so a test can check that
// every segment still starts at its own text without computing a single column by hand.
function mapOf(code: string, names: string[]): string {
  const mappings = code.split('\n').map((line, at) => {
    const segments: SourceMapSegment[] = [];
    names.forEach((name, index) => {
      for (const { index: column } of line.matchAll(new RegExp(`\\b${name}\\b`, 'g'))) {
        // The TypeScript floor (5.0) types a matchAll index as optional.
        segments.push([column!, 0, at, column!, index]);
      }
    });
    return segments.sort((a, b) => a[0] - b[0]);
  });
  return JSON.stringify({ version: 3, sources: ['src.ts'], names, mappings: encode(mappings) });
}

function misplacedSegments(code: string, map: string): string[] {
  const { names, mappings } = JSON.parse(map) as { names: string[]; mappings: string };
  const lines = code.split('\n');
  return decode(mappings).flatMap((segments, at) =>
    segments
      .map(([column, , , , name]) => [column, names[name!]!] as const)
      .filter(([column, name]) => !lines[at]!.startsWith(name, column))
      .map(([column, name]) => `${at}:${column} ${name}`)
  );
}

describe('renameByContentCore', () => {
  it('names a chunk after its content', () => {
    const io = createMemoryIo().setFile('/out/chunk-AAAAAAAA.js', 'export const a = 1;\n');

    const renamed = renameByContentCore(io, '/out', ['chunk-AAAAAAAA.js'], [], RELATIVE, new Map());

    const target = renamed.get('chunk-AAAAAAAA.js')!;
    expect(target).toMatch(CHUNK);
    expect(target).not.toBe('chunk-AAAAAAAA.js');
    expect(io.exists('/out/chunk-AAAAAAAA.js')).toBe(false);
    expect(io.readText(`/out/${target}`)).toBe('export const a = 1;\n');
  });

  // A bare name is a package's, whatever it spells: only relative imports name a chunk.
  it('renames a relative chunk import and leaves a bare name spelled like the chunk alone', () => {
    const io = createMemoryIo()
      .setFile('/out/chunk-AAAAAAAA.js', 'export const a = 1;\n')
      .setFile('/out/entry.js', "import './chunk-AAAAAAAA.js';\nimport 'chunk-AAAAAAAA';\n");

    const renamed = renameByContentCore(
      io,
      '/out',
      ['chunk-AAAAAAAA.js'],
      ['entry.js'],
      RELATIVE,
      new Map()
    );

    expect(io.readText('/out/entry.js')).toBe(
      `import './${renamed.get('chunk-AAAAAAAA.js')}';\nimport 'chunk-AAAAAAAA';\n`
    );
  });

  // Under chunkFiles.relative: false the chunk import turns bare, and a package import that
  // spells the chunk's old stem stays the package's.
  it.each(['c.', ''])(
    "names chunks after the file prefix '%s' and points references at them",
    prefix => {
      const io = createMemoryIo()
        .setFile('/out/chunk-AAAAAAAA.js', 'export const a = 1;\n')
        .setFile('/out/entry.js', "import './chunk-AAAAAAAA.js';\nimport 'chunk-AAAAAAAA';\n");

      const renamed = renameByContentCore(
        io,
        '/out',
        ['chunk-AAAAAAAA.js'],
        ['entry.js'],
        { ...BARE, prefix },
        new Map()
      );

      const target = renamed.get('chunk-AAAAAAAA.js')!;
      expect(target.startsWith(prefix)).toBe(true);
      expect(target.slice(prefix.length)).toMatch(/^[A-Z2-7]{8}\.js$/);
      expect(io.readText('/out/entry.js')).toBe(
        `import '${target.slice(0, -3)}';\nimport 'chunk-AAAAAAAA';\n`
      );
    }
  );

  it('gives identical bytes the same name whatever the bundler called them', () => {
    const a = createMemoryIo().setFile('/a/chunk-AAAAAAAA.js', 'export const x = 1;\n');
    const b = createMemoryIo().setFile('/b/chunk-BBBBBBBB.js', 'export const x = 1;\n');

    const fromA = renameByContentCore(a, '/a', ['chunk-AAAAAAAA.js'], [], RELATIVE, new Map());
    const fromB = renameByContentCore(b, '/b', ['chunk-BBBBBBBB.js'], [], RELATIVE, new Map());

    expect(fromA.get('chunk-AAAAAAAA.js')).toBe(fromB.get('chunk-BBBBBBBB.js'));
  });

  it('gives different bytes different names although the bundler agreed on one', () => {
    const a = createMemoryIo().setFile('/a/chunk-SAMENAME.js', 'export const x = 1;\n');
    const b = createMemoryIo().setFile('/b/chunk-SAMENAME.js', 'export const x = 2;\n');

    const fromA = renameByContentCore(a, '/a', ['chunk-SAMENAME.js'], [], RELATIVE, new Map());
    const fromB = renameByContentCore(b, '/b', ['chunk-SAMENAME.js'], [], RELATIVE, new Map());

    expect(fromA.get('chunk-SAMENAME.js')).not.toBe(fromB.get('chunk-SAMENAME.js'));
  });

  it.each(["'", '`'])(
    'renames dependencies first and writes bare stems into the importers (%s)',
    q => {
      const io = createMemoryIo()
        .setFile('/out/chunk-LEAFLEAF.js', 'export const leaf = 1;\n')
        .setFile(
          '/out/chunk-TRUNKTRU.js',
          `export const leaf = () => import(${q}./chunk-LEAFLEAF.js${q});\n`
        )
        .setFile(
          '/out/entry.js',
          `export const trunk = () => import(${q}./chunk-TRUNKTRU.js${q});\n`
        );

      const renamed = renameByContentCore(
        io,
        '/out',
        ['chunk-TRUNKTRU.js', 'chunk-LEAFLEAF.js'],
        ['entry.js'],
        BARE,
        new Map()
      );

      const leaf = renamed.get('chunk-LEAFLEAF.js')!;
      const trunk = renamed.get('chunk-TRUNKTRU.js')!;
      expect(io.readText(`/out/${trunk}`)).toBe(
        `export const leaf = () => import(${q}${leaf.replace(/\.js$/, '')}${q});\n`
      );
      expect(io.readText('/out/entry.js')).toBe(
        `export const trunk = () => import(${q}${trunk.replace(/\.js$/, '')}${q});\n`
      );
    }
  );

  it('derives the importer name from the renamed dependency, so a changed leaf renames the trunk', () => {
    const build = (leaf: string) =>
      createMemoryIo()
        .setFile('/out/chunk-LEAFLEAF.js', leaf)
        .setFile('/out/chunk-TRUNKTRU.js', "export * from './chunk-LEAFLEAF.js';\n");

    const first = build('export const leaf = 1;\n');
    const second = build('export const leaf = 2;\n');
    const chunks = ['chunk-TRUNKTRU.js', 'chunk-LEAFLEAF.js'];

    const fromFirst = renameByContentCore(first, '/out', chunks, [], RELATIVE, new Map());
    const fromSecond = renameByContentCore(second, '/out', chunks, [], RELATIVE, new Map());

    expect(fromFirst.get('chunk-TRUNKTRU.js')).not.toBe(fromSecond.get('chunk-TRUNKTRU.js'));
  });

  it('settles an import cycle with every reference pointing at a file that exists', () => {
    const io = createMemoryIo()
      .setFile('/out/chunk-AAAAAAAA.js', "import './chunk-BBBBBBBB.js';\nexport const a = 1;\n")
      .setFile('/out/chunk-BBBBBBBB.js', "import './chunk-AAAAAAAA.js';\nexport const b = 1;\n");

    const renamed = renameByContentCore(
      io,
      '/out',
      ['chunk-AAAAAAAA.js', 'chunk-BBBBBBBB.js'],
      [],
      RELATIVE,
      new Map()
    );

    for (const target of renamed.values()) {
      for (const [, , relative] of io
        .readText(`/out/${target}`)
        .matchAll(/(['"])\.\/([^'"]+)\1/g)) {
        expect(io.exists(`/out/${relative}`)).toBe(true);
      }
    }
  });

  // The exposed bundle lexes its chunks first here; the output check reports the file.
  it('renames a chunk the lexer cannot parse without throwing', () => {
    const io = createMemoryIo().setFile('/out/chunk-AAAAAAAA.js', 'export const a = {;\n');

    const renamed = renameByContentCore(io, '/out', ['chunk-AAAAAAAA.js'], [], RELATIVE, new Map());

    expect(io.readText(`/out/${renamed.get('chunk-AAAAAAAA.js')}`)).toBe('export const a = {;\n');
  });

  // A self-import is a cycle of one: its own name must not shape the hash.
  it('names a chunk that imports itself after its content alone', () => {
    const io = createMemoryIo()
      .setFile('/out/chunk-AAAAAAAA.js', "export const l = () => import('./chunk-AAAAAAAA.js');\n")
      .setFile('/out/chunk-BBBBBBBB.js', "export const l = () => import('./chunk-BBBBBBBB.js');\n");

    const renamed = renameByContentCore(
      io,
      '/out',
      ['chunk-AAAAAAAA.js', 'chunk-BBBBBBBB.js'],
      [],
      RELATIVE,
      new Map()
    );

    const target = renamed.get('chunk-AAAAAAAA.js')!;
    expect(renamed.get('chunk-BBBBBBBB.js')).toBe(target);
    expect(io.readText(`/out/${target}`)).toBe(`export const l = () => import('./${target}');\n`);
  });

  it('moves the source map along and keeps the sourceMappingURL comment in step', () => {
    const io = createMemoryIo()
      .setFile(
        '/out/chunk-AAAAAAAA.js',
        'export const a = 1;\n//# sourceMappingURL=chunk-AAAAAAAA.js.map\n'
      )
      .setFile('/out/chunk-AAAAAAAA.js.map', '{"version":3}');

    const renamed = renameByContentCore(io, '/out', ['chunk-AAAAAAAA.js'], [], RELATIVE, new Map());

    const target = renamed.get('chunk-AAAAAAAA.js')!;
    expect(io.readText(`/out/${target}`)).toBe(
      `export const a = 1;\n//# sourceMappingURL=${target}.map\n`
    );
    expect(io.readText(`/out/${target}.map`)).toBe('{"version":3}');
    expect(io.exists('/out/chunk-AAAAAAAA.js.map')).toBe(false);
  });

  // A bundler may name a chunk `576.js`: core's `chunk-<hash>` name is longer, so every reference
  // grows; a `chunk-<hash>` name of 8 characters keeps its length and would prove nothing here.
  it.each([
    ['relative', RELATIVE],
    ['bare', BARE],
  ])('shifts the map of a referrer whose references grow (%s)', (_, naming) => {
    const code = `import('./576.js');import('./577.js');go(log);\n`;
    const io = createMemoryIo()
      .setFile('/out/576.js', 'export const a = 1;\n')
      .setFile('/out/577.js', 'export const b = 2;\n')
      .setFile('/out/entry.js', code)
      .setFile('/out/entry.js.map', mapOf(code, ['import', 'go', 'log']));

    renameByContentCore(io, '/out', ['576.js', '577.js'], ['entry.js'], naming, new Map());

    const updated = io.readText('/out/entry.js');
    expect(updated).not.toBe(code);
    expect(misplacedSegments(updated, io.readText('/out/entry.js.map'))).toEqual([]);
  });

  it.each([
    ['relative', RELATIVE],
    ['bare', BARE],
  ])('updates a script that keeps its name, and no other file (%s)', (kind, naming) => {
    const code = `import('./576.js');import('./main.js');go(log);\n`;
    const css = `@import './576.js';`;
    const io = createMemoryIo()
      .setFile('/out/576.js', 'export const a = 1;\n')
      .setFile('/out/main.js', 'export const m = 1;\n')
      .setFile('/out/worker.js', code)
      .setFile('/out/worker.js.map', mapOf(code, ['import', 'go', 'log']))
      .setFile('/out/page.css', css);

    const renamed = renameByContentCore(
      io,
      '/out',
      ['576.js'],
      ['worker.js', 'worker.js.map', 'page.css'],
      naming,
      new Map([['main.js', 'main']])
    );

    const chunk = renamed.get('576.js')!;
    const chunkImport = kind === 'bare' ? chunkStem(chunk) : `./${chunk}`;
    const updated = io.readText('/out/worker.js');
    expect(updated).toBe(
      `import('${chunkImport}');import('./${renamed.get('main.js')}');go(log);\n`
    );
    expect(misplacedSegments(updated, io.readText('/out/worker.js.map'))).toEqual([]);
    expect(io.readText('/out/page.css')).toBe(css);
  });

  // esbuild pretty-prints its maps; re-serializing one that nothing moved would still rewrite it.
  it('leaves the map of a referrer alone when every reference keeps its length', () => {
    const code = `import('./chunk-AAAAAAAA.js');go(log);\n`;
    const map = JSON.stringify(JSON.parse(mapOf(code, ['import', 'go', 'log'])), null, 2);
    const io = createMemoryIo()
      .setFile('/out/chunk-AAAAAAAA.js', 'export const a = 1;\n')
      .setFile('/out/entry.js', code)
      .setFile('/out/entry.js.map', map);

    renameByContentCore(io, '/out', ['chunk-AAAAAAAA.js'], ['entry.js'], RELATIVE, new Map());

    expect(io.readText('/out/entry.js')).not.toBe(code);
    expect(io.readText('/out/entry.js.map')).toBe(map);
  });

  it('shifts the map of a chunk that imports a renamed chunk, and moves it along', () => {
    const code = `export const lazy = () => import('./576.js');go(log);\n`;
    const io = createMemoryIo()
      .setFile('/out/576.js', 'export const a = 1;\n')
      .setFile('/out/577.js', code)
      .setFile('/out/577.js.map', mapOf(code, ['export', 'lazy', 'import', 'go', 'log']));

    const renamed = renameByContentCore(io, '/out', ['576.js', '577.js'], [], RELATIVE, new Map());

    const target = renamed.get('577.js')!;
    expect(io.exists('/out/577.js.map')).toBe(false);
    expect(
      misplacedSegments(io.readText(`/out/${target}`), io.readText(`/out/${target}.map`))
    ).toEqual([]);
  });

  it('does not let the sourceMappingURL comment shape the hash', () => {
    const plain = createMemoryIo().setFile('/out/chunk-AAAAAAAA.js', 'export const a = 1;\n');
    const mapped = createMemoryIo().setFile(
      '/out/chunk-BBBBBBBB.js',
      'export const a = 1;\n//# sourceMappingURL=chunk-BBBBBBBB.js.map\n'
    );

    const fromPlain = renameByContentCore(
      plain,
      '/out',
      ['chunk-AAAAAAAA.js'],
      [],
      RELATIVE,
      new Map()
    );
    const fromMapped = renameByContentCore(
      mapped,
      '/out',
      ['chunk-BBBBBBBB.js'],
      [],
      RELATIVE,
      new Map()
    );

    expect(fromPlain.get('chunk-AAAAAAAA.js')).toBe(fromMapped.get('chunk-BBBBBBBB.js'));
  });

  // A renamed file's map is parsed to set `file`, even when no column moves; a bare SyntaxError
  // would not say which of the build's maps is broken.
  it('names the map it cannot parse, keeping the parse error as the cause', () => {
    const io = createMemoryIo()
      .setFile(
        '/out/chunk-AAAAAAAA.js',
        'export const a = 1;\n//# sourceMappingURL=chunk-AAAAAAAA.js.map\n'
      )
      .setFile('/out/chunk-AAAAAAAA.js.map', '{ not json');

    const rename = () =>
      renameByContentCore(io, '/out', ['chunk-AAAAAAAA.js'], [], RELATIVE, new Map());

    expect(rename).toThrow(
      expect.objectContaining({
        message: "Could not parse the source map '/out/chunk-AAAAAAAA.js.map'.",
        cause: expect.any(SyntaxError),
      })
    );
  });

  it('leaves a chunk whose name already matches its content alone', () => {
    const io = createMemoryIo().setFile('/out/chunk-AAAAAAAA.js', 'export const a = 1;\n');
    const first = renameByContentCore(io, '/out', ['chunk-AAAAAAAA.js'], [], RELATIVE, new Map());
    const target = first.get('chunk-AAAAAAAA.js')!;

    const second = renameByContentCore(io, '/out', [target], [], RELATIVE, new Map());

    expect(second.size).toBe(0);
    expect(io.exists(`/out/${target}`)).toBe(true);
  });

  it('touches neither a reference to a file outside the chunk set nor a bare package', () => {
    const io = createMemoryIo()
      .setFile(
        '/out/chunk-AAAAAAAA.js',
        "import 'react';\nimport './other.js';\nexport const a = 1;\n"
      )
      .setFile('/out/other.js', 'export {};\n');

    const renamed = renameByContentCore(io, '/out', ['chunk-AAAAAAAA.js'], [], RELATIVE, new Map());

    const target = renamed.get('chunk-AAAAAAAA.js')!;
    expect(io.readText(`/out/${target}`)).toBe(
      "import 'react';\nimport './other.js';\nexport const a = 1;\n"
    );
    expect(io.exists('/out/other.js')).toBe(true);
  });

  it('names the members of a cycle after the cycle, whatever the bundler called them', () => {
    const build = (a: string, b: string, aText: string) =>
      createMemoryIo()
        .setFile(`/out/${a}`, `import './${b}';\n${aText}`)
        .setFile(`/out/${b}`, `import './${a}';\nexport const b = 1;\n`);

    const first = build('chunk-AAAAAAAA.js', 'chunk-BBBBBBBB.js', 'export const a = 1;\n');
    const second = build('chunk-CCCCCCCC.js', 'chunk-DDDDDDDD.js', 'export const a = 1;\n');
    const changed = build('chunk-AAAAAAAA.js', 'chunk-BBBBBBBB.js', 'export const a = 2;\n');

    const fromFirst = renameByContentCore(
      first,
      '/out',
      ['chunk-AAAAAAAA.js', 'chunk-BBBBBBBB.js'],
      [],
      RELATIVE,
      new Map()
    );
    const fromSecond = renameByContentCore(
      second,
      '/out',
      ['chunk-CCCCCCCC.js', 'chunk-DDDDDDDD.js'],
      [],
      RELATIVE,
      new Map()
    );
    const fromChanged = renameByContentCore(
      changed,
      '/out',
      ['chunk-AAAAAAAA.js', 'chunk-BBBBBBBB.js'],
      [],
      RELATIVE,
      new Map()
    );

    expect(fromFirst.get('chunk-AAAAAAAA.js')).toBe(fromSecond.get('chunk-CCCCCCCC.js'));
    expect(fromFirst.get('chunk-BBBBBBBB.js')).toBe(fromSecond.get('chunk-DDDDDDDD.js'));
    expect(fromFirst.get('chunk-BBBBBBBB.js')).not.toBe(fromChanged.get('chunk-BBBBBBBB.js'));
    expect(first.readText(`/out/${fromFirst.get('chunk-BBBBBBBB.js')}`)).toBe(
      second.readText(`/out/${fromSecond.get('chunk-DDDDDDDD.js')}`)
    );
  });

  it('refuses two chunks whose bytes differ but hash alike', () => {
    const memory = createMemoryIo()
      .setFile('/out/chunk-AAAAAAAA.js', 'export const a = 1;\n')
      .setFile('/out/chunk-BBBBBBBB.js', 'export const b = 2;\n');
    const io = {
      ...memory,
      hash: () => ({ hex: () => '00', base64: () => Buffer.alloc(32).toString('base64') }),
    };

    expect(() =>
      renameByContentCore(
        io,
        '/out',
        ['chunk-AAAAAAAA.js', 'chunk-BBBBBBBB.js'],
        [],
        RELATIVE,
        new Map()
      )
    ).toThrow(/same name/);
  });

  // Bundler names in base32, with `$`, in base64url (a hash can hold a `-`), with a word before
  // the hash, or with no hash at all: core keeps none of it.
  it.each([
    'chunk-AAAAAAAA',
    'index-DqQoMqkL',
    'index-Dq$oMqkL',
    'm24-BbE26-FZ',
    'm30-BuAdLpD-',
    'chunk-1a2b3c4d',
    'my-lazy-panel',
    'lazy',
    '576',
  ])('names the bundler chunk %s chunk-<hash>.js', stem => {
    const io = createMemoryIo()
      .setFile(`/a/${stem}.js`, 'export const a = 1;\n')
      .setFile('/b/chunk-BBBBBBBB.js', 'export const a = 1;\n');

    const renamed = renameByContentCore(io, '/a', [`${stem}.js`], [], RELATIVE, new Map());
    const sibling = renameByContentCore(io, '/b', ['chunk-BBBBBBBB.js'], [], RELATIVE, new Map());

    expect(renamed.get(`${stem}.js`)).toMatch(CHUNK);
    expect(renamed.get(`${stem}.js`)).toBe(sibling.get('chunk-BBBBBBBB.js'));
  });

  // Core renames the stem only: a module chunk stays a module.
  it("keeps a chunk's script extension", () => {
    const io = createMemoryIo().setFile('/out/lazy-AAAAAAAA.mjs', 'export const a = 1;\n');

    const renamed = renameByContentCore(io, '/out', ['lazy-AAAAAAAA.mjs'], [], RELATIVE, new Map());

    expect(renamed.get('lazy-AAAAAAAA.mjs')).toMatch(/^chunk-[A-Z2-7]{8}\.mjs$/);
  });

  // A reported chunk named like another chunk's content name: renaming them one by one would write
  // `a`'s bytes over `b`, then remove `b` and with it the file just written.
  it("keeps every chunk when one's bundler name is another's content name", () => {
    const probe = createMemoryIo().setFile('/p/chunk-ZZZZZZZZ.js', 'export const a = 1;\n');
    const contentNameOfA = renameByContentCore(
      probe,
      '/p',
      ['chunk-ZZZZZZZZ.js'],
      [],
      RELATIVE,
      new Map()
    ).get('chunk-ZZZZZZZZ.js')!;
    const io = createMemoryIo()
      .setFile('/out/chunk-AAAAAAAA.js', 'export const a = 1;\n')
      .setFile(`/out/${contentNameOfA}`, 'export const b = 2;\n')
      .setFile(`/out/${contentNameOfA}.map`, '{"b":1}');

    const renamed = renameByContentCore(
      io,
      '/out',
      ['chunk-AAAAAAAA.js', contentNameOfA],
      [],
      RELATIVE,
      new Map()
    );

    const a = renamed.get('chunk-AAAAAAAA.js')!;
    const b = renamed.get(contentNameOfA)!;
    expect(a).toBe(contentNameOfA);
    expect(io.readText(`/out/${a}`)).toBe('export const a = 1;\n');
    expect(io.readText(`/out/${b}`)).toBe('export const b = 2;\n');
    expect(io.readText(`/out/${b}.map`)).toBe('{"b":1}');
    expect(io.exists(`/out/${a}.map`)).toBe(false);
  });
});

// Production entries: named `<stem>.<hash>` in the chunks' pass, so whatever imports one follows.
describe('renameByContentCore with entries', () => {
  const ENTRY = (stem: string) => new RegExp(`^${stem.replace(/\./g, '\\.')}\\.[\\w-]{10}\\.js$`);
  const rename = (
    io: ReturnType<typeof createMemoryIo>,
    chunks: string[],
    stems: [string, string][],
    naming = RELATIVE
  ) => renameByContentCore(io, '/out', chunks, [], naming, new Map(stems));

  it('names the entry after the stem the caller gives and moves its map along', () => {
    const io = createMemoryIo()
      .setFile(
        '/out/foo_bar.v1.js',
        'export const a = 1;\n//# sourceMappingURL=foo_bar.v1.js.map\n'
      )
      .setFile('/out/foo_bar.v1.js.map', '{"version":3,"file":"foo_bar.v1.js"}');

    const target = rename(io, [], [['foo_bar.v1.js', 'foo_bar']]).get('foo_bar.v1.js')!;

    expect(target).toMatch(ENTRY('foo_bar'));
    expect(io.exists('/out/foo_bar.v1.js')).toBe(false);
    expect(io.exists('/out/foo_bar.v1.js.map')).toBe(false);
    expect(JSON.parse(io.readText(`/out/${target}.map`))).toEqual({ version: 3, file: target });
    expect(io.readText(`/out/${target}`)).toBe(
      `export const a = 1;\n//# sourceMappingURL=${target}.map\n`
    );
  });

  // Exposed keys `./foo.bar` and `./foo.baz` are written as `foo.bar.js` and `foo.baz.js`: a stem
  // cut at the first dot would give both the name `foo.<hash>.js` for equal bytes.
  it('keeps stems that differ after a dot apart', () => {
    const io = createMemoryIo()
      .setFile('/out/foo.bar.js', 'export {};\n')
      .setFile('/out/foo.baz.js', 'export {};\n');

    const renamed = rename(
      io,
      [],
      [
        ['foo.bar.js', 'foo.bar'],
        ['foo.baz.js', 'foo.baz'],
      ]
    );

    expect(renamed.get('foo.bar.js')).toMatch(ENTRY('foo.bar'));
    expect(renamed.get('foo.baz.js')).toMatch(ENTRY('foo.baz'));
  });

  // A bundler writes `import("./b.js")` when one exposed module lazy-loads another.
  it.each([
    ['a dynamic import', "export const b = () => import('./b.js');\n"],
    ['a static import', "import './b.js';\n"],
    ['a re-export', "export * from './b.js';\n"],
  ])('points %s of another entry at its new name', (_, aText) => {
    const io = createMemoryIo()
      .setFile('/out/a.js', aText)
      .setFile('/out/b.js', 'export const b = 1;\n');

    const renamed = rename(
      io,
      [],
      [
        ['a.js', 'a'],
        ['b.js', 'b'],
      ]
    );

    const b = renamed.get('b.js')!;
    expect(b).toMatch(ENTRY('b'));
    expect(io.readText(`/out/${renamed.get('a.js')}`)).toBe(aText.replace('./b.js', `./${b}`));
  });

  it('names an entry after the renamed entry it imports', () => {
    const build = (bText: string) => {
      const io = createMemoryIo()
        .setFile('/out/a.js', "import './b.js';\n")
        .setFile('/out/b.js', bText);
      return rename(
        io,
        [],
        [
          ['a.js', 'a'],
          ['b.js', 'b'],
        ]
      ).get('a.js');
    };

    expect(build('export const b = 1;\n')).not.toBe(build('export const b = 2;\n'));
  });

  // Hashed member by member, the first member's name would carry its partner's bundler name.
  it('settles a cycle of two entries as one unit, whatever the bundler called them', () => {
    const build = (aFile: string, bFile: string) => {
      const io = createMemoryIo()
        .setFile(`/out/${aFile}`, `export const a = () => import('./${bFile}');\n`)
        .setFile(`/out/${bFile}`, `export const b = () => import('./${aFile}');\n`);
      const renamed = rename(
        io,
        [],
        [
          [aFile, 'a'],
          [bFile, 'b'],
        ]
      );
      return { io, a: renamed.get(aFile)!, b: renamed.get(bFile)! };
    };

    const { io, a, b } = build('a.js', 'b.js');
    const other = build('a-x1.js', 'b-x1.js');

    expect(a).toMatch(ENTRY('a'));
    expect(b).toMatch(ENTRY('b'));
    expect(io.readText(`/out/${a}`)).toBe(`export const a = () => import('./${b}');\n`);
    expect(io.readText(`/out/${b}`)).toBe(`export const b = () => import('./${a}');\n`);
    expect([other.a, other.b]).toEqual([a, b]);
  });

  // One package under two npm aliases: the lazy chunk imports its own entry back, so its bytes say
  // which entry. Bundled apart, both land in one output folder; a pool renames them in one pass.
  describe('two entries with the same code, each in a cycle with its lazy chunk', () => {
    const LAZY = { pa: 'chunk-AAAAAAAA.js', pb: 'chunk-BBBBBBBB.js' };
    const build = (...stems: ('pa' | 'pb')[]) => {
      const io = createMemoryIo();
      for (const stem of stems) {
        io.setFile(`/out/${stem}.js`, `export const load = () => import('./${LAZY[stem]}');\n`);
        io.setFile(`/out/${LAZY[stem]}`, `export const back = () => import('./${stem}.js');\n`);
      }
      const renamed = rename(
        io,
        stems.map(stem => LAZY[stem]),
        stems.map(stem => [`${stem}.js`, stem])
      );
      return stems.map(stem => {
        const [entry, lazy] = [renamed.get(`${stem}.js`)!, renamed.get(LAZY[stem])!];
        return { entry, lazy, lazyText: io.readText(`/out/${lazy}`) };
      });
    };

    it.each([
      ['two bundles', () => [...build('pa'), ...build('pb')]],
      ['one bundle', () => build('pa', 'pb')],
    ])('names the chunks apart in %s', (_, buildBoth) => {
      const [a, b] = buildBoth();

      expect(a!.lazy).not.toBe(b!.lazy);
      for (const { entry, lazyText } of [a!, b!]) {
        expect(lazyText).toBe(`export const back = () => import('./${entry}');\n`);
      }
    });
  });

  it('orders chunks that differ only in the entry they import by that entry, not by bundler name', () => {
    const build = (toA: string, toB: string) => {
      const io = createMemoryIo()
        .setFile('/out/a.js', `import './b.js';\nexport const a = () => import('./${toA}');\n`)
        .setFile('/out/b.js', `import './a.js';\nexport const b = () => import('./${toB}');\n`)
        .setFile(`/out/${toA}`, "export const back = () => import('./a.js');\n")
        .setFile(`/out/${toB}`, "export const back = () => import('./b.js');\n");
      const renamed = rename(io, [toA, toB].sort(), [
        ['a.js', 'a'],
        ['b.js', 'b'],
      ]);
      return ['a.js', 'b.js', toA, toB].map(file => renamed.get(file));
    };

    expect(build('chunk-AAAAAAAA.js', 'chunk-BBBBBBBB.js')).toEqual(
      build('chunk-BBBBBBBB.js', 'chunk-AAAAAAAA.js')
    );
  });

  // Under its old name, a cached entry would keep asking for the chunk of the old prefix.
  it('gives an entry in a cycle a new name when the chunk prefix changes', () => {
    const build = (prefix: string) => {
      const io = createMemoryIo()
        .setFile('/out/a.js', "export const load = () => import('./chunk-AAAAAAAA.js');\n")
        .setFile('/out/chunk-AAAAAAAA.js', "export const back = () => import('./a.js');\n");
      const naming = { ...RELATIVE, prefix };
      return rename(io, ['chunk-AAAAAAAA.js'], [['a.js', 'a']], naming).get('a.js');
    };

    expect(build('chunk-')).not.toBe(build('c-'));
  });

  it("keeps an entry's script extension", () => {
    const io = createMemoryIo().setFile('/out/a.mjs', 'export const a = 1;\n');

    expect(rename(io, [], [['a.mjs', 'a']]).get('a.mjs')).toMatch(/^a\.[\w-]{10}\.mjs$/);
  });

  // A chunk that imports an entry back: both are named in one pass. Under
  // chunkFiles.relative: false only the chunk import turns bare; the entry stays relative.
  it('names entries and chunks together, and turns only chunk imports bare', () => {
    const io = createMemoryIo()
      .setFile('/out/a.js', "import './chunk-AAAAAAAA.js';\n")
      .setFile('/out/chunk-AAAAAAAA.js', "export const l = () => import('./a.js');\n");

    const renamed = rename(io, ['chunk-AAAAAAAA.js'], [['a.js', 'a']], BARE);

    const [a, chunk] = [renamed.get('a.js')!, renamed.get('chunk-AAAAAAAA.js')!];
    expect(io.readText(`/out/${a}`)).toBe(`import '${chunk.slice(0, -3)}';\n`);
    expect(io.readText(`/out/${chunk}`)).toBe(`export const l = () => import('./${a}');\n`);
  });

  // Only import specifiers are references: a string or array that happens to name an entry is
  // data, and stays as written.
  it('leaves a plain string naming an entry alone', () => {
    const io = createMemoryIo()
      .setFile(
        '/out/a.js',
        "import './c.js';\nexport const s = 'cannot load ./c.js', list = ['./c.js'];\n"
      )
      .setFile('/out/c.js', 'export const c = 1;\n');

    const renamed = rename(
      io,
      [],
      [
        ['a.js', 'a'],
        ['c.js', 'c'],
      ]
    );

    const c = renamed.get('c.js')!;
    expect(c).toMatch(ENTRY('c'));
    expect(io.readText(`/out/${renamed.get('a.js')}`)).toBe(
      `import './${c}';\nexport const s = 'cannot load ./c.js', list = ['./c.js'];\n`
    );
  });

  // Minified output has no spaces around specifiers: every form must still land on its span.
  it('renames every specifier form in a minified file', () => {
    const io = createMemoryIo()
      .setFile(
        '/out/a.js',
        "import{b}from'./b.js';export*from'./c.js';export const l=()=>import('./chunk-DDDDDDDD.js');\n"
      )
      .setFile('/out/b.js', 'export const b = 1;\n')
      .setFile('/out/c.js', 'export const c = 1;\n')
      .setFile('/out/chunk-DDDDDDDD.js', 'export const d = 1;\n');

    const renamed = rename(
      io,
      ['chunk-DDDDDDDD.js'],
      [
        ['a.js', 'a'],
        ['b.js', 'b'],
        ['c.js', 'c'],
      ],
      BARE
    );

    const [b, c, d] = ['b.js', 'c.js', 'chunk-DDDDDDDD.js'].map(file => renamed.get(file)!);
    expect(io.readText(`/out/${renamed.get('a.js')}`)).toBe(
      `import{b}from'./${b}';export*from'./${c}';export const l=()=>import('${d!.slice(0, -3)}');\n`
    );
  });
});

// Every specifier form the bundlers print; the reference to dep.js is read the same way in both
// modes, so these run under chunkFiles.relative: false, where it also turns bare.
describe('renameByContentCore: chunk import forms', () => {
  const rewrite = (source: string): string => {
    const io = createMemoryIo()
      .setFile('/out/dep.js', 'export const a = 1;\n')
      .setFile('/out/entry.js', source);
    const renamed = renameByContentCore(io, '/out', ['dep.js'], ['entry.js'], BARE, new Map());
    return io.readText('/out/entry.js').split(renamed.get('dep.js')!.slice(0, -3)).join('DEP');
  };

  it.each([
    ['a static import', `import { a } from './dep.js';`, `import { a } from 'DEP';`],
    ['an export-from', `export { a } from './dep.js';`, `export { a } from 'DEP';`],
    ['a dynamic import()', `const m = import('./dep.js');`, `const m = import('DEP');`],
    ['a side-effect import', `import './dep.js';`, `import 'DEP';`],
    // Rolldown with Oxc minification prints a dynamic chunk import this way.
    [
      'a template literal, backticks kept',
      'const m=()=>import(`./dep.js`);',
      'const m=()=>import(`DEP`);',
    ],
  ])('rewrites %s', (_, source, expected) => {
    expect(rewrite(source)).toBe(expected);
  });

  it.each([
    // The lexer reports no specifier for a literal with a substitution, so it cannot be a chunk.
    ['a template literal with a substitution', 'const m=x=>import(`./dep-${x}.js`);'],
    ['a non-script import', `import './styles.css';`],
    ['a script the adapter did not report', `import './local.js';`],
    ['a bare specifier named like the chunk file', `import 'dep.js';`],
    ['a bare package', `import 'react';`],
  ])('leaves %s as written', (_, source) => {
    expect(rewrite(source)).toBe(source);
  });
});

// A chunk's name is a hash of the bytes served, and chunkFiles.relative: false changes those bytes
// (`./x.js` against `x`): flipping it must rename every chunk that imports another, or an immutable
// cache would serve the old bytes under the old name.
describe('renameByContentCore: names follow the import form', () => {
  const namesIn = (naming: typeof RELATIVE, files: Record<string, string>) => {
    const io = createMemoryIo();
    for (const [name, code] of Object.entries(files)) io.setFile(`/out/${name}`, code);
    return renameByContentCore(io, '/out', Object.keys(files), [], naming, new Map());
  };

  it('names an importing chunk apart in the two modes, its leaf alike', () => {
    const files = {
      'chunk-TRUNKTRU.js': "export * from './chunk-LEAFLEAF.js';\n",
      'chunk-LEAFLEAF.js': 'export const leaf = 1;\n',
    };
    const relative = namesIn(RELATIVE, files);
    const bare = namesIn(BARE, files);

    expect(bare.get('chunk-LEAFLEAF.js')).toBe(relative.get('chunk-LEAFLEAF.js'));
    expect(bare.get('chunk-TRUNKTRU.js')).not.toBe(relative.get('chunk-TRUNKTRU.js'));
  });

  // Inside a cycle the names are replaced by positions; the position must keep the form.
  it('names the members of a cycle apart in the two modes', () => {
    const files = {
      'chunk-AAAAAAAA.js': "import './chunk-BBBBBBBB.js';\nexport const a = 1;\n",
      'chunk-BBBBBBBB.js': "export const b = () => import('./chunk-AAAAAAAA.js');\n",
    };
    const relative = namesIn(RELATIVE, files);
    const bare = namesIn(BARE, files);

    for (const file of Object.keys(files)) {
      expect(bare.get(file), file).not.toBe(relative.get(file));
    }
  });
});
