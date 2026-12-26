/**
 * `tactiql check --watch`: checks the project, then again on every change, printing what
 * changed. Changes are found the way a dev server finds them (`BuildSession.changed`): the
 * project's files, the tsconfig and what it extends, the schema, the config file and the
 * modules it imports, packages that appear. The file system's events say when to look; every
 * `poll` ms (1 s by default) the session also looks at the time of every file it knows, so an
 * event that comes late or never (a busy machine, a network volume) costs at most that long.
 */
import { existsSync, statSync, watch, type FSWatcher } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { BuildSession, fileStamp, formatDiagnostic, type CheckResult, type Diagnostic, type ResolvedConfig } from '@tactiql/compiler';

/** What the watch needs of the CLI's context. */
export interface WatchContext {
  readonly json: boolean;
  readonly color: boolean;
  /** Offsets as lines and columns, by the texts read so far. */
  readonly positions: { forget(): void };
  config: ResolvedConfig;
  display(file: string): string;
  log(message: string): void;
  /** One line of JSON: the `check --json` envelope of a result. */
  envelope(result: CheckResult, ok: boolean, started: number): Record<string, unknown>;
  failure(message: string, started: number): Record<string, unknown>;
}

export interface WatchOptions {
  /** Ends the watch (SIGINT by default). */
  signal?: AbortSignal;
  /** `--poll`: no file system events; the session looks every this many ms. */
  poll?: number;
}

/** Directories whose changes are never the project's. */
const IGNORED = /(^|[\\/])(node_modules|\.git|dist|\.next[^\\/]*|\.vite|coverage)([\\/]|$)/;

/**
 * Checks the project and keeps checking it after each change. Resolves when the watch ends
 * with the exit code: 1 when the last check had errors, 0 otherwise.
 */
