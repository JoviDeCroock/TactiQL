/**
 * What a command prints through: paths as the project shows them, logs on stderr, one JSON document on stdout, and
 * diagnostics and operations as `--json` gives them.
 */
import { relative } from 'node:path';
import { readSourceText, Compiler, formatDiagnostic, recipeOf, topicOf, rootFieldsOf, skipCondition, useColor, inProjectOrder, operationsIncluding, operationsNamed, type Diagnostic, type LinkedOperation, type UnsentOperation, type ResolvedConfig } from '@tactiql/compiler';

/** Version of the `--json` envelope. Bumped on incompatible changes. */
export const JSON_VERSION = 1;

/** Diagnostics by file, then line, then column, as an editor lists them. */
function byPlace(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return [...diagnostics].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column));
}

export interface Position {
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
  /** The registry's recipe for this cause: `id` tells causes of one code apart. */
  recipe: { id: string; title: string; before: string; after: string } | undefined;
  /** The topic of the agents' guide about its cause: \`tactiql agents <topic>\`. */
  topic?: string;
  file: string;
  range: { start: Position; end: Position };
  related: { file: string; range: { start: Position; end: Position }; message: string }[];
  /** `suggested`: a guess (TACTIQL1019's nearest field) a person or an agent chooses; `check --fix` leaves it. */
  fix: { description: string; suggested?: true; edits: { file: string; range: { start: Position; end: Position }; text: string }[] } | undefined;
}

/** 1-based line and column of an offset in a module's text, as `at`, `why` and the diagnostics count them. */
export function positionIn(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset);
  return { line: before.split('\n').length, column: offset - (before.lastIndexOf('\n') + 1) + 1 };
}

/**
 * Turns offsets into 1-based lines and columns, reading each file once: its text without a byte order mark, which
 * the compiler's offsets are in (see `sourceText`).
 */
class Positions {
  private texts = new Map<string, string>();

  at(file: string, offset: number): Position {
    let text = this.texts.get(file);
    if (text === undefined) {
      try {
        text = readSourceText(file);
      } catch {
        text = '';
      }
      this.texts.set(file, text);
    }
    return { ...positionIn(text, offset), offset };
  }

  range(file: string, start: number, end: number): { start: Position; end: Position } {
    return { start: this.at(file, start), end: this.at(file, end) };
  }

  /** A file was written, or any may have been (none named): its text is read again. */
  forget(file?: string): void {
    if (file === undefined) this.texts.clear();
    else this.texts.delete(file);
  }
}

export class Context {
  readonly cwd: string;
  /** The command being run, for messages that say how to run it elsewhere. */
  command = '';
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

  /** One JSON document on stdout; nothing goes to stderr unless the command failed to run. */
  emit(payload: Record<string, unknown>): void {
    const durationMs = Math.round(performance.now() - this.started);
    console.log(JSON.stringify({ version: JSON_VERSION, ...payload, durationMs }, null, 2));
  }

  diagnostic(diagnostic: Diagnostic): JsonDiagnostic {
    const { positions } = this;
    return {
      code: diagnostic.code,
      severity: diagnostic.severity,
      title: diagnostic.title,
      message: diagnostic.message,
      help: diagnostic.help,
      // The site's own example where it has one, as its help shows it.
      recipe: recipeOf(diagnostic) && (({ id, title, before, after }) => ({ id, title, before: diagnostic.example?.before ?? before, after: diagnostic.example?.after ?? after }))(recipeOf(diagnostic)!),
      ...(topicOf(diagnostic) ? { topic: topicOf(diagnostic) } : {}),
      file: this.display(diagnostic.file),
      range: positions.range(diagnostic.file, diagnostic.start, diagnostic.end),
      related: (diagnostic.related ?? []).map((related) => ({
        file: this.display(related.file),
        range: positions.range(related.file, related.start, related.end),
        message: related.message,
      })),
      fix: diagnostic.fix && {
        description: diagnostic.fix.description,
        ...(diagnostic.fix.suggested ? { suggested: true as const } : {}),
        edits: diagnostic.fix.edits.map((edit) => ({
          file: this.display(edit.file),
          range: positions.range(edit.file, edit.start, edit.end),
          text: edit.text,
        })),
      },
    };
  }

