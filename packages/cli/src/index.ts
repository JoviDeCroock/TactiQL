import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  Compiler,
  formatDiagnostic,
  formatExplanation,
  loadConfig,
  printFragment,
  registry,
  useColor,
  why,
  writeSchemaModule,
  type Diagnostic,
  type LinkedOperation,
  type ResolvedConfig,
  type WhyResult,
} from '@nogql/compiler';
import { UsageError } from './errors.ts';
import { agentGuide } from './guide.ts';
import { initProject } from './init.ts';

/** Version of the `--json` envelope. Bumped on incompatible changes. */
export const JSON_VERSION = 1;

interface Command {
  usage: string;
  summary: string;
  details?: string;
  example: string;
}

const COMMANDS: Record<string, Command> = {
  init: {
    usage: 'nogql init [--agents]',
    summary: 'Create nogql.config.ts (when missing) and generate the schema module',
    details:
      'Detects schema.graphql (or another *.graphql file) in the current directory. With --agents, also writes the\n' +
      'guide for coding agents into AGENTS.md, between markers, replacing the section when it is already there.',
    example: 'nogql init --agents',
  },
  codegen: {
    usage: 'nogql codegen',
    summary: 'Generate the TypeScript schema module from the GraphQL schema',
    example: 'nogql codegen',
  },
  check: {
    usage: 'nogql check [files...]',
    summary: 'Analyze the project, or only the given modules and what their queries spread',
    details:
      'Exit code 0: no errors. 1: there are errors. 2: usage or config problem.\n' +
      'Checking a module that only has fragments reports its own problems; problems of a fragment inside a query\n' +
      '(arguments, conflicts) are reported for the module that starts the query.',
    example: 'nogql check src/TodoList.tsx --json',
  },
  print: {
    usage: 'nogql print [files-or-names...]',
    summary: 'Print the GraphQL documents: what each component fetches',
    details:
      'Arguments that are files select the operations and fragments of those modules (a fragment as written, with\n' +
      'its arguments in the syntax of the fragment arguments RFC); other arguments select\n' +
      'operations whose name contains them. With --json: name, kind, id, document, variables (with the source\n' +
      'expression each is computed from) and the fragments each operation includes, with their modules.',
    example: 'nogql print src/TodoList.tsx --json',
  },
  why: {
    usage: 'nogql why <file>:<line>:<column>',
    summary: 'Explain where the read at a position ends up, or why it cannot be traced',
    details:
      'Prints the field the read selects, the fragment or operation it lands in, the response path, and every\n' +
      'operation that includes it through which fragments. Lines and columns start at 1.',
    example: 'nogql why src/TodoItem.tsx:5:20',
  },
  persist: {
    usage: 'nogql persist [file]',
    summary: 'Write the persisted operations manifest ({ id: document })',
    example: 'nogql persist dist/persisted-operations.json',
  },
  agents: {
    usage: 'nogql agents',
    summary: 'Print the guide for coding agents, to pipe into AGENTS.md or CLAUDE.md',
    details: '"nogql init --agents" writes it into AGENTS.md instead, replacing the nogql section when there is one.',
    example: 'nogql agents > CLAUDE.md',
  },
  explain: {
    usage: 'nogql explain [code]',
    summary: 'Explain a diagnostic code and how to fix it; lists all codes without one',
    example: 'nogql explain NOGQL1001',
  },
};

const OPTIONS = `Options:
  --json            Print one JSON object on stdout ({ "version": ${JSON_VERSION}, "ok": ..., "diagnostics": [...] })
  --config <file>   Config file (default: nogql.config.{ts,mjs,js,json})
  --cwd <dir>       Directory to run in
  -h, --help        Show help`;

function help(command?: string): string {
  const entry = command ? COMMANDS[command] : undefined;
  if (entry) {
    return `${entry.usage}\n\n${entry.summary}.\n${entry.details ? `\n${entry.details}\n` : ''}\nExample:\n  ${entry.example}\n\n${OPTIONS}\n`;
  }
  const width = Math.max(...Object.values(COMMANDS).map((value) => value.usage.length - 6));
  const lines = Object.values(COMMANDS).map((value) => `  ${value.usage.slice(6).padEnd(width)}  ${value.summary}`);
  return `nogql <command> [options]\n\nCommands:\n${lines.join('\n')}\n\n${OPTIONS}\n\nRun "nogql <command> --help" for an example.\n`;
}


interface Position {
  line: number;
  column: number;
  offset: number;
}

