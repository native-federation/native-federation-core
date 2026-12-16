import { logger } from '../utils/logger.js';

interface RebuildResult {
  success: boolean;
  cancelled?: boolean;
  /** What the rebuild threw. */
  error?: unknown;
}

export type TrackResult<T = never> =
  { type: 'completed'; result: RebuildResult } | { type: 'interrupted'; value: T };

/** Runs one build at a time, the latest one asked for. */
export class RebuildQueue {
  // Every earlier call is aborted already, so the latest is the only one left to abort or wait for.
  private latest?: { controller: AbortController; settled: Promise<void> };

  /**
   * Aborts the running build and starts `rebuildFn` once it has settled. A call superseded while it
   * waits never runs `rebuildFn` and resolves as `cancelled`: keep its changed files for the next.
   * `interruptPromise` aborts this build when it settles first.
   */
  async track<T = never>(
    rebuildFn: (signal: AbortSignal) => Promise<RebuildResult>,
    interruptPromise?: Promise<T>
  ): Promise<TrackResult<T>> {
    const previous = this.latest;
    const controller = new AbortController();
    let settle!: () => void;
    const current = { controller, settled: new Promise<void>(resolve => (settle = resolve)) };
    // Registered before anything waits, so the next call waits for this one.
    this.latest = current;

    if (previous && !previous.controller.signal.aborted) {
      logger.info('Aborting 1 bundling task(s)..');
      previous.controller.abort();
    }

    let finished = false;
    const run = async (): Promise<TrackResult<T>> => {
      try {
        if (previous) await previous.settled;
        const result = controller.signal.aborted
          ? { success: false, cancelled: true }
          : await rebuildFn(controller.signal);
        return { type: 'completed', result };
      } catch (error) {
        return { type: 'completed', result: { success: false, error } };
      } finally {
        finished = true;
      }
    };
    const build = run();

    try {
      if (!interruptPromise) return await build;
      const interrupted = interruptPromise.then(value => ({ type: 'interrupted' as const, value }));
      return await Promise.race([build, interrupted]);
    } finally {
      if (!finished) controller.abort();
      await build;
      settle();
      if (this.latest === current) this.latest = undefined;
    }
  }

  /** Aborts the running build and cancels a waiting one. */
  dispose(): void {
    this.latest?.controller.abort();
  }
}
