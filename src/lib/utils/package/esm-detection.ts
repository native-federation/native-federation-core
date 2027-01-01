import { hasEsmSyntax } from '../lex-imports.js';

export const isCjsCandidate = (input: {
  esm?: boolean;
  entryPoint: string;
  /** Nearest package.json `type` for an ambiguous `.js`. */
  packageType?: 'module' | 'commonjs';
  readSource?: () => string;
}): boolean => {
  if (input.entryPoint.endsWith('.cjs')) return true;
  // Anything else, such as a `.json`, is never blindly required.
  if (!input.entryPoint.endsWith('.js') || input.esm === true) return false;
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