  /** Diagnostics as `--json` gives them, in the order of their places: by file, line and column. */
  diagnostics(diagnostics: readonly Diagnostic[]): JsonDiagnostic[] {
    return byPlace(diagnostics).map((diagnostic) => this.diagnostic(diagnostic));
  }

  /** Human output of diagnostics on stderr, by file, line and column; returns whether there were no errors. */
  report(diagnostics: readonly Diagnostic[]): boolean {
    const errors = diagnostics.filter((diagnostic) => diagnostic.severity === 'error').length;
    if (this.json) return errors === 0;
    for (const diagnostic of byPlace(diagnostics)) {
      this.log(formatDiagnostic(diagnostic, { cwd: this.config.root, color: this.color }) + '\n');
    }
    const notes = diagnostics.filter((diagnostic) => diagnostic.severity === 'note').length;
    const warnings = diagnostics.length - errors - notes;
    if (errors || warnings || notes) this.log(`${errors} error(s), ${warnings} warning(s)${notes ? `, ${notes} note(s)` : ''}`);
    return errors === 0;
  }

  variables(variables: LinkedOperation['variables']) {
    return variables.map((variable) => ({
      name: variable.name,
      type: variable.type,
      expression: variable.expr,
      ...(variable.default !== undefined ? { default: variable.default } : {}),
      // A value the operation computes for itself where the query starts, read in a fragment.
      ...(variable.ambient ? { ambient: { readIn: this.display(variable.ambient.file), contexts: variable.ambient.contexts } } : {}),
    }));
  }

  /** A feed read again by each parent's path: never sent itself, so no id or document; the pages operation of each route is. */
  unsent(operation: UnsentOperation, compiler: Compiler) {
    const { feed } = operation;
    return {
      name: operation.name,
      kind: operation.kind,
      file: this.display(operation.file),
      sent: false,
      variables: this.variables(operation.variables),
      firstPageWith: feed.parent,
      refetch: { type: feed.type, via: feed.via, ...(feed.path ? { path: feed.path } : {}) },
      routes: routesOf(compiler, operation),
    };
  }

  operation(operation: LinkedOperation, compiler: Compiler) {
    return {
      name: operation.name,
      kind: operation.kind,
      id: operation.id,
      file: this.display(operation.file),
      // Only tests start it: not in the persisted manifest.
      ...(operation.test ? { test: true } : {}),
      // Test modules' reads of its data, checked against the document instead of added to it.
      ...(operation.leftOut?.length ? { leftOut: operation.leftOut.map((fragment) => ({ name: fragment.name, file: this.display(fragment.file) })) } : {}),
      document: operation.document,
      ...(operation.optimized || operation.names ? { sentDocument: operation.sent } : {}),
      ...(operation.persistedDocument !== operation.sent ? { persistedDocument: operation.persistedDocument } : {}),
      variables: this.variables(operation.variables),
      // The config's operation directives: each argument a variable whose value is the client's `directives`.
      ...(operation.directiveVariables?.length ? {
        directiveVariables: operation.directiveVariables.map((variable) => ({ ...variable, from: directiveSource(variable) })),
      } : {}),
      // Where the data of each root field is: aliased when it has arguments.
      rootFields: rootFieldsOf(operation.document).map((field) => ({ responseKey: field.key, field: field.field })),
      // The object types its response can contain: what mutations returning them refetch.
      typenames: operation.typenames,
      // A query whose every root field is conditional sends nothing when this holds.
      ...(operation.skip ? { notSentWhen: skipCondition(operation.skip, expressionsOf(operation)) } : {}),
      // A feed read from its end (`{ previous }`); a feed without it reads forward.
      ...(operation.direction ? { direction: operation.direction } : {}),
      // The pages operation of a list whose first page is selected in `parent` (a query or fragment).
      ...(operation.feed ? { firstPageWith: operation.feed.parent, refetch: { type: operation.feed.type, via: operation.feed.via, ...(operation.feed.path ? { path: operation.feed.path } : {}) } } : {}),
      fragments: operation.fragments.map((fragment) => ({
        name: fragment.name,
        file: this.display(fragment.file),
        ...ownerOf(compiler, fragment),
        ...(fragment.merged ? { merged: true, into: fragment.into ?? [] } : {}),
      })),
    };
  }
}

