import type { PreparedSkipList, SkipList } from '../domain/config/skip-list.contract.js';
import { removedInV5 } from './migration-guide.js';

export function prepareSkipList(skipList: SkipList): PreparedSkipList {
  assertSkipNames(skipList, 'skip', "skip: ['name']");
  return { strings: new Set(skipList) };
}

export function isInSkipList(entry: string, skipList: PreparedSkipList): boolean {
  return skipList.strings.has(entry);
}

export function assertSkipNames(names: readonly unknown[], where: string, form: string): void {
  if (names.every(name => typeof name === 'string')) return;
  throw removedInV5(`A RegExp or function in ${where}`, `the names to skip: ${form}`, 'skip-list');
}
