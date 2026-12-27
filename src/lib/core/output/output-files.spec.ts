import { expect, it } from 'vitest';
import { toOutputFiles } from './output-files.js';

// Two chunks of one bundle that get the same content also get one name.
it('names a file that a bundle reports twice once', () => {
  expect(toOutputFiles(['a.js', 'chunk-L.js', 'chunk-L.js'], 'browser', ['chunk-L.js'])).toEqual([
    { fileName: 'a.js', platform: 'browser' },
    { fileName: 'chunk-L.js', platform: 'browser', chunk: true },
  ]);
});