export async function checkWatch(context: WatchContext, configFile: string, options: WatchOptions = {}): Promise<number> {
  const session = new BuildSession({ config: configFile });
  // `--json` keeps stderr for failures to run: a config that does not load is in the line (`configError`).
  session.log = (message) => {
    if (!context.json) context.log(message);
  };
  let last = new Map<string, string>();
  let errors = 0;

  /** Checks the project; prints what differs from the last check. */
  const check = (changed: readonly string[], configError?: string) => {
    const started = performance.now();
    const compiler = session.compiler!;
    context.config = session.config;
    // The offsets of this check are in the files as they are now, those of related places and fixes too.
    context.positions.forget();
    const result = compiler.check();
    const byFile = new Map<string, Diagnostic[]>();
    for (const diagnostic of result.diagnostics) {
      const list = byFile.get(diagnostic.file) ?? [];
      list.push(diagnostic);
      byFile.set(diagnostic.file, list);
    }
    const now = new Map([...byFile].map(([file, diagnostics]) => [file, JSON.stringify(diagnostics.map(({ code, severity, start, end, message }) => [code, severity, start, end, message]))]));
    const differ = [...new Set([...now.keys(), ...last.keys()])].filter((file) => now.get(file) !== last.get(file)).sort();
    const first = !last.size && !changed.length;
    last = now;
    errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error').length;
    const warnings = result.diagnostics.length - errors;
    if (configError) errors++;
    if (context.json) {
      const line = { ...context.envelope(result, errors === 0, started), changed: changed.map((file) => context.display(file)), ...(configError ? { configError } : {}) };
      process.stdout.write(JSON.stringify(line) + '\n');
      return;
    }
    for (const file of differ) {
      const diagnostics = byFile.get(file);
      if (!diagnostics) {
        context.log(`${context.display(file)}: no problems now\n`);
        continue;
      }
      for (const diagnostic of diagnostics) context.log(formatDiagnostic(diagnostic, { cwd: session.config.root, color: context.color }) + '\n');
    }
    const time = Math.round(performance.now() - started);
    const what = first ? 'Checked the project' : `${changed.map((file) => context.display(file)).join(', ') || 'a file'} changed`;
    const stamp = new Date().toTimeString().slice(0, 8);
    context.log(`[${stamp}] ${what}: ${errors} error(s), ${warnings} warning(s) in ${byFile.size} module(s), ${result.operations.length} operation(s) · ${time}ms. Watching…`);
  };

  // What changed since the last check: reported by the file system under the root, and
  // found by looking (files outside it, packages that appear).
  const pending = new Map<string, 'create' | 'update' | 'delete'>();
  const flush = () => {
    const compiler = session.compiler!;
    const known = new Set(compiler.projectFiles());
    const reported = [...pending].map(([file, event]) => ({ file, event: event === 'update' && !known.has(file) && existsSync(file) ? 'create' as const : event }));
    pending.clear();
    if (reported.length) session.changed(reported);
    else session.rebuild();
    // Modules created since, and all of them after the config restarted the session.
    session.watchProjectFiles();
    const changed = session.lastChanged.filter((file) => file !== session.config.output);
    if (changed.length) check(changed, session.configError);
  };
  let stopped = options.signal?.aborted ?? false;
  let wake: (() => void) | undefined;
  const stop = () => {
    stopped = true;
    wake?.();
  };
  if (options.signal) options.signal.addEventListener('abort', stop, { once: true });
  else process.once('SIGINT', stop);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let watcher: FSWatcher | undefined;
  let watched: string | undefined;
  const watchProject = (root: string) => {
    if (options.poll !== undefined || watched === root) return;
    watcher?.close();
    watched = root;
    try {
      const active = watch(root, { recursive: true }, (_, name) => {
        if (!name) return;
        const file = join(root, name.toString());
        if (IGNORED.test(relative(root, file).split(sep).join('/')) || file === context.config.output) return;
        // A directory's own events: what changed in it is reported for its files.
        if (isDirectory(file)) return;
        pending.set(file, existsSync(file) ? 'update' : 'delete');
        clearTimeout(timer);
        timer = setTimeout(() => {
          timer = undefined;
          wake?.();
        }, 80);
      });
      active.on('error', () => active.close());
      watcher = active;
    } catch {
      // No recursive watch on this platform: looking finds the changes, more slowly.
    }
  };
  const poll = setInterval(() => {
    if (!timer) wake?.();
  }, options.poll ?? 1000);

  // A generator can temporarily leave a schema incomplete or missing. Wait
  // for an input to change before trying again, even with a short --poll.
  // Keep the other edits queued until there is a schema to check them with.
  let failed: Map<string, string | undefined> | undefined;
  try {
    while (!stopped) {
      const retry: string[] = [];
      for (const [file, stamp] of failed ?? []) if (fileStamp(file) !== stamp) retry.push(file);
      if (!failed || retry.length) {
        const started = performance.now();
        try {
          if (!session.compiler) {
            pending.clear();
            await session.start(dirname(configFile), { serve: false, production: false });
            session.watchProjectFiles();
            check(retry);
          } else {
            flush();
          }
          watchProject(session.config.root);
          failed = undefined;
        } catch (error) {
          if (!session.failed || !(error instanceof Error) || !error.message.startsWith('tactiql:') ||
              error.name === 'CheckerEnded' || !session.startupFiles.length) throw error;
          errors = 1;
          failed = new Map(session.startupFiles.map((file) => [file, fileStamp(file)]));
          if (context.json) {
            const changed = (session.compiler ? session.lastChanged : retry).map((file) => context.display(file));
            process.stdout.write(JSON.stringify({ ...context.failure(error.message, started), changed }) + '\n');
          } else context.log(`${error.message}\nWatching…`);
        }
      }
      if (!stopped) await new Promise<void>((resolve) => { wake = resolve; });
      wake = undefined;
    }
    return errors ? 1 : 0;
  } finally {
    clearInterval(poll);
    clearTimeout(timer);
    watcher?.close();
    session.close({ manifest: false });
    options.signal?.removeEventListener('abort', stop);
    process.off('SIGINT', stop);
  }
}

function isDirectory(file: string): boolean {
  try {
    return statSync(file).isDirectory();
  } catch {
    return false;
  }
}
