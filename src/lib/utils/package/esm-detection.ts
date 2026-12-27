import { hasEsmSyntax } from '../lex-imports.js';

export type ModuleFormat = 'esm' | 'cjs' | 'unknown';

/** Node's format rule keyed on extension alone; `.js` stays ambiguous. */
export const classifyByExtension = (entryPoint: string): ModuleFormat => {
  if (entryPoint.endsWith('.mjs')) return 'esm';
  if (entryPoint.endsWith('.cjs')) return 'cjs';
  if (entryPoint.endsWith('.js')) return 'unknown';
  return 'esm';
};

export const isCjsCandidate = (input: {
  esm?: boolean;
  entryPoint: string;
  /** Nearest package.json `type` for an ambiguous `.js`. */
  packageType?: 'module' | 'commonjs';
  /** Lazy source for fallback content sniff; only read for an ambiguous `.js`. */
  readSource?: () => string;
}): boolean => {
  if (input.esm === true) return false;

  const fmt = classifyByExtension(input.entryPoint);
  if (fmt === 'esm') return false;
  if (fmt === 'cjs') return true;

  if (input.packageType === 'module') return false;
  if (input.readSource) {
    try {
      if (hasEsmSyntax(input.readSource())) return false;
    } catch {
      // Unreadable or not lexable: the guarded build-time require() still backstops a wrong guess.
    }
  }
  return true;
};
