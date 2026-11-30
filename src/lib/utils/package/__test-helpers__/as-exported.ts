import type { PackageInfo } from '../../../domain/utils/package-json.contract.js';
import { NOT_EXPORTED, type NotExported } from '../exports-resolver.js';

// For rows that expect an entry point: NOT_EXPORTED fails the row by name, where reading
// `.entryPoint` off the string would only report undefined.
export function asExported<T extends PackageInfo | null | undefined>(result: T | NotExported): T {
  if (result === NOT_EXPORTED)
    throw new Error('expected an exported entry point, got NOT_EXPORTED');
  return result;
}
