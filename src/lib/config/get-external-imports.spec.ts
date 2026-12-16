import { describe, expect, it } from 'vitest';
import * as path from 'path';
import { getExternalImportsCore } from './get-external-imports.js';
import { createMemoryIo } from '../utils/io/__test-helpers__/memory-io.js';

const ROOT = path.resolve('/proj');
const f = (rel: string) => path.join(ROOT, rel);

describe('getExternalImportsCore', () => {
  it('collects bare external specifiers from import and export declarations', () => {
    const io = createMemoryIo().setFile(
      f('entry.ts'),
      `import { a } from 'react';
       export { b } from '@angular/core';`
    );
    expect(getExternalImportsCore(io, f('entry.ts')).sort()).toEqual(['@angular/core', 'react']);
  });

  it('detects CommonJS require() specifiers', () => {
    const io = createMemoryIo().setFile(f('entry.ts'), `const x = require('lodash');`);
    expect(getExternalImportsCore(io, f('entry.ts'))).toEqual(['lodash']);
  });

  // provideAnimationsAsync() reaches @angular/animations/browser only this way (core#168).
  it('detects dynamic import() specifiers', () => {
    const io = createMemoryIo().setFile(
      f('entry.ts'),
      `const load = () => import('@angular/animations/browser');
       const tpl = () => import(\`lazy-dep\`);`
    );
    expect(getExternalImportsCore(io, f('entry.ts')).sort()).toEqual([
      '@angular/animations/browser',
      'lazy-dep',
    ]);
  });

  it('follows relative dynamic imports', () => {
    const io = createMemoryIo()
      .setFile(f('entry.ts'), `const m = () => import('./lazy');`)
      .setFile(f('lazy.ts'), `import 'lazy-external';`);
    expect(getExternalImportsCore(io, f('entry.ts'))).toEqual(['lazy-external']);
  });

  // The target is only known at runtime, so there is nothing to keep.
  it('ignores dynamic imports with a computed specifier', () => {
    const io = createMemoryIo().setFile(
      f('entry.ts'),
      'const load = (name) => import(name); const t = (n) => import(`pkg/${n}`);'
    );
    expect(getExternalImportsCore(io, f('entry.ts'))).toEqual([]);
  });

  it('follows relative imports and does not treat them as external', () => {
    const io = createMemoryIo()
      .setFile(f('entry.ts'), `import './local';`)
      .setFile(f('local.ts'), `import 'external-dep';`);
    expect(getExternalImportsCore(io, f('entry.ts'))).toEqual(['external-dep']);
  });

  it('resolves a relative import to a directory index file', () => {
    const io = createMemoryIo()
      .setFile(f('entry.ts'), `import './feature';`)
      .setFile(f('feature/index.ts'), `import 'feat-dep';`);
    expect(getExternalImportsCore(io, f('entry.ts'))).toEqual(['feat-dep']);
  });

  it('does not revisit files (handles cycles)', () => {
    const io = createMemoryIo()
      .setFile(f('a.ts'), `import './b'; import 'dep-a';`)
      .setFile(f('b.ts'), `import './a'; import 'dep-b';`);
    expect(getExternalImportsCore(io, f('a.ts')).sort()).toEqual(['dep-a', 'dep-b']);
  });

  it('returns nothing when the entry file does not exist', () => {
    expect(getExternalImportsCore(createMemoryIo(), f('missing.ts'))).toEqual([]);
  });

  // ts.preProcessFile loses the import in the first two, and real packages hold both.
  it.each([
    ['after a regex with a backtick', "const r = /`/;\nimport 'dep';\nconst s = /`/;", ['dep']],
    ['in a namespace re-export', `export * as ns from 'dep';`, ['dep']],
    [
      'in a dynamic import',
      `const load = () => import('dep', { with: { type: 'json' } });`,
      ['dep'],
    ],
    ['with a computed argument', `import('dep' + name);`, []],
    ['in source order', `import{a as b}from'dep-b';export{c}from'dep';`, ['dep-b', 'dep']],
    ['next to a require() call', `import 'dep'; require('cjs-dep');`, ['dep', 'cjs-dep']],
    [
      'next to a split require() call',
      `import 'dep'; require /**/ ('cjs-dep');`,
      ['dep', 'cjs-dep'],
    ],
    [
      'next to an optional require() call',
      `import 'dep'; require?.('cjs-dep');`,
      ['dep', 'cjs-dep'],
    ],
    ['in a file the lexer rejects', `let a = ) ; import 'dep';`, ['dep']],
  ])('reads a JavaScript import %s', (_, source, expected) => {
    const io = createMemoryIo().setFile(f('node_modules/pkg/entry.mjs'), source);
    expect(getExternalImportsCore(io, f('node_modules/pkg/entry.mjs'))).toEqual(expected);
  });

  it('reads a JSX file, whose text the lexer would take for a comment', () => {
    const io = createMemoryIo().setFile(
      f('node_modules/pkg/entry.jsx'),
      `<a>http://x</a>; import('dep');`
    );
    expect(getExternalImportsCore(io, f('node_modules/pkg/entry.jsx'))).toEqual(['dep']);
  });

  // Workspace source may hold JSX in a .js file; the lexer would take its text for a comment.
  it('parses a workspace package linked into node_modules', () => {
    const io = createMemoryIo()
      .setFile(f('libs/ui/index.js'), `<p>Only image/* files</p>; import('dep'); /* */`)
      .setSymlink(f('node_modules/ui'), f('libs/ui'));
    expect(getExternalImportsCore(io, f('node_modules/ui/index.js'))).toEqual(['dep']);
  });

  // TypeScript does not read this form, so the name shows that the lexer read the file.
  it.each(['js', 'mjs', 'cjs'])('lexes a .%s file that only mentions require', ext => {
    const source = `// no require here\nimport source dep from 'dep';`;
    const io = createMemoryIo().setFile(f(`node_modules/pkg/entry.${ext}`), source);
    expect(getExternalImportsCore(io, f(`node_modules/pkg/entry.${ext}`))).toEqual(['dep']);
  });
});
