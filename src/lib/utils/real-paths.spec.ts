import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { nodeIo } from './io/node-io-adapter.js';
import { createRealPaths } from './real-paths.js';

describe('createRealPaths', () => {
  it('resolves the folder through a symlink, the nearest existing one for a deleted folder', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-real-paths-')));
    try {
      fs.mkdirSync(path.join(root, 'real'));
      fs.symlinkSync(path.join(root, 'real'), path.join(root, 'link'), 'dir');

      const real = createRealPaths(nodeIo);
      expect(real.file(path.join(root, 'link/a.ts'))).toBe(path.join(root, 'real/a.ts'));
      expect(real.file(path.join(root, 'link/gone/deeper/a.ts'))).toBe(
        path.join(root, 'real/gone/deeper/a.ts')
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // Node's plain realpath keeps the case it was given; the memory port's does not.
  it('spells the folder as on disk', () => {
    const at = (p: string) => path.join(path.resolve('/ws'), p);
    const io = { ...nodeIo, exists: () => true, realpath: (p: string) => p };
    const real = createRealPaths({ ...io, realpathNative: () => at('libs/ui') });
    expect(real.file(at('libs/UI/a.ts'))).toBe(at('libs/ui/a.ts'));
  });
});
