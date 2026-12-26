import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { doingOf } from '@tactiql/compiler';
import { atCommand } from './at.ts';
import { diffCommand } from './diff.ts';
import { UsageError } from './errors.ts';
import { VERSION as CLI_VERSION } from './guide.ts';
import { initProject } from './init.ts';
import { runnable, runner } from './runner.ts';
import { impactCommand } from './impact.ts';
import { transform } from './transform.ts';
import { Context, failedEnvelope } from './context.ts';
import { COMMANDS, LSP_OPTIONS, PARSED, help, unknownCommand, type CommandOptions } from './help.ts';
import { withCompiler, modules } from './project.ts';
import { codegenCommand } from './codegen.ts';
import { checkCommand } from './check.ts';
import { persistCommand } from './persist.ts';
import { agents } from './agents.ts';
import { explain } from './explain.ts';
import { printFixture, print } from './print.ts';
import { explainRead } from './why.ts';
import { usageCommand } from './usage.ts';

/**
 * Runs the CLI. Every command what it prints names is written as this project runs it (`runnable`):
 * the form of the directory it runs in, the `--cwd` one once the arguments are read.
 */
export async function main(argv: string[]): Promise<void> {
  // The language server owns stdout: nothing else may write there, and nothing it writes is rewritten.
  if (argv[0] === 'lsp' && !argv.includes('--help') && !argv.includes('-h')) {
    process.exit(await lsp(argv.slice(1)));
  }
  let form = runner(process.cwd());
  const saved = { log: console.log, error: console.error, write: process.stdout.write };
  const rewrite = (values: unknown[]) => values.map((value) => (typeof value === 'string' ? runnable(value, form) : value));
  console.log = (...values: unknown[]) => saved.log(...rewrite(values));
  console.error = (...values: unknown[]) => saved.error(...rewrite(values));
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) =>
    (saved.write as (...args: unknown[]) => boolean).call(process.stdout, typeof chunk === 'string' ? runnable(chunk, form) : chunk, ...rest)) as typeof process.stdout.write;
  try {
    await mainIn(argv, (directory) => (form = runner(directory)));
  } finally {
    console.log = saved.log;
    console.error = saved.error;
    process.stdout.write = saved.write;
  }
}

/** `tactiql lsp --stdio`: serves until the client says exit; the exit code is 0 after a shutdown request. */
async function lsp(args: readonly string[]): Promise<number> {
  if (!args.includes('--stdio') || args.some((arg) => !LSP_OPTIONS.includes(arg))) {
    console.error(`tactiql lsp takes --stdio, the only transport (got ${args.length ? args.join(' ') : 'nothing'}).\n\n${help('lsp')}`);
    return 2;
  }
  // What the compiler or a library prints would break the protocol's framing: it goes to stderr.
  for (const name of ['log', 'info', 'debug', 'warn'] as const) console[name] = (...values: unknown[]) => console.error(...values);
  const { serve } = await import('./lsp/server.ts');
  return serve(process.stdin, process.stdout, CLI_VERSION);
}

async function mainIn(argv: string[], runsIn: (directory: string) => void): Promise<void> {
  const started = performance.now();
  let context: Context | undefined;
  try {
    const { values, positionals } = parseArgs({
      // A bare `--poll` (no number after it) looks every second.
      args: argv.map((arg, index) => (arg === '--poll' && !/^\d+$/.test(argv[index + 1] ?? '') ? '--poll=1000' : arg)),
      allowPositionals: true,
      options: PARSED,
    });
    const [command, ...rest] = positionals;
    runsIn(resolve(values.cwd ?? process.cwd()));
    if (values.version) {
      if (command) throw new UsageError('Run "tactiql --version" without a command.');
      if (values.json) new Context(resolve(values.cwd ?? process.cwd()), true).emit({ ok: true, cliVersion: CLI_VERSION, diagnostics: [] });
      else console.log(CLI_VERSION);
      return;
    }
    if (!command || values.help) {
      console.log(help(command));
      return;
    }
    if (!COMMANDS[command]) throw unknownCommand(command, `\n\n${help()}`);
    context = new Context(resolve(values.cwd ?? process.cwd()), values.json ?? false);
    context.command = command;
    process.exitCode = await run(context, command, rest, { ...values, outDir: values['out-dir'], failOn: values['fail-on'], dryRun: values['dry-run'], noAgents: values['no-agents'] });
  } catch (error) {
    const usage = error instanceof UsageError || (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
    // What the compiler says to the user starts with `tactiql:` (a config it cannot use); anything else is a bug in tactiql.
    const internal = !usage && !String((error as Error)?.message).startsWith('tactiql:');
    const ended = (error as Error)?.name === 'CheckerEnded';
    const said = internal ? internalMessage(context?.command ?? argv.find((arg) => !arg.startsWith('-')), error, context)
      : ended ? endedMessage(error as Error, context) : (error as Error).message;
    if (context?.json || argv.includes('--json')) {
      // The envelope of every other answer, so tools read one shape; `error` repeats the message.
      const kind = error instanceof UsageError ? error.kind : usage ? 'usage' : internal ? 'internal' : ended ? 'checker' : 'config';
      const file = error instanceof UsageError ? error.file : doingOf(error)?.file;
      const nearest = error instanceof UsageError ? error.nearest : undefined;
      const failure = failedEnvelope(kind, said, file ? context?.display(file) ?? file : null, context?.started ?? started, nearest);
      console.log(JSON.stringify(failure, null, 2));
    }
    // Where it was thrown only when asked: what it was doing is what a report needs.
    console.error(process.env.TACTIQL_DEBUG && process.env.TACTIQL_DEBUG !== '0' ? `${said}\n${(error as Error)?.stack ?? ''}` : said);
    // Config problems surface as errors from loading the config or the project.
    process.exitCode = 2;
  }
}

/** The checker process ended (`CheckerEnded`): its message, with the module and place the compiler was at. */
function endedMessage(error: Error, context: Context | undefined): string {
  const file = placeOf(doingOf(error), context);
  return file ? error.message.replace(/^(tactiql: the TypeScript checker process ended \([^)]*\))/, `$1 while ${doingOf(error)?.task ?? 'compiling'} ${file}`) : error.message;
}

