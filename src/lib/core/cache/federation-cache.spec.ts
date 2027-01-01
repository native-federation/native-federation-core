import { describe, expect, it } from 'vitest';
import {
  addFlippedFiles,
  addSharedToCache,
  collectInputs,
  collectOutputFiles,
  commitBuiltBundle,
  createFederationCache,
  markUnfinished,
  startBundleRun,
  withStagedShared,
} from './federation-cache.js';
import type { OutputFile } from '../../domain/core/federation-info.contract.js';
import type { FederationCache } from '../../domain/core/federation-cache.contract.js';

// Paths in these specs are already canonical.
const same = (file: string) => file;
const browser = (...fileNames: string[]): OutputFile[] =>
  fileNames.map(fileName => ({ fileName, platform: 'browser' }));

describe('addSharedToCache', () => {
  it('keeps the written files of each bundle under its name', () => {
    const cache = createFederationCache('/cache');

    addSharedToCache(cache, 'vendor-bundle', { entries: {}, outputFiles: browser('a.js') });
    addSharedToCache(cache, 'lib-bundle', {
      entries: {},
      outputFiles: [{ fileName: 'n.js', platform: 'node' }],
    });

    expect(cache.sharedFiles).toEqual({
      'vendor-bundle': browser('a.js'),
      'lib-bundle': [{ fileName: 'n.js', platform: 'node' }],
    });
  });

  // A second run of the same bundle on one cache, e.g. a rebuild that builds an affected shared
  // bundle again, must not report its files twice.
  it('replaces the files of a bundle that runs again', () => {
    const cache = createFederationCache('/cache');

    addSharedToCache(cache, 'vendor-bundle', { entries: {}, outputFiles: browser('a.js') });
    addSharedToCache(cache, 'vendor-bundle', { entries: {}, outputFiles: browser('b.js') });

    expect(cache.sharedFiles).toEqual({ 'vendor-bundle': browser('b.js') });
  });

  it('merges integrity across bundles', () => {
    const cache = createFederationCache('/cache');

    addSharedToCache(cache, 'x', {
      entries: {},
      integrity: { 'a.js': 'h1' },
      outputFiles: [],
    });
    addSharedToCache(cache, 'y', {
      entries: {},
      integrity: { 'b.js': 'h2' },
      outputFiles: [],
    });

    expect(cache.integrity).toEqual({ 'a.js': 'h1', 'b.js': 'h2' });
  });
});

describe('collectOutputFiles', () => {
  // Two separate bundles can emit a byte-identical helper chunk under one content-derived name;
  // both copies land on the same path in the flat output folder.
  it('lists a file that several bundles wrote once, as browser if any of them targets the browser', () => {
    const cache = createFederationCache('/cache');
    cache.sharedFiles = {
      'a-bundle': [
        { fileName: 'a.js', platform: 'node' },
        { fileName: 'chunk-SAME.js', platform: 'node' },
      ],
      'b-bundle': browser('b.js', 'chunk-SAME.js'),
      'c-bundle': [{ fileName: 'chunk-SAME.js', platform: 'node' }],
    };
    commitBuiltBundle(
      cache,
      'exposed',
      { inputs: [], files: browser('Comp.js'), canonicalInputs: [] },
      same
    );

    expect(collectOutputFiles(cache)).toEqual([
      { fileName: 'a.js', platform: 'node' },
      { fileName: 'chunk-SAME.js', platform: 'browser' },
      { fileName: 'b.js', platform: 'browser' },
      { fileName: 'Comp.js', platform: 'browser' },
    ]);
  });

  // Derived on every read: after a rebuild that fails between the shared bundles and the
  // mapping/exposed bundle, it pairs the newest shared files with the last bundle records.
  it('reflects shared files replaced after the bundle records were written', () => {
    const cache = createFederationCache('/cache');
    cache.sharedFiles = { shared: browser('a.old.js') };
    commitBuiltBundle(
      cache,
      'exposed',
      { inputs: [], files: browser('Comp.js'), canonicalInputs: [] },
      same
    );

    cache.sharedFiles = { shared: browser('a.new.js') };

    expect(collectOutputFiles(cache)).toEqual(browser('a.new.js', 'Comp.js'));
  });

  it("keeps a bundle's files until its next record replaces them", () => {
    const cache = createFederationCache('/cache');
    commitBuiltBundle(
      cache,
      'lib',
      {
        inputs: [],
        files: browser('lib.js', 'chunk-OLD.js'),
        canonicalInputs: [],
      },
      same
    );
    commitBuiltBundle(
      cache,
      'exposed',
      { inputs: [], files: browser('Comp.js'), canonicalInputs: [] },
      same
    );

    commitBuiltBundle(
      cache,
      'lib',
      {
        inputs: [],
        files: browser('lib.js', 'chunk-NEW.js'),
        canonicalInputs: [],
      },
      same
    );

    expect(collectOutputFiles(cache)).toEqual(browser('lib.js', 'chunk-NEW.js', 'Comp.js'));
  });
});

