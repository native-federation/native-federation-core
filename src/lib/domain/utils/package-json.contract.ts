export interface PackageInfo {
  packageName: string;
  entryPoint: string;
  version: string;
  esm: boolean;
}

export interface PartialPackageJson {
  module: string;
  main: string;
  browser?: string | Record<string, string | false>;
}

// Reads `package.json` files and finds a package's install.
export interface PackageJsonRepository {
  /** Nearest `node_modules/<pkg>/package.json` walking up from `projectRoot`. */
  findDepPackageJson(packageName: string, projectRoot: string): string | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readJson(filePath: string): any;
  exists(filePath: string): boolean;
}

type ExportCondition =
  | 'import'
  | 'require'
  | 'node'
  | 'cjs'
  | 'esm'
  | 'default'
  | 'types'
  | 'browser'
  | (string & {});

export type ExportEntry =
  | string
  | null
  | undefined
  | { [key in ExportCondition]?: ExportEntry }
  | ExportEntry[];