interface JsonDiagnostic {
  code: string;
  severity: string;
  title: string | undefined;
  message: string;
  help: string | undefined;
  file: string;
  range: { start: Position; end: Position };
  related: { file: string; range: { start: Position; end: Position }; message: string }[];
  fix: { description: string; edits: { file: string; range: { start: Position; end: Position }; text: string }[] } | undefined;
}

/** Turns offsets into 1-based lines and columns, reading each file once. */
class Positions {
  private texts = new Map<string, string>();

  at(file: string, offset: number): Position {
    let text = this.texts.get(file);
    if (text === undefined) {
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        text = '';
      }
      this.texts.set(file, text);
    }
    const before = text.slice(0, offset);
    const line = before.split('\n').length;
    return { line, column: offset - (before.lastIndexOf('\n') + 1) + 1, offset };
  }

  range(file: string, start: number, end: number): { start: Position; end: Position } {
    return { start: this.at(file, start), end: this.at(file, end) };
  }
}

class Context {
  readonly cwd: string;
  readonly json: boolean;
  readonly color = useColor();
  readonly positions = new Positions();
  readonly started = performance.now();
  config!: ResolvedConfig;

  constructor(cwd: string, json: boolean) {
    this.cwd = cwd;
    this.json = json;
  }

  /** Paths in output are relative to the project root. */
  display(file: string): string {
    const root = this.config?.root ?? this.cwd;
    return relative(root, file) || file;
  }

  /** Logs go to stderr, so stdout stays machine-readable. */
  log(message: string): void {
    console.error(message);
  }

  emit(payload: Record<string, unknown>): void {
    console.log(JSON.stringify({ version: JSON_VERSION, ...payload }, null, 2));
  }

  diagnostic(diagnostic: Diagnostic): JsonDiagnostic {
    const { positions } = this;
    return {
      code: diagnostic.code,
      severity: diagnostic.severity,
      title: diagnostic.title,
      message: diagnostic.message,
      help: diagnostic.help,
      file: this.display(diagnostic.file),
      range: positions.range(diagnostic.file, diagnostic.start, diagnostic.end),
      related: (diagnostic.related ?? []).map((related) => ({
        file: this.display(related.file),
        range: positions.range(related.file, related.start, related.end),
        message: related.message,
      })),
      fix: diagnostic.fix && {
        description: diagnostic.fix.description,
        edits: diagnostic.fix.edits.map((edit) => ({
          file: this.display(edit.file),
          range: positions.range(edit.file, edit.start, edit.end),
          text: edit.text,
        })),
      },
    };
  }

  /** Human output of diagnostics on stderr; returns whether there were no errors. */
  report(diagnostics: readonly Diagnostic[]): boolean {
    const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error').length;
    if (this.json) return errors === 0;
    for (const diagnostic of diagnostics) {
      this.log(formatDiagnostic(diagnostic, { cwd: this.config.root, color: this.color }) + '\n');
    }
    const warnings = diagnostics.length - errors;
    if (errors || warnings) this.log(`${errors} error(s), ${warnings} warning(s)`);
    return errors === 0;
  }

  operation(operation: LinkedOperation) {
    return {
      name: operation.name,
      kind: operation.kind,
      id: operation.id,
      file: this.display(operation.file),
      document: operation.document,
      ...(operation.persistedDocument !== operation.document ? { persistedDocument: operation.persistedDocument } : {}),
      variables: operation.variables.map((variable) => ({
        name: variable.name,
        type: variable.type,
        expression: variable.expr,
        ...(variable.default !== undefined ? { default: variable.default } : {}),
      })),
      fragments: operation.fragments.map((fragment) => ({ name: fragment.name, file: this.display(fragment.file) })),
    };
  }
}

export async function main(argv: string[]): Promise<void> {
  let context: Context | undefined;
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        config: { type: 'string' },
        cwd: { type: 'string' },
        json: { type: 'boolean' },
        agents: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
    const [command, ...rest] = positionals;
    if (!command || values.help) {
      console.log(help(command));
      return;
    }
    if (!COMMANDS[command]) throw new UsageError(`Unknown command "${command}".\n\n${help()}`);
    context = new Context(resolve(values.cwd ?? process.cwd()), values.json ?? false);
    process.exitCode = await run(context, command, rest, values);
  } catch (error) {
    const usage = error instanceof UsageError || (error as { code?: string }).code?.startsWith('ERR_PARSE_ARGS');
    const message = (error as Error).message;
    if (context?.json || argv.includes('--json')) {
      console.log(JSON.stringify({ version: JSON_VERSION, ok: false, error: message, diagnostics: [] }, null, 2));
    }
    console.error(usage ? message : (error as Error).stack ?? message);
    // Config problems surface as errors from loading the config or the project.
    process.exitCode = 2;
  }
}