/**
 * The function a fragment holds the reads of, and for the fragment of a call that returns
 * another function's query data (a hook), that function: who contributes to an operation.
 */
export function ownerOf(
  compiler: Compiler,
  fragment: { name: string; file: string },
): { function?: string; readsFrom?: string; definition?: true; context?: true; live?: string; signal?: true; calledBy?: { function: string; as: string } } {
  const analysis = compiler.analyze(fragment.file);
  const ir = analysis?.fragments.get(fragment.name);
  if (!analysis || !ir) return {};
  const owner = analysis.ownerOf(ir);
  return {
    ...(owner.function ? { function: owner.function } : {}),
    ...(owner.readsFrom ? { readsFrom: owner.readsFrom } : {}),
    ...(owner.definition ? { definition: owner.definition } : {}),
    ...(owner.context ? { context: owner.context } : {}),
    ...(owner.live ? { live: owner.live } : {}),
    ...(owner.signal ? { signal: owner.signal } : {}),
    ...(owner.calledBy ? { calledBy: owner.calledBy } : {}),
  };
}

/** A failed command or a failed check while watching. Neither has operations to hand out. */
export function failedEnvelope(kind: string, said: string, file: string | null, started: number, nearest?: readonly string[]) {
  const diagnostic = {
    code: kind,
    severity: 'error',
    title: kind === 'config' ? 'Config problem' : kind === 'usage' ? 'Usage problem' : kind === 'checker' ? 'The TypeScript checker process ended' : 'tactiql failed',
    message: said,
    help: kind === 'internal' ? 'This is a bug in tactiql: report it with the command and the message.'
      : kind === 'checker' ? 'Run the command again; if the process ends at the same place, report it with the message.'
      : 'Run "tactiql <command> --help" for the options.',
    file,
    range: null,
    related: [],
  };
  const durationMs = Math.round(performance.now() - started);
  return { version: JSON_VERSION, ok: false, error: said, ...(nearest ? { nearest } : {}), diagnostics: [diagnostic], operations: [], durationMs };
}

/** The pages operations of a derived feed's routes (see `LinkedOperation.routes`), by name. */
export function routesOf(compiler: Compiler, feed: Pick<UnsentOperation, 'name' | 'file' | 'feed'>): string[] {
  const names = feedOperations(compiler, feed).flatMap((operation) =>
    (operation.routes ?? []).filter((route) => route.feed === feed.name).map((route) => route.pages.name));
  return [...new Set(names)].sort();
}

/**
 * Where a nested feed's first page can be sent: an operation of the parent's name, and the
 * operations that may include the fragments of the module the feed is read in (where the
 * parent is), in project order.
 */
export function feedOperations(compiler: Compiler, operation: { file: string; feed?: LinkedOperation['feed'] }): readonly LinkedOperation[] {
  const parent = operation.feed!.parent;
  const named = operationsNamed(compiler, [parent], true) ?? [];
  const fragments = [...(compiler.analyze(operation.file)?.fragments.values() ?? [])];
  return inProjectOrder(compiler, [...named, ...operationsIncluding(compiler, fragments)]);
}

/** Where a directive variable's value comes from, as `print` says it. */
export function directiveSource(variable: NonNullable<LinkedOperation['directiveVariables']>[number]): string {
  return `directives.${variable.directive}.${variable.argument}`;
}

/** The source expression of each variable of an operation, by name. */
export function expressionsOf(operation: LinkedOperation): Map<string, string> {
  return new Map(operation.variables.map((variable) => [variable.name, variable.expr]));
}
