/**
 * `@tactiql/next/loader`: the tactiql compiler as a webpack loader, for Turbopack, which runs
 * webpack loaders (`turbopack.rules`) in worker processes of its own. A call hands the module
 * to the build's one compiler process (see `shared-compiler.ts`), or to this worker's own session
 * where there is none, and gives Turbopack what it answers: the compiler sees the whole
 * project, so the server graph and the client graph get the same documents.
 */
import { currentOptions, type CompileReply, type LoaderOptions, type ReplyError } from './session-host.ts';
import { compileShared } from './shared-compiler.ts';

export { currentOptions, isCall, optionsVariable, sessionCount, wroteAfterScheduling } from './session-host.ts';
export type { LoaderOptions, Traced, TracedCall, TracedSnapshot } from './session-host.ts';

/** The part of webpack's loader context the loader uses; Turbopack implements it. */
interface LoaderContext {
  resourcePath: string;
  mode?: string;
  getOptions(): LoaderOptions;
  async(): (error: Error | null, code?: string, map?: string) => void;
  addDependency(file: string): void;
  /** Turbopack watches the directory with everything in it (`dir/**`), in development and in its file system cache. */
  addContextDependency(directory: string): void;
  emitWarning(warning: Error): void;
}

/** The project's files as the compiler last sent them, by project and mode: a reply sends them when they changed. */
const projectFileLists = new Map<string, { version: number; files: string[] }>();

/** The error Turbopack gets: a module's diagnostics as an error of this call, a thrown error as it was thrown. */
function errorOf(error: ReplyError): Error {
  const made = new Error(error.message);
  if (error.kind === 'thrown' && error.stack !== undefined) made.stack = error.stack;
  return made;
}

/** Hands Turbopack a reply: dependencies first, then warnings, then the module or its error. */
function apply(context: LoaderContext, key: string, code: string, reply: CompileReply, callback: (error: Error | null, code?: string, map?: string) => void): void {
  for (const dependency of reply.dependencies) context.addDependency(dependency);
  if (reply.everyFile) {
    if (reply.files && reply.filesVersion !== undefined) projectFileLists.set(key, { version: reply.filesVersion, files: reply.files });
    for (const file of projectFileLists.get(key)?.files ?? []) context.addDependency(file);
  }
  for (const directory of reply.contexts) context.addContextDependency(directory);
  for (const warning of reply.warnings) context.emitWarning(new Error(warning));
  if (reply.error) return callback(errorOf(reply.error));
  if (reply.code === undefined) return callback(null, code);
  callback(null, reply.code, reply.map);
}

export default function tactiqlLoader(this: LoaderContext, code: string): void {
  const callback = this.async();
  // Next 15 can send the loader every dependency of the route despite
  // the rule excluding foreign code. The compiler never transforms them.
  if (/(?:^|[/\\])node_modules[/\\]/.test(this.resourcePath)) return callback(null, code);
  const given = this.getOptions();
  const { options, current } = currentOptions(given);
  const production = this.mode === 'production';
  const key = JSON.stringify([options.root, options.next?.distDir, production]);
  const known = projectFileLists.get(key);
  compileShared({ file: this.resourcePath, code, given, options, current, production, ...(known ? { filesVersion: known.version } : {}) }).then(
    ({ reply, warning }) => {
      // Said once in the build, on the module that met it (see `compileShared`).
      if (warning) this.emitWarning(new Error(warning));
      apply(this, key, code, reply, callback);
    },
    (error: Error) => callback(error),
  );
}
