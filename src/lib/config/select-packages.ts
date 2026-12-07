import type {
  ExternalConfigInput,
  PackagesOp,
  RecordedPackages,
} from '../domain/config/dependency-config.contract.js';
import { matchesName } from '../utils/path-patterns.js';
import { logger } from '../utils/logger.js';

// They load before the import map, so sharing one breaks the page; an `.override` may still add one.
export const RUNTIME_PACKAGES = [
  'es-module-shims',
  '@softarc/native-federation-orchestrator',
  '@softarc/native-federation-runtime',
  'vanilla-native-federation',
];

interface SelectedPackage {
  cfg: ExternalConfigInput;
  // Set by `.override`: its `requiredVersion` is resolved per key, not from the base cfg.
  overridden: boolean;
}

export type SelectedPackages = Map<string, SelectedPackage>;

// Each call works on what the calls before it left, so the order they are written in decides.
export function selectPackages(
  { base, ops }: RecordedPackages,
  declared: Iterable<string>
): SelectedPackages {
  const selected: SelectedPackages = new Map();
  for (const name of declared) {
    if (!matchesAny(name, RUNTIME_PACKAGES)) selected.set(name, { cfg: base, overridden: false });
  }
  for (const op of ops) apply(selected, op);
  return selected;
}

const matchesAny = (name: string, patterns: readonly string[]) =>
  patterns.some(pattern => matchesName(name, pattern));

function apply(selected: SelectedPackages, op: PackagesOp): void {
  switch (op.kind) {
    case 'only':
      for (const name of [...selected.keys()]) {
        if (!matchesAny(name, op.names)) selected.delete(name);
      }
      return;
    case 'skip':
      for (const name of [...selected.keys()]) {
        if (matchesAny(name, op.names)) selected.delete(name);
      }
      return;
    case 'patch':
      for (const pattern of op.names) {
        const matched = [...selected].filter(([name]) => matchesName(name, pattern));
        if (matched.length === 0) {
          logger.warn(
            `Ignoring patch for '${pattern}': it matches no shared package (unknown dependency, ` +
              'skipped, not selected by only(), or a secondary entry point).'
          );
        }
        for (const [name, entry] of matched) {
          selected.set(name, { ...entry, cfg: { ...entry.cfg, ...op.cfg } });
        }
      }
      return;
    case 'override':
      // Moved to the end, where 4.x listed every override.
      for (const [name, cfg] of Object.entries(op.packages)) {
        selected.delete(name);
        selected.set(name, { cfg, overridden: true });
      }
      return;
    default:
      throw new Error(
        `shared.packages records a call this core does not know, ` +
          `'${String((op as { kind?: unknown }).kind)}'. Another core copy behind ` +
          `@softarc/native-federation/config is the likely cause.`
      );
  }
}
