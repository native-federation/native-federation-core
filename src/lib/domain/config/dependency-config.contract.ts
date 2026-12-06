export type IncludeSecondariesOptions =
  { skip?: string | string[]; resolveGlob?: boolean; keepAll?: boolean } | boolean;

export interface AutoRequiredOptions {
  version?: 'auto' | string;
  /** Controls how the resolved package.json version is emitted.
   * - 'exact' => "1.2.3"
   * - '^' | '~' => '^1.2.3' or '~1.2.3'
   * - 'minor' => maps to '^' (allow minor bumps)
   * - 'patch' => maps to '~' (allow patch bumps)
   */
  range?: 'exact' | '^' | '~' | 'minor' | 'patch';
}

export interface DependencyConfig {
  singleton?: boolean;
  strictVersion?: boolean;
  requiredVersion?: string;
  version?: string;
  includeSecondaries?: IncludeSecondariesOptions;
  platform?: 'browser' | 'node';
  build?: 'separate' | 'package' | 'pool';
  pool?: string;
  chunks?: boolean;
  shareScope?: string;
  preload?: boolean;
  packageInfo?: {
    entryPoint: string;
    version?: string;
    esm?: boolean;
  };
}

export interface NormalizedDependencyConfig {
  singleton: boolean;
  strictVersion: boolean;
  requiredVersion: string;
  version?: string;
  includeSecondaries?: boolean;
  shareScope?: string;
  pool?: string;
  preload?: true;
  // Set only when the user set it on a dependency with a bundle of its own.
  chunks?: boolean;
  platform: 'browser' | 'node';
  build: 'default' | 'separate' | 'package' | 'pool';
  packageInfo?: {
    entryPoint: string;
    version: string;
    esm: boolean;
  };
}

export type SharedDependenciesConfig = Record<string, DependencyConfig>;

export type NormalizedSharedDependenciesConfig = Record<string, NormalizedDependencyConfig>;

export type ExternalConfigInput = Omit<DependencyConfig, 'requiredVersion'> & {
  requiredVersion?: string | AutoRequiredOptions;
};

export type ShareAllExternalsOptions = ExternalConfigInput;

export type ShareExternalsOptions = Record<string, ExternalConfigInput>;

export type ResolvedExternalConfig = Omit<DependencyConfig, 'includeSecondaries'> & {
  includeSecondaries?: boolean;
};

export type ResolvedSharedExternalsConfig = Record<string, ResolvedExternalConfig>;