/** `file:line:column` of what the compiler was doing, as the command shows paths. */
function placeOf(doing: ReturnType<typeof doingOf>, context: Context | undefined): string | undefined {
  const shown = doing?.file ? context?.display(doing.file) ?? doing.file : undefined;
  return shown && doing?.line !== undefined ? `${shown}:${doing.line}:${doing.column ?? 1}` : shown;
}

/**
 * A throw in tactiql itself, as the command boundary says it: the command, what the compiler was
 * doing (`during`: the operation and module), the message, and that it is a bug to report.
 */
function internalMessage(command: string | undefined, error: unknown, context: Context | undefined): string {
  const doing = doingOf(error);
  const file = placeOf(doing, context);
  const what = doing?.task || doing?.operation
    ? ` while ${[doing.task, doing.operation].filter(Boolean).join(' ')}${file ? ` in ${file}` : ''}`
    : file ? ` in ${file}` : '';
  const message = error instanceof Error ? error.message : String(error);
  return `tactiql${command ? ` ${command}` : ''} stopped on an error in tactiql itself${what}: ${message}\n` +
    'This is a bug in tactiql: report it with this message and the command. TACTIQL_DEBUG=1 prints where it was thrown.';
}

async function run(
  context: Context,
  command: string,
  args: string[],
  options: CommandOptions,
): Promise<number> {
  if (options.opportunities && (command !== 'print' || options.fixture !== undefined)) {
    throw new UsageError('Use --opportunities with tactiql print [files-or-names...] without --fixture.');
  }
  switch (command) {
    case 'explain':
      return explain(context, args[0]);
    case 'agents':
      return agents(args, options, runner(context.cwd));
    case 'init':
      if (options.noAgents && options.skills) throw new UsageError('--skills writes files for coding agents and --no-agents leaves them out: give one of them.');
      return initProject(context, { agents: !options.noAgents, skills: options.skills ?? false, dryRun: options.dryRun ?? false, config: options.config, schema: options.schema, headers: options.header ?? [] });
    case 'codegen':
      return codegenCommand(context, options);
    case 'check':
      return checkCommand(context, args, options);
    case 'diff':
      return withCompiler(context, options.config, (compiler) => diffCommand(context, compiler, { ...options, files: modules(context, compiler, args) }));
    case 'print':
      if (options.fixture !== undefined) return withCompiler(context, options.config, (compiler) => printFixture(context, compiler, options.fixture!, options.type, args));
      return withCompiler(context, options.config, (compiler) => print(context, compiler, args, options.fields ?? false, options.opportunities ?? false));
    case 'transform':
      return withCompiler(context, options.config, (compiler) =>
        transform(context, compiler, args, { outDir: options.outDir, stdout: options.stdout ?? false, verify: options.verify ?? false }));
    case 'why':
      return withCompiler(context, options.config, (compiler) => explainRead(context, compiler, args[0], options.brief ?? false));
    case 'at':
      return withCompiler(context, options.config, (compiler) =>
        atCommand(context, compiler, args[0], { reads: options.reads, resolve: options.resolve }, (files) => modules(context, compiler, files)));
    case 'impact':
      return impactCommand(context, args, { manifests: options.manifest ?? [], schema: options.schema, projects: options.project ?? [], failOn: options.failOn },
        (config, use) => withCompiler(context, config ?? options.config, use));
    case 'usage':
      return withCompiler(context, options.config, (compiler) => usageCommand(context, compiler, args, { unused: options.unused ?? false, deprecated: options.deprecated ?? false }));
    case 'persist':
      return persistCommand(context, args, options);
  }
  throw unknownCommand(command, '');
}

export { JSON_VERSION, type Context } from './context.ts';
export { optionsTaken } from './help.ts';
export { askFewer, nearestName, typenamesText } from './print.ts';
export { type CompilerPool, useCompilerPool } from './project.ts';
