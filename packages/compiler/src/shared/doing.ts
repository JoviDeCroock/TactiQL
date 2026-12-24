/**
 * What the compiler was doing when it threw: the task, the operation and the module, kept on
 * the error (`during`) so that a tool reports a bug in tactiql by what it was working on, not by
 * a stack (the CLI's command boundary). The innermost place says the most; outer ones fill in
 * what it left out.
 */
export interface Doing {
  /** `linking`, `printing`, ...: what was being done, in words that go before the operation. */
  task?: string | undefined;
  operation?: string | undefined;
  file?: string | undefined;
  /** The place in `file`, where known (the node a module's analysis last asked the checker about). */
  line?: number | undefined;
  column?: number | undefined;
}

const DOING = Symbol.for('tactiql.doing');

/** Runs `run`; an error it throws carries `doing` (see `doingOf`). */
export function during<T>(doing: Doing, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error && typeof error === 'object') {
      const inner = (error as { [DOING]?: Doing })[DOING];
      Object.defineProperty(error, DOING, { value: { ...doing, ...inner }, configurable: true });
    }
    throw error;
  }
}

/** What the compiler was doing when it threw this, when it said. */
export function doingOf(error: unknown): Doing | undefined {
  return error && typeof error === 'object' ? (error as { [DOING]?: Doing })[DOING] : undefined;
}
