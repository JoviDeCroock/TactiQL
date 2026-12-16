/**
 * A failure of the TypeScript checker the compiler asks, told apart from an error in tactiql itself:
 * - a panic of the checker: the request is answered with the Go runtime's message (and its stack on the typescript
 *   backend), and the checker goes on answering. The module being analysed fails with TACTIQL2009 at the place the
 *   analysis last asked about, and the rest of the project compiles.
 * - its process gone (killed, out of memory): every request after it fails, so nothing more compiles. The compile stops
 *   with `CheckerEnded`, a `tactiql:` error that says which module it was compiling and to run it again.
 * An error of tactiql itself is still thrown (the CLI's internal error, exit 2).
 */
export interface CheckerFailure {
  /** The first line of the checker's message (`panic: runtime error: invalid memory address ...`). */
  summary: string;
  /** The rest of the checker's message (the Go stack), printed only under TACTIQL_DEBUG. */
  stack?: string;
}

/**
 * The error every request gives once the checker process has ended: said as tactiql says a problem to the user, with the
 * module it was compiling when one is known (the CLI and the plugins add where, see `during`).
 */
export class CheckerEnded extends Error {
  override readonly name = 'CheckerEnded';
  readonly ended: string;
  constructor(ended: string) {
    super(`tactiql: the TypeScript checker process ended (${ended}), so nothing more is compiled. Run the command again (restart a dev server); if it ends again at the same place, report it with this message.`);
    this.ended = ended;
  }
}

type Transport = Partial<Record<'requestSync' | 'requestBinarySync', (...args: unknown[]) => unknown>> & {
  child?: { exitCode: number | null; signalCode: string | null; pid?: number | undefined };
};

/** What watches each request (`Watchdog`, checker-watchdog.ts): begun before it is sent, ended after it; why it ended the checker, if it did. */
export interface RequestWatch {
  begin(): void;
  end(): void;
  ended(): string | undefined;
}

/**
 * Makes every request through the checker's channel throw `CheckerEnded` once its process is gone, instead of the
 * pipe's error (`EBADF: bad file descriptor, write`, an unexpected end of file): the process's exit is only seen when the
 * event loop runs, which a synchronous compile does not let it do, so the channel's own errors say it first. `watch`
 * gives what watches each request, if anything does: when it ended the checker, its reason is what `CheckerEnded` says.
 */
export function guardTransport(transport: Transport | undefined, watch?: () => RequestWatch | undefined): void {
  if (!transport) return;
  for (const name of ['requestSync', 'requestBinarySync'] as const) {
    const request = transport[name];
    if (!request) continue;
    const send = request.bind(transport);
    transport[name] = (...args: unknown[]) => {
      const watching = watch?.();
      watching?.begin();
      try {
        return send(...args);
      } catch (error) {
        const ended = watching?.ended() ?? channelEnded(error, transport.child);
        throw ended ? new CheckerEnded(ended) : error;
      } finally {
        watching?.end();
      }
    };
  }
}

/** How the checker process ended, when an error of its channel says it has (or its exit was already seen). */
function channelEnded(error: unknown, child: Transport['child']): string | undefined {
  if (child?.signalCode) return `killed by signal ${child.signalCode}`;
  if (child && child.exitCode !== null && child.exitCode !== undefined) return `exited with code ${child.exitCode}`;
  const code = (error as { code?: unknown } | undefined)?.code;
  if (code === 'EBADF' || code === 'EPIPE') return 'its channel is closed';
  const eof = /^Unexpected EOF while reading from child process \((.*)\)/.exec(error instanceof Error ? error.message : '');
  return eof ? (eof[1] === 'unknown reason' ? 'its channel ended' : eof[1]) : undefined;
}

/** The panic an error is, if the checker answered a request with one. */
export function checkerFailureOf(error: unknown): CheckerFailure | undefined {
  if (!(error instanceof Error) || error instanceof CheckerEnded) return undefined;
  const [first = '', ...rest] = error.message.split('\n');
  if (!/^panic: /.test(first)) return undefined;
  const stack = rest.join('\n').trim();
  return { summary: first.trim(), ...(stack ? { stack } : {}) };
}

/** What TACTIQL2009 says: what failed, that nothing of the module is compiled, and what to do. */
export function checkerFailureMessage(failure: CheckerFailure, debug: boolean): string {
  return `The TypeScript checker failed (${failure.summary}) while tactiql analysed this module, at or after this place, so nothing of ` +
    'it is compiled. This is a bug in the checker or in how tactiql asks it: report it with this message and the code here' +
    (debug && failure.stack ? `.\n${failure.stack}` : ' (TACTIQL_DEBUG=1 adds the checker\'s stack).');
}
