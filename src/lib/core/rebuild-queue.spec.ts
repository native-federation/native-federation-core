import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RebuildQueue } from './rebuild-queue.js';
import { logger } from '../utils/logger.js';

/** A rebuild that only settles once its abort signal fires. */
const abortable =
  (onAbort?: () => void) =>
  (signal: AbortSignal): Promise<{ success: boolean; cancelled?: boolean }> =>
    new Promise(resolve => {
      signal.addEventListener('abort', () => {
        onAbort?.();
        resolve({ success: false, cancelled: true });
      });
    });

describe('RebuildQueue', () => {
  afterEach(() => vi.restoreAllMocks());

  it('completes a single build', async () => {
    const result = await new RebuildQueue().track(async () => ({ success: true }));
    expect(result).toEqual({ type: 'completed', result: { success: true } });
  });

  it('maps a rejected rebuild to a failed completion', async () => {
    const result = await new RebuildQueue().track(async () => {
      throw new Error('boom');
    });
    expect(result).toMatchObject({ type: 'completed', result: { success: false } });
  });

  it('aborts an in-flight build when a new one is tracked', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    const queue = new RebuildQueue();
    let aborted = false;

    const first = queue.track(abortable(() => (aborted = true)));
    const second = await queue.track(async () => ({ success: true }));

    expect(second).toEqual({ type: 'completed', result: { success: true } });
    expect(aborted).toBe(true);
    expect(info).toHaveBeenCalledWith(expect.stringContaining('Aborting 1'));
    await first;
  });

  it('resolves as interrupted (and aborts the build) when the interrupt wins', async () => {
    const queue = new RebuildQueue();
    let aborted = false;
    let interrupt!: (value: string) => void;
    const interruptPromise = new Promise<string>(r => (interrupt = r));

    const tracked = queue.track(
      abortable(() => (aborted = true)),
      interruptPromise
    );
    interrupt('stop');

    expect(await tracked).toEqual({ type: 'interrupted', value: 'stop' });
    expect(aborted).toBe(true);
  });

  it('dispose aborts active builds', async () => {
    const queue = new RebuildQueue();
    let aborted = false;
    const tracked = queue.track(abortable(() => (aborted = true)));

    queue.dispose();

    await tracked;
    expect(aborted).toBe(true);
  });

  describe('overlapping calls', () => {
    beforeEach(() => void vi.spyOn(logger, 'info').mockImplementation(() => undefined));

    const cancelled = { type: 'completed', result: { success: false, cancelled: true } };
    const completed = { type: 'completed', result: { success: true } };

    /** Builds that ignore their signal, like a bundler that cannot be stopped. */
    const recorder = () => {
      const log = { started: [] as string[], finished: [] as string[], running: 0, max: 0 };
      const build = (name: string) => async () => {
        log.started.push(name);
        log.max = Math.max(log.max, ++log.running);
        await new Promise(resolve => setTimeout(resolve, 5));
        log.running--;
        log.finished.push(name);
        return { success: true };
      };
      return { log, build };
    };

    it.each([3, 5])('runs one build at a time for %i calls, the first and the last', async n => {
      const queue = new RebuildQueue();
      const { log, build } = recorder();
      const names = Array.from({ length: n }, (_, i) => `b${i}`);

      const results = await Promise.all(names.map(name => queue.track(build(name))));

      expect(log.max).toBe(1);
      expect(log.started).toEqual([names[0], names.at(-1)]);
      expect(results).toEqual([completed, ...Array(n - 2).fill(cancelled), completed]);
    });

    it('keeps to one build when calls arrive as an earlier one settles', async () => {
      const queue = new RebuildQueue();
      const { log, build } = recorder();

      const first = queue.track(build('a'));
      const second = queue.track(build('b'));
      const third = first.then(() => queue.track(build('c')));
      await Promise.all([first, second, third]);
      await queue.track(build('d'));

      expect(log.max).toBe(1);
      expect(log.started.at(-1)).toBe('d');
    });

    it('settles a superseded call only once the running build has', async () => {
      const queue = new RebuildQueue();
      const { log, build } = recorder();

      void queue.track(build('a'));
      const second = queue.track(build('b'));
      const third = queue.track(build('c'));
      await second;

      expect(log.finished).toEqual(['a']);
      await third;
    });

    // The adapters drain their changed files inside the build and put them back when it fails.
    it('leaves the changed files of a superseded call to the next build', async () => {
      const queue = new RebuildQueue();
      const pending = new Set<string>();
      const built: string[][] = [];
      const save = (file: string) => {
        pending.add(file);
        return queue.track(async signal => {
          const files = [...pending];
          pending.clear();
          await new Promise(resolve => setTimeout(resolve, 5));
          if (signal.aborted) {
            for (const f of files) pending.add(f);
            return { success: false, cancelled: true };
          }
          built.push(files);
          return { success: true };
        });
      };

      await Promise.all([save('a'), save('b'), save('c')]);

      expect(built.map(files => files.sort())).toEqual([['a', 'b', 'c']]);
    });

    it.each([
      ['rejects', () => Promise.reject(new Error('boom'))],
      [
        'throws before it returns a promise',
        () => {
          throw new Error('boom');
        },
      ],
    ])('builds the next call after a build that %s', async (_, failing) => {
      const queue = new RebuildQueue();

      const [first, second] = await Promise.all([
        queue.track(failing),
        queue.track(async () => ({ success: true })),
      ]);

      expect(first).toMatchObject({ type: 'completed', result: { error: new Error('boom') } });
      expect(second).toEqual(completed);
      expect(await queue.track(async () => ({ success: true }))).toEqual(completed);
    });

    it('interrupts a waiting call without building it', async () => {
      const queue = new RebuildQueue();
      const { log, build } = recorder();

      const first = queue.track(build('a'));
      const second = queue.track(build('b'), Promise.resolve('stop'));

      expect(await second).toEqual({ type: 'interrupted', value: 'stop' });
      expect(log).toMatchObject({ started: ['a'], running: 0 });
      await first;
    });

    it('rejects with a rejected interrupt, once the build it aborts has settled', async () => {
      const queue = new RebuildQueue();
      const { log, build } = recorder();
      let signal!: AbortSignal;

      const tracked = queue.track(
        s => {
          signal = s;
          return build('a')();
        },
        Promise.reject(new Error('gone'))
      );

      await expect(tracked).rejects.toThrow('gone');
      expect(signal.aborted).toBe(true);
      expect(log.running).toBe(0);
    });

    it('does not abort a finished build when its interrupt settles later', async () => {
      const queue = new RebuildQueue();
      let interrupt!: () => void;
      let signal!: AbortSignal;

      await queue.track(
        async s => {
          signal = s;
          return { success: true };
        },
        new Promise<void>(resolve => (interrupt = resolve))
      );
      interrupt();
      await new Promise(resolve => setTimeout(resolve));

      expect(signal.aborted).toBe(false);
    });

    it('dispose cancels a waiting call, and a later call still waits for the running build', async () => {
      const queue = new RebuildQueue();
      const { log, build } = recorder();

      const first = queue.track(build('a'));
      const second = queue.track(build('b'));
      queue.dispose();
      const third = queue.track(build('c'));

      expect(await second).toEqual(cancelled);
      expect(await third).toEqual(completed);
      expect(log).toMatchObject({ started: ['a', 'c'], max: 1 });
      await first;
    });
  });
});
