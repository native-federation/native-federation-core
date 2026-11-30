import { type ProjectData } from '@sheriff-arch/sheriff-core';
import * as path from 'path';
import type { ScannedEdge } from './provider-shapes.js';

export type GetProjectData = (
  entryPoint: string,
  cwd: string,
  options: { includeExternalLibraries: boolean; includeRawImports: boolean }
) => ProjectData;

export interface WorkspaceImports {
  // In the order the per-entry merge first inserted them; `file` is the key imports() takes,
  // `name` is sheriff's workspace-relative spelling of it.
  files: readonly { file: string; name: string }[];
  imports(file: string): readonly ScannedEdge[];
}

// sheriff reads the real disk, not the IoPort.
export function sheriffImports(
  getProjectData: GetProjectData,
  workspaceRoot: string,
  entryFiles: readonly string[]
): WorkspaceImports {
  // Rooted at workspaceRoot because its root-relative results are re-joined onto it.
  const projectData = entryFiles.reduce(
    (acc, entryFile) => ({
      ...acc,
      ...getProjectData(path.relative(workspaceRoot, entryFile), workspaceRoot, {
        includeExternalLibraries: true,
        includeRawImports: true,
      }),
    }),
    {} as ProjectData
  );

  const files = Object.keys(projectData)
    .filter(name => projectData[name])
    .map(name => ({ file: path.join(workspaceRoot, name), name }));
  const edges = new Map(
    files.map(({ file, name }) => [file, toEdges(projectData[name]!, workspaceRoot)])
  );

  return { files, imports: file => edges.get(file) ?? [] };
}

function toEdges(fileInfo: ProjectData[string], workspaceRoot: string): ScannedEdge[] {
  const resolved = [...new Set(fileInfo.imports ?? [])].flatMap(imp => {
    const file = path.join(workspaceRoot, imp);
    // Only canned specs list an import without its specifiers; the resolved path stands in, so
    // it never equals a mapping name.
    const raw = fileInfo.rawImports?.[imp];
    return (raw?.length ? raw : [file]).map(specifier => ({ specifier, file }));
  });
  const bare = [...(fileInfo.externalLibraries ?? []), ...(fileInfo.unresolvedImports ?? [])];
  return [...resolved, ...bare.map(specifier => ({ specifier, file: null }))];
}