// What each mapping or exposed bundle is told changed: everything since its last successful build.
describe('startBundleRun and commitBuiltBundle', () => {
  const built = { inputs: [], canonicalInputs: [], files: [] };

  it('hands a bundle the files of a failed run on top of the next run', () => {
    const cache = createFederationCache('/cache');
    startBundleRun(cache, ['a', 'b'], undefined, same);
    commitBuiltBundle(cache, 'a', built, same);
    commitBuiltBundle(cache, 'b', built, same);

    startBundleRun(cache, ['a', 'b'], ['/ws/x.ts'], same);
    markUnfinished(cache, ['a', 'b']);
    commitBuiltBundle(cache, 'a', built, same);
    // b threw: the run ends here.
    expect(cache.unfinished).toEqual(['b']);

    startBundleRun(cache, ['a', 'b'], ['/ws/y.ts', '/ws/x.ts'], same);

    expect(cache.pendingFiles).toEqual({
      a: ['/ws/y.ts', '/ws/x.ts'],
      b: ['/ws/x.ts', '/ws/y.ts'],
    });
  });

  // What the build asked the resolver about, by importer, staged as the recording resolver does.
  const commitAsked = (
    cache: FederationCache,
    inputs: string[],
    asked: Record<string, Record<string, string | null>>
  ) => {
    cache.stagedDecisions = { a: asked };
    commitBuiltBundle(cache, 'a', { ...built, inputs, canonicalInputs: inputs }, same);
  };

  // A bundler may skip the resolver for a file it did not rebuild, so its answers are kept.
  it('keeps the decisions of an importer the build did not ask about', () => {
    const cache = createFederationCache('/cache');
    const read = ['b.ts', 'c.ts'];
    startBundleRun(cache, ['a'], undefined, same);
    commitAsked(cache, read, { 'b.ts': { 'x.ts': '@org/a' } });
    startBundleRun(cache, ['a'], ['/ws/c.ts'], same);
    commitAsked(cache, read, { 'c.ts': { 'y.ts': null } });

    expect(cache.builtBundles!['a']!.decisions).toEqual({
      'b.ts': { 'x.ts': '@org/a' },
      'c.ts': { 'y.ts': null },
    });
    expect(cache.stagedDecisions).toEqual({});

    startBundleRun(cache, ['a'], undefined, same);

    expect(cache).toMatchObject({ pendingFiles: { a: [] }, unfinished: [] });
    // The inputs and files hold until the bundle is rebuilt.
    expect(cache.builtBundles).toEqual({
      a: { ...built, inputs: read, canonicalInputs: read, decisions: {}, left: [] },
    });
  });

  // The build asked about b.ts, so what it did not repeat is gone, a crossing import it no longer
  // has included.
  it('replaces the decisions of an importer the build asked about', () => {
    const cache = createFederationCache('/cache');
    commitAsked(cache, ['b.ts', 'c.ts'], {
      'b.ts': { 'x.ts': '@org/a', 'y.ts': null },
      'c.ts': { 'z.ts': null },
    });
    commitAsked(cache, ['b.ts', 'c.ts'], { 'b.ts': { 'y.ts': '@org/a' } });
    expect(cache.builtBundles!['a']!.decisions).toEqual({
      'b.ts': { 'y.ts': '@org/a' },
      'c.ts': { 'z.ts': null },
    });

    commitAsked(cache, ['b.ts', 'c.ts'], { 'b.ts': {} });
    expect(cache.builtBundles!['a']!.decisions).toEqual({ 'c.ts': { 'z.ts': null } });
  });

  it('drops the decisions of an importer the bundle no longer reads, and names it once', () => {
    const cache = createFederationCache('/cache');
    commitAsked(cache, ['b.ts', 'c.ts'], { 'c.ts': { 'z.ts': null } });
    commitAsked(cache, ['b.ts'], {});
    expect(cache.builtBundles!['a']).toMatchObject({ decisions: {}, left: ['c.ts'] });

    commitAsked(cache, ['b.ts'], {});
    expect(cache.builtBundles!['a']!.left).toEqual([]);
  });

  // The selection's spelling: symlinks resolved, case folded; here only the fold.
  it('matches an importer asked about in another spelling', () => {
    const cache = createFederationCache('/cache');
    const fold = (file: string) => file.toLowerCase();
    commitAsked(cache, ['b.ts'], { 'B.ts': { 'x.ts': '@org/a' } });
    cache.stagedDecisions = { a: { 'b.ts': { 'y.ts': null } } };
    commitBuiltBundle(cache, 'a', { ...built, inputs: ['b.ts'], canonicalInputs: ['b.ts'] }, fold);

    expect(cache.builtBundles!['a']!.decisions).toEqual({ 'b.ts': { 'y.ts': null } });
  });

  it('replaces the decisions of an importer asked about in another spelling', () => {
    const cache = createFederationCache('/cache');
    const fold = (file: string) => file.toLowerCase();
    commitAsked(cache, ['b.ts'], { 'b.ts': { 'x.ts': '@org/a' } });
    cache.stagedDecisions = { a: { 'B.ts': { 'y.ts': null } } };
    commitBuiltBundle(cache, 'a', { ...built, inputs: ['b.ts'], canonicalInputs: ['b.ts'] }, fold);

    expect(cache.builtBundles!['a']!.decisions).toEqual({ 'B.ts': { 'y.ts': null } });
  });

  // An edited importer that asked nothing imports nothing that crosses any more. One only a flip
  // put in the list may have been skipped by a bundler that caches resolutions: it keeps its own.
  it('drops the decisions of an edited importer that asked nothing, not of a flipped one', () => {
    const cache = createFederationCache('/cache');
    const inputs = ['/ws/b.ts', '/ws/c.ts'];
    const decisions = { '/ws/b.ts': { 'x.ts': '@org/a' }, '/ws/c.ts': { 'x.ts': '@org/a' } };
    commitAsked(cache, inputs, decisions);

    startBundleRun(cache, ['a'], ['/ws/b.ts'], same);
    addFlippedFiles(cache, 'a', ['/ws/b.ts', '/ws/c.ts'], same);
    expect(cache.flippedOnly).toEqual({ a: ['/ws/c.ts'] });
    const told = cache.pendingFiles!['a']!;
    commitBuiltBundle(cache, 'a', { ...built, inputs, canonicalInputs: inputs }, same, told);

    expect(cache.builtBundles!['a']!.decisions).toEqual({ '/ws/c.ts': { 'x.ts': '@org/a' } });
    expect(cache.flippedOnly).toEqual({});
  });

  it('counts a flipped file as edited once a run reports it', () => {
    const cache = createFederationCache('/cache');
    startBundleRun(cache, ['a', 'b'], undefined, same);
    addFlippedFiles(cache, 'a', ['/ws/c.ts'], same);
    startBundleRun(cache, ['a', 'b'], ['/ws/c.ts'], same);

    expect(cache.flippedOnly).toEqual({});
    expect(cache.pendingFiles).toEqual({ a: ['/ws/c.ts'], b: ['/ws/c.ts'] });
  });

  it('matches a flipped file a run reports in another spelling', () => {
    const cache = createFederationCache('/cache');
    const fold = (file: string) => file.toLowerCase();
    startBundleRun(cache, ['a'], undefined, fold);
    addFlippedFiles(cache, 'a', ['/ws/C.ts', '/ws/D.ts'], fold);
    expect(cache.flippedOnly).toEqual({ a: ['/ws/c.ts', '/ws/d.ts'] });

    startBundleRun(cache, ['a'], ['/WS/c.TS'], fold);

    expect(cache.flippedOnly).toEqual({ a: ['/ws/d.ts'] });
  });

  // Core adds to them again before each build, mostly an empty list.
  it('keeps the flipped files of every bundle until it builds', () => {
    const cache = createFederationCache('/cache');
    startBundleRun(cache, ['a', 'b'], ['/ws/x.ts'], same);
    addFlippedFiles(cache, 'a', ['/ws/c.ts'], same);
    addFlippedFiles(cache, 'b', ['/ws/d.ts'], same);
    addFlippedFiles(cache, 'a', [], same);

    expect(cache.flippedOnly).toEqual({ a: ['/ws/c.ts'], b: ['/ws/d.ts'] });
    commitBuiltBundle(cache, 'a', built, same);
    expect(cache.flippedOnly).toEqual({ b: ['/ws/d.ts'] });
  });

  it('forgets every flipped file on a full build', () => {
    const cache = createFederationCache('/cache');
    startBundleRun(cache, ['a'], ['/ws/x.ts'], same);
    addFlippedFiles(cache, 'a', ['/ws/c.ts'], same);
    expect(cache.flippedOnly).toEqual({ a: ['/ws/c.ts'] });

    startBundleRun(cache, ['a'], undefined, same);

    expect(cache.flippedOnly).toEqual({});
  });
});

