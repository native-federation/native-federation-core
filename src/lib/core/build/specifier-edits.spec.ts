import { decode, encode } from '@jridgewell/sourcemap-codec';
import { describe, expect, it } from 'vitest';
import { applyEdits, shiftSourceMap, type SpecifierEdit } from './specifier-edits.js';
import { createMemoryIo } from '../../utils/io/__test-helpers__/memory-io.js';

// The edit replacing the text inside the quotes of `specifier`.
const edit = (source: string, specifier: string, text: string): SpecifierEdit => {
  const start = source.indexOf(specifier);
  return { start, end: start + specifier.length, text };
};

describe('applyEdits', () => {
  it('changes nothing but the edited spans', () => {
    const source = `import{a as b}from"./dep.js";const  x =   b;\n\n// kept as is\nexport{x}\n`;
    expect(applyEdits(source, [edit(source, './dep.js', 'dep')])).toBe(
      source.replace('./dep.js', 'dep')
    );
  });

  // On the string itself: the memory IO decodes with TextDecoder, which already drops the BOM.
  it('keeps a BOM in front of the first edit', () => {
    const source = `\uFEFFimport './dep.js';`;
    expect(applyEdits(source, [edit(source, './dep.js', 'dep')])).toBe(`\uFEFFimport 'dep';`);
  });
});

describe('shiftSourceMap', () => {
  it('shifts the map columns after an edit on the same line and leaves other lines alone', () => {
    const source = `import{a}from"./dep.js";import"./side.js";function foo(){return a}\nfoo();\n`;
    const fooColumn = source.indexOf('function foo');
    const returnColumn = source.indexOf('return a');
    const map = {
      version: 3,
      sources: ['src/a.ts'],
      names: ['foo'],
      mappings: encode([
        [
          [0, 0, 0, 0],
          [fooColumn, 0, 10, 0, 0],
          [returnColumn, 0, 11, 2],
        ],
        [[0, 0, 20, 0]],
      ]),
    };
    const io = createMemoryIo().setFile('/chunk.js.map', JSON.stringify(map));
    const edits = [edit(source, './dep.js', 'dep'), edit(source, './side.js', 'side')];

    shiftSourceMap(io, '/chunk.js.map', source, edits);

    const rewritten = applyEdits(source, edits);
    const shifted = JSON.parse(io.readText('/chunk.js.map'));
    const [line1, line2] = decode(shifted.mappings);

    expect(line1![0]).toEqual([0, 0, 0, 0]);
    expect(line1![1]).toEqual([rewritten.indexOf('function foo'), 0, 10, 0, 0]);
    expect(line1![2]).toEqual([rewritten.indexOf('return a'), 0, 11, 2]);
    expect(line2).toEqual([[0, 0, 20, 0]]);
    expect(shifted.sources).toEqual(map.sources);
    expect(shifted.names).toEqual(map.names);
  });
});
