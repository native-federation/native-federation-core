import { describe, expect, it } from 'vitest';
import { versionFromPackageJsonCore } from './version-from-package-json.js';
import { createMemoryIo } from '../utils/io/__test-helpers__/memory-io.js';

const context = { workspaceRoot: '/ws' };
const io = createMemoryIo()
  .setFile('/ws/package.json', JSON.stringify({ name: 'ws', version: '1.2.3' }))
  .setFile('/ws/apps/shell/package.json', JSON.stringify({ name: 'shell', version: '4.5.6' }))
  .setFile('/ws/apps/shell/index.ts', '')
  .setFile('/ws/apps/none/package.json', JSON.stringify({ name: 'none' }))
  .setFile('/ws/apps/empty/package.json', JSON.stringify({ name: 'empty', version: '' }))
  .setFile('/ws/apps/number/package.json', JSON.stringify({ name: 'number', version: 1 }));
const read = (file: string) => versionFromPackageJsonCore(io, file).get(context);

describe('versionFromPackageJson', () => {
  it('reads the file relative to the workspace root', async () => {
    await expect(read('package.json')).resolves.toBe('1.2.3');
    await expect(read('apps/shell/package.json')).resolves.toBe('4.5.6');
  });

  it.each(['none', 'empty', 'number'])(
    'throws, naming the file, for a version that is %s',
    async kind => {
      await expect(read(`apps/${kind}/package.json`)).rejects.toThrow(
        `/ws/apps/${kind}/package.json has no version. Add one there, or set version to a string ` +
          "such as '1.2.3'."
      );
    }
  );

  // A folder is the 4.x projectPath habit.
  it.each(['apps/shell', 'apps/missing/package.json'])('throws, naming it, for %s', async file => {
    await expect(read(file)).rejects.toThrow(`Could not resolve '/ws/${file}'.`);
  });
});
