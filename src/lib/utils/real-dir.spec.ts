import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { nodeIo } from './io/node-io-adapter.js';
import { realDirCore } from './real-dir.js';

describe('realDirCore', () => {
  it('resolves the folder through a symlink, the nearest existing one for a deleted folder', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nf-real-dir-')));
    try {
      fs.mkdirSync(path.join(root, 'real'));
      fs.symlinkSync(path.join(root, 'real'), path.join(root, 'link'), 'dir');

      expect(realDirCore(nodeIo, path.join(root, 'link/a.ts'))).toBe(path.join(root, 'real/a.ts'));
      expect(realDirCore(nodeIo, path.join(root, 'link/gone/deeper/a.ts'))).toBe(
        path.join(root, 'real/gone/deeper/a.ts')
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