async function load(context: Context, file: string | undefined): Promise<ResolvedConfig> {
  try {
    context.config = await loadConfig(context.cwd, file);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  return context.config;
}

async function withCompiler<T>(context: Context, file: string | undefined, use: (compiler: Compiler) => T): Promise<T> {
  const config = await load(context, file);
  let compiler: Compiler;
  try {
    compiler = await Compiler.create(config);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  try {
    return use(compiler);
  } finally {
    compiler.close();
  }
}

/** Resolves module arguments, which must be part of the project. */
function modules(context: Context, compiler: Compiler, files: readonly string[]): string[] {
  return files.map((file) => {
    const path = resolve(context.cwd, file);
    if (!compiler.analyze(path)) throw new UsageError(`${file} is not a module of the TypeScript project ${context.display(compiler.config.tsconfig)}.`);
    return path;
  });
}

async function run(
  context: Context,
  command: string,
  args: string[],
  options: { config?: string | undefined; agents?: boolean | undefined },
): Promise<number> {
  switch (command) {
    case 'explain':
      return explain(context, args[0]);
    case 'agents':
      process.stdout.write(agentGuide());
      return 0;
    case 'init':
      return initProject(context, { agents: options.agents ?? false });
    case 'codegen': {
      const config = await load(context, options.config);
      const changed = writeSchemaModule(config);
      if (context.json) context.emit({ ok: true, diagnostics: [], output: context.display(config.output), changed });
      else console.log(`${changed ? 'Wrote' : 'Up to date:'} ${context.display(config.output)}`);
      return 0;
    }
    case 'check':
      return withCompiler(context, options.config, (compiler) => {
        const files = args.length ? modules(context, compiler, args) : undefined;
        const result = compiler.check(files);
        const ok = context.report(result.diagnostics);
        const time = Math.round(performance.now() - context.started);
        if (context.json) {
          context.emit({
            ok,
            diagnostics: result.diagnostics.map((diagnostic) => context.diagnostic(diagnostic)),
            operations: result.operations.map((operation) => ({
              name: operation.name,
              kind: operation.kind,
              id: operation.id,
              file: context.display(operation.file),
            })),
          });
        } else if (ok) {
          console.log(`${result.operations.length} operation(s) OK`);
        }
        context.log(`Checked ${files ? `${files.length} module(s)` : 'the project'} in ${time}ms`);
        return ok ? 0 : 1;
      });
    case 'print':
      return withCompiler(context, options.config, (compiler) => print(context, compiler, args));
    case 'why':
      return withCompiler(context, options.config, (compiler) => explainRead(context, compiler, args[0]));
    case 'persist':
      return withCompiler(context, options.config, (compiler) => {
        const result = compiler.check();
        const ok = context.report(result.diagnostics);
        const config = compiler.config;
        const file = resolve(context.cwd, args[0] ?? config.persisted?.manifest ?? 'persisted-operations.json');
        if (ok) {
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, JSON.stringify(result.manifest, null, 2) + '\n');
        }
        if (context.json) {
          context.emit({
            ok,
            diagnostics: result.diagnostics.map((diagnostic) => context.diagnostic(diagnostic)),
            manifest: ok ? context.display(file) : undefined,
            operations: result.operations.map((operation) => ({ name: operation.name, kind: operation.kind, id: operation.id })),
          });
        } else if (ok) {
          console.log(`Wrote ${result.operations.length} operation(s) to ${context.display(file)}`);
        }
        return ok ? 0 : 1;
      });
  }
  throw new UsageError(`Unknown command "${command}".`);
}

function explain(context: Context, code: string | undefined): number {
  if (!code) {
    if (context.json) {
      context.emit({ ok: true, diagnostics: [], codes: Object.entries(registry).map(([key, info]) => ({ code: key, ...info })) });
    } else {
      for (const [key, info] of Object.entries(registry)) console.log(`${key}  ${info.title}`);
    }
    return 0;
  }
  const key = code.toUpperCase();
  const info = registry[key];
  if (!info) throw new UsageError(`Unknown code "${code}". Run "nogql explain" for the list.`);
  if (context.json) context.emit({ ok: true, diagnostics: [], codes: [{ code: key, ...info }] });
  else console.log(formatExplanation(key));
  return 0;
}

function print(context: Context, compiler: Compiler, args: readonly string[]): number {
  const files = args.filter((arg) => existsSync(resolve(context.cwd, arg)));
  const names = args.filter((arg) => !files.includes(arg));
  const paths = modules(context, compiler, files);
  // Only modules were asked for: their analysis and what they spread is enough.
  const result = compiler.check(names.length || !paths.length ? undefined : paths);
  const ok = context.report(result.diagnostics);
  const canonical = new Set(paths.map((path) => compiler.analyze(path)!.file));
  const selected = result.operations.filter(
    (operation) =>
      !args.length || canonical.has(operation.file) || names.some((name) => operation.name.includes(name)),
  );
  // What a module fetches without starting a query is its fragments.
  const fragments = [...canonical]
    .flatMap((file) => [...compiler.analyze(file)!.fragments.values()])
    .map((fragment) => ({
      name: fragment.name,
      on: fragment.on,
      file: context.display(fragment.file),
      arguments: fragment.arguments.map((arg) => ({ name: arg.name, type: arg.type, use: arg.use })),
      document: printFragment(fragment, { keyFields: (type) => compiler.keyFieldsOf(type) }),
    }));

  if (context.json) {
    context.emit({
      ok,
      diagnostics: result.diagnostics.map((diagnostic) => context.diagnostic(diagnostic)),
      operations: selected.map((operation) => context.operation(operation)),
      fragments,
    });
    return ok ? 0 : 1;
  }
  for (const operation of selected) {
    const lines = [`# ${operation.name} (${operation.kind}) in ${context.display(operation.file)}`, `# id: ${operation.id}`];
    for (const variable of operation.variables) lines.push(`# $${variable.name}: ${variable.type} = ${variable.expr}`);
    for (const fragment of operation.fragments) lines.push(`# includes ${fragment.name} from ${context.display(fragment.file)}`);
    console.log(`${lines.join('\n')}\n${operation.document}`);
    // With `fragmentArguments: 'native'` the persisted document differs from what the client sends.
    if (operation.persistedDocument !== operation.document) {
      console.log(`# persisted (fragment arguments)\n${operation.persistedDocument}`);
    }
  }
  for (const fragment of fragments) console.log(`# ${fragment.name} in ${fragment.file}\n${fragment.document}\n`);
  if (!selected.length && !fragments.length) context.log('No operations or fragments match.');
  return ok ? 0 : 1;
}

function explainRead(context: Context, compiler: Compiler, spec: string | undefined): number {
  const match = spec && /^(.*):(\d+):(\d+)$/.exec(spec);
  if (!match) throw new UsageError(`Expected <file>:<line>:<column>, like src/TodoItem.tsx:5:20.\n\n${help('why')}`);
  const [, file, line, column] = match;
  const [path] = modules(context, compiler, [file!]);
  const result = why(compiler, path!, Number(line), Number(column))!;
  const ok = !result.diagnostics.some((diagnostic) => diagnostic.severity === 'error');
  if (context.json) {
    context.emit({
      ok,
      diagnostics: result.diagnostics.map((diagnostic) => context.diagnostic(diagnostic)),
      read: result.read && {
        field: result.read.field,
        text: result.read.text,
        range: context.positions.range(result.file, result.read.start, result.read.end),
      },
      landings: result.landings.map((landing) => ({ ...landing, root: { ...landing.root, file: context.display(landing.root.file) } })),
      operations: result.operations.map((inclusion) => ({
        ...inclusion,
        operation: { ...inclusion.operation, file: context.display(inclusion.operation.file) },
      })),
      untraced: result.untraced,
    });
  } else {
    console.log(formatWhy(context, result));
    context.report(result.diagnostics);
  }
  return ok ? 0 : 1;
}

function formatWhy(context: Context, result: WhyResult): string {
  const where = `${context.display(result.file)}:${result.line}:${result.column}`;
  if (!result.read) return `${where}: no read of schema data here.`;
  const lines = [`${where}: ${result.read.text}`];
  if (result.untraced) {
    lines.push(
      `  "${result.read.field}" is not fetched: the compiler cannot follow "${result.untraced.text}" ` +
        `(${result.untraced.line}:${result.untraced.column}) back to a query or a parameter.`,
    );
    return lines.join('\n');
  }
  for (const landing of result.landings) {
    lines.push(
      `  selects ${landing.on}.${result.read.field} in ${landing.root.kind} ${landing.root.name} ` +
        `(${context.display(landing.root.file)}) at ${landing.path.join('.')}`,
    );
  }
  if (!result.operations.length) lines.push('  no operation includes it yet: nothing renders this with query data.');
  for (const inclusion of result.operations) {
    const via = inclusion.via.length ? ` via ${inclusion.via.join(' → ')}` : '';
    lines.push(`  in ${inclusion.operation.kind} ${inclusion.operation.name}${via}: data.${inclusion.path.join('.')}`);
  }
  return lines.join('\n');
}

export type { Context };
