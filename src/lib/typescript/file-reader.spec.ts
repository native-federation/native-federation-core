import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { diskReader } from './file-reader.js';

let root: string;
const at = (name: string) => path.join(root, name);

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-file-reader-')));
  fs.mkdirSync(at('dir'));
  fs.writeFileSync(at('dir/a.ts'), '\uFEFFa');
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

it('tells files, folders and missing paths apart', () => {
  const kinds = (p: string) => [diskReader.isFile(at(p)), diskReader.isDirectory(at(p))];
  expect(kinds('dir/a.ts')).toEqual([true, false]);
  expect(kinds('dir')).toEqual([false, true]);
  expect(kinds('missing')).toEqual([false, false]);
  // Node throws ENOTDIR for a path below a file on some platforms.
  expect(kinds('dir/a.ts/b')).toEqual([false, false]);
});

it('lists names, none for a missing folder', () => {
  expect(diskReader.readDir(at('dir'))).toEqual(['a.ts']);
  expect(diskReader.readDir(at('missing'))).toEqual([]);
});

it('reads a text with its byte order mark, and throws for a missing file', () => {
  expect(diskReader.readText(at('dir/a.ts'))).toBe('\uFEFFa');
  expect(() => diskReader.readText(at('missing'))).toThrow('ENOENT');
});

it('follows a link, and gives a missing path back', () => {
  fs.symlinkSync(at('dir'), at('link'), 'junction');
  expect(diskReader.realpath(at('link/a.ts'))).toBe(at('dir/a.ts'));
  expect(diskReader.realpath(at('missing'))).toBe(at('missing'));
});