// fb.inputs: what the adapter's builder hands syncNfFileWatcher.
describe('collectInputs', () => {
  // A mapping and the exposed module that imports it both report the mapping's file.
  it("lists every bundle's inputs, a file two bundles read once", () => {
    const cache = createFederationCache('/cache');
    commitBuiltBundle(
      cache,
      'mapping-bundle',
      {
        inputs: ['/ws/libs/a.ts', '/ws/libs/shared.ts'],
        files: [],
        canonicalInputs: [],
      },
      same
    );
    commitBuiltBundle(
      cache,
      'exposed',
      {
        inputs: ['/ws/src/comp.ts', '/ws/libs/shared.ts'],
        files: [],
        canonicalInputs: [],
      },
      same
    );

    expect(collectInputs(cache)).toEqual([
      '/ws/libs/a.ts',
      '/ws/libs/shared.ts',
      '/ws/src/comp.ts',
    ]);
  });
});

// A run that throws halfway (an abort in watch mode) must not leave the cache holding only the
// bundles that finished: remoteEntry.json would lose the others until a full rebuild.
describe('withStagedShared', () => {
  const entries = (name: string) => ({ [name]: { [name]: `${name}.js` } });
  const seeded = () => {
    const cache = createFederationCache('/cache');
    addSharedToCache(cache, 'vendor-bundle', {
      entries: entries('old'),
      outputFiles: browser('old.js'),
    });
    return cache;
  };

  it('replaces the shared entry files once the run completes', async () => {
    const cache = seeded();

    await withStagedShared(cache, async staged => {
      addSharedToCache(staged, 'vendor-bundle', {
        entries: entries('new'),
        outputFiles: browser('new.js'),
      });
    });

    expect(cache.sharedEntryFiles).toEqual(entries('new'));
    expect(cache.sharedFiles).toEqual({ 'vendor-bundle': browser('new.js') });
    expect(cache.sharedRunIncomplete).toBe(false);
  });

  it('keeps the last complete shared entry files and marks the run incomplete when it throws', async () => {
    const cache = seeded();

    await expect(
      withStagedShared(cache, async staged => {
        addSharedToCache(staged, 'vendor-bundle', {
          entries: entries('new'),
          outputFiles: browser('new.js'),
        });
        throw new Error('aborted');
      })
    ).rejects.toThrow('aborted');

    expect(cache.sharedEntryFiles).toEqual(entries('old'));
    expect(cache.sharedFiles).toEqual({ 'vendor-bundle': browser('old.js') });
    expect(cache.sharedRunIncomplete).toBe(true);
  });

  // The bundles finish in any order; each must add its own keys, not replace the others.
  it('keeps the entry files of every bundle in a run', async () => {
    const cache = createFederationCache('/cache');

    await withStagedShared(cache, async staged => {
      addSharedToCache(staged, 'b-bundle', { entries: entries('b'), outputFiles: [] });
      addSharedToCache(staged, 'a-bundle', { entries: entries('a'), outputFiles: [] });
    });

    expect(cache.sharedEntryFiles).toEqual({ ...entries('b'), ...entries('a') });
  });

  it('keeps the adapter data of every bundle in a run', async () => {
    const cache = createFederationCache('/cache');

    await withStagedShared(cache, async staged => {
      addSharedToCache(staged, 'vendor-bundle', {
        entries: {},
        outputFiles: [],
        adapterData: ['a'],
      });
      addSharedToCache(staged, 'lodash', { entries: {}, outputFiles: [], adapterData: ['b'] });
      addSharedToCache(staged, 'no-data', { entries: {}, outputFiles: [] });
    });

    expect(cache.adapterData).toEqual({ 'vendor-bundle': ['a'], lodash: ['b'] });
  });

  // The adapter reads its data from the cache, so a failed run must not leave it describing
  // bundles that are not the ones being served.
  it('keeps the last complete adapter data when a run throws', async () => {
    const cache = createFederationCache('/cache');
    addSharedToCache(cache, 'vendor-bundle', {
      entries: {},
      outputFiles: [],
      adapterData: ['old'],
    });

    await expect(
      withStagedShared(cache, async staged => {
        addSharedToCache(staged, 'vendor-bundle', {
          entries: {},
          outputFiles: [],
          adapterData: ['new'],
        });
        throw new Error('aborted');
      })
    ).rejects.toThrow('aborted');

    expect(cache.adapterData).toEqual({ 'vendor-bundle': ['old'] });
  });

  // The staged copy starts from the cache, so any field it does not reset explicitly would carry
  // the previous run's files and hashes into the new set.
  it('starts a run from empty integrity, sharedFiles and adapterData', async () => {
    const cache = seeded();
    addSharedToCache(cache, 'lib-bundle', {
      entries: {},
      integrity: { 'c-OLD.js': 'sha384-OLD' },
      outputFiles: browser('c-OLD.js'),
      adapterData: ['old'],
    });

    await withStagedShared(cache, async staged => {
      addSharedToCache(staged, 'vendor-bundle', {
        entries: entries('new'),
        integrity: { 'c-NEW.js': 'sha384-NEW' },
        outputFiles: browser('new.js', 'c-NEW.js'),
      });
    });

    expect(cache.integrity).toEqual({ 'c-NEW.js': 'sha384-NEW' });
    expect(cache.sharedFiles).toEqual({ 'vendor-bundle': browser('new.js', 'c-NEW.js') });
    expect(cache.adapterData).toBeUndefined();
  });

  it('does not add a retried run to the previous one', async () => {
    const cache = seeded();
    const run = async (staged: FederationCache) => {
      addSharedToCache(staged, 'vendor-bundle', {
        entries: entries('new'),
        outputFiles: [],
      });
    };

    await withStagedShared(cache, run);
    await withStagedShared(cache, run);

    expect(cache.sharedEntryFiles).toEqual(entries('new'));
  });
});
