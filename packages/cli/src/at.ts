/**
 * `tactiql at <position>`: what the editor shows at a place in a module, for an agent that only runs commands. At a
 * read, the hover (`hoverAt`: the field, where it lands, the operations that fetch it, with their conditions and
 * limits), where the schema defines the field (`schemaAt`) and how many reads of the field the project has (`readsAt`,
 * listed with `--reads` and in `--json`). On a line, that for every read on it. A module alone: its lenses (`lensesIn`),
 * each request it starts and fragment it makes; `--resolve` adds what needs a whole check.
 *
 * Lines and columns are counted in the compiler's own text of the module, as `why` counts them, never in the file read
 * again: a byte order mark or CR LF line ends do not move them.
 */
import {
  boundLine,
  hoverAt,
  lensesIn,
  readAt,
  readsAt,
  readsIn,
  resolveLens,
  schemaAt,
  type Compiler,
  type FieldRead,
  type Lens,
  type ReadHover,
  type SchemaDefinition,
} from '@tactiql/compiler';
import { resolve } from 'node:path';
import { UsageError } from './errors.ts';
import type { Context } from './index.ts';

export interface AtOptions {
  /** List every read of the field, not only their count. */
  reads?: boolean | undefined;
  /** A module's lenses: also each fragment's operations and what each mutation's queries do after it (a whole check). */
  resolve?: boolean | undefined;
}

/** A position as tools print it, before its file is looked up: `line` absent for a module alone. */
export interface AtSpec {
  file: string;
  line?: number;
  column?: number;
}

/**
 * The position formats tools print: `file:line:column` (TACTIQL's, ESLint's, grep -n's `file:line:`), `file:line`,
 * `file(line,column)` (tsc's), `file:line:column-line:column` (a range: its start), and a file alone.
 */
export function parseAt(spec: string): AtSpec {
  const text = spec.replace(/:$/, '');
  const tsc = /^(.+)\((\d+),(\d+)\)$/.exec(text);
  if (tsc) return { file: tsc[1]!, line: Number(tsc[2]), column: Number(tsc[3]) };
  const colon = /^(.+?):(\d+)(?::(\d+)(?:-\d+(?::\d+)?)?)?$/.exec(text);
  if (colon) return { file: colon[1]!, line: Number(colon[2]), ...(colon[3] ? { column: Number(colon[3]) } : {}) };
  return { file: text };
}

/** What `at` says of one read (or of one field of the generated module). */
interface AtRead {
  line: number;
  column: number;
  text: string;
  hover?: ReadHover;
  fields: string[];
  schema: SchemaDefinition[];
  fieldReads: FieldRead[];
}

/** 1-based line and column of an offset in a module's text, as `why` and the diagnostics count them. */
function positionIn(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset);
  return { line: before.split('\n').length, column: offset - (before.lastIndexOf('\n') + 1) + 1 };
}

/** The range of a 1-based line, its line end left out. */
function lineRange(text: string, line: number): { start: number; end: number } {
  let start = 0;
  for (let current = 1; current < line; current++) {
    const next = text.indexOf('\n', start);
    if (next === -1) break;
    start = next + 1;
  }
  const end = text.indexOf('\n', start);
  return { start, end: (end === -1 ? text.length : end) - (text[end - 1] === '\r' ? 1 : 0) };
}

const oneLine = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 60 ? `${flat.slice(0, 57)}...` : flat;
};

/**
 * `tactiql at`. Exit 0 when something is there to say; 1 when nothing is read at the position, on the line or in the
 * module (the nearest reads are named), or the read there is one the compiler does not follow (an error, as `why`
 * says); 2 for a usage problem (thrown).
 */
export function atCommand(
  context: Context,
  compiler: Compiler,
  spec: string | undefined,
  options: AtOptions,
  modulesOf: (files: readonly string[]) => string[],
): number {
  if (!spec) throw new UsageError('Expected a position, like src/TodoItem.tsx:27:56, src/TodoItem.tsx(27,56) or src/TodoItem.tsx:27, or a module, like src/TodoList.tsx.');
  const at = parseAt(spec);
  // The generated module is no module the compiler analyzes: its members are read as text.
  const output = compiler.config.output;
  const generated = resolve(context.cwd, at.file) === output || resolve(compiler.config.root, at.file) === output;
  const [path] = generated ? [output] : modulesOf([at.file]);
  const text = generated ? compiler.sourceTextOf(output) ?? '' : compiler.analyze(path!)!.sourceText;
  if (at.line === undefined && generated) throw new UsageError(`${context.display(output)} is the generated schema module: give a line of a field in it, like ${context.display(output)}:<line>.`);
  if (at.line === undefined) return lenses(context, compiler, path!, text, options);
  // As an editor counts them: a last newline starts no line of its own.
  const lines = text.replace(/\r?\n$/, '').split('\n').length;
  if (at.line < 1 || at.line > lines) throw new UsageError(`${context.display(path!)} has ${lines} line${lines === 1 ? '' : 's'}: ${at.line < 1 ? 'the first is line 1' : `line ${at.line} is past its end`}.`);
  const range = lineRange(text, at.line);
  let offsets: number[];
  if (at.column !== undefined) {
    // A column past the end of the line stays on that line.
    offsets = [range.start + Math.min(Math.max(0, at.column - 1), range.end - range.start)];
  } else if (generated) {
    // A member of the generated module: its name, after the indentation.
    offsets = [range.start + (/^\s*(?:readonly\s+)?/.exec(text.slice(range.start, range.end))?.[0].length ?? 0)];
  } else {
    offsets = [...new Set(readsIn(compiler, path!, range.start, range.end).filter((read) => read.at >= range.start && read.at <= range.end).map((read) => read.at))];
  }
  const found: AtRead[] = [];
  for (const offset of offsets) {
    const entry = readAtOffset(compiler, path!, text, offset);
    if (entry && !found.some((each) => each.line === entry.line && each.column === entry.column)) found.push(entry);
  }
  const where = `${context.display(path!)}:${at.line}${at.column !== undefined ? `:${at.column}` : ''}`;
  if (!found.length) {
    const nearest = nearestReads(compiler, path!, text, at.line);
    if (context.json) {
      context.emit({ ok: false, diagnostics: [], file: context.display(path!), line: at.line, ...(at.column !== undefined ? { column: at.column } : {}), reads: [], nearest });
    } else {
      const named = nearest.map((read) => `${read.line}:${read.column} ${read.text}`).join(', ');
      const onLine = nearest.length && nearest.every((read) => read.line === at.line);
      console.log(`No read at ${where}.${nearest.length ? ` ${onLine ? 'On this line' : 'Nearest'}: ${named}.` : ' The module reads no schema data.'}`);
    }
    return 1;
  }
  const untraced = found.some((read) => read.hover?.error);
  if (context.json) {
    context.emit({
      ok: !untraced,
      diagnostics: [],
      file: context.display(path!),
      line: at.line,
      ...(at.column !== undefined ? { column: at.column } : {}),
      reads: found.map((read) => ({
        line: read.line,
        column: read.column,
        text: read.text,
        fields: read.fields,
        ...(read.hover?.landsIn ? { landsIn: read.hover.landsIn } : {}),
        ...(read.hover?.deprecated !== undefined ? { deprecated: read.hover.deprecated } : {}),
        ...(read.hover ? { operations: read.hover.operations } : {}),
        ...(read.hover?.error ? { error: read.hover.error } : {}),
        schema: read.schema.map((definition) => ({ ...definition, file: context.display(definition.file) })),
        fieldReads: read.fieldReads.map((each) => fieldReadJson(context, each)),
      })),
    });
  } else {
    console.log(found.map((read) => readText(context, path!, read, options)).join('\n\n'));
  }
  return untraced ? 1 : 0;
}

function readAtOffset(compiler: Compiler, file: string, text: string, offset: number): AtRead | undefined {
  const hover = hoverAt(compiler, file, offset);
  const named = readsAt(compiler, file, offset);
  if (!hover && !named) return undefined;
  const start = hover?.start ?? named!.start;
  const end = hover?.end ?? named!.end;
  // Where the read's name starts (`text` in `todo.text`), as `why` and the nearest reads give it.
  const name = hover ? readAt(compiler, file, offset)?.at ?? start : start;
  return {
    ...positionIn(text, name),
    text: oneLine(text.slice(start, end)),
    ...(hover ? { hover } : {}),
    fields: hover?.fields ?? named!.fields,
    schema: schemaAt(compiler, file, offset) ?? [],
    fieldReads: named?.reads ?? [],
  };
}

/** The reads on a line, or else the nearest read above it and below it. */
function nearestReads(compiler: Compiler, file: string, text: string, line: number): { line: number; column: number; text: string }[] {
  const all = readsIn(compiler, file, 0, text.length).map((read) => ({ ...positionIn(text, read.at), text: oneLine(read.text) }));
  const on = all.filter((read) => read.line === line);
  if (on.length) return on;
  const above = all.filter((read) => read.line < line).at(-1);
  const below = all.find((read) => read.line > line);
  return [above, below].filter((read) => read !== undefined);
}

function readText(context: Context, file: string, read: AtRead, options: AtOptions): string {
  const where = `${context.display(file)}:${read.line}:${read.column}`;
  const { hover } = read;
  const lines = [`${where}  ${read.text}  ${read.fields.join(' | ') || 'schema data'}${hover?.landsIn ? ` · in ${hover.landsIn.kind} ${hover.landsIn.name}` : ''}`];
  if (hover?.deprecated !== undefined) lines.push(`  deprecated: ${hover.deprecated}`);
  if (hover?.error) lines.push(`  Not fetched: ${hover.error.code ? `${hover.error.code} ` : ''}${hover.error.message}`);
  else if (hover && !hover.operations.length) lines.push('  No operation fetches it yet: nothing renders this with query data.');
  for (const operation of hover?.operations ?? []) {
    lines.push(`  ${operation.name}${operation.kind === 'query' ? '' : ` (${operation.kind})`}${operation.when ? ` · when ${operation.when}` : ''}${operation.limits ? ` · ${operation.limits}` : ''}`);
  }
  for (const definition of read.schema) {
    const place = definition.introspection ? `${context.display(definition.file)} (an introspection result: tactiql print shows the SDL)` : `${context.display(definition.file)}:${definition.line}:${definition.column}`;
    const description = definition.description?.split('\n')[0];
    lines.push(`  schema: ${read.schema.length > 1 ? `${definition.coordinate} ` : ''}${place}${description ? `  ${description}` : ''}`);
  }
  const count = read.fieldReads.length;
  const fields = read.fields.join(', ');
  if (options.reads) {
    lines.push(`  ${count} read${count === 1 ? '' : 's'} of ${fields} in the project:`);
    for (const each of read.fieldReads) lines.push(`    ${fieldReadLine(context, each, read.fields)}`);
  } else if (read.fields.length) {
    lines.push(`  ${count} read${count === 1 ? '' : 's'} of ${fields} in the project (--reads lists them${hover ? `; tactiql why ${where} traces this one` : ''})`);
  }
  return lines.join('\n');
}

/** A read of a field as `tactiql why Type.field` prints it: its place and text, then the operations that fetch it. */
export function fieldReadLine(context: Context, read: FieldRead, asked: readonly string[]): string {
  const on = asked.includes(`${read.on}.${read.field}`) ? '' : ` (on ${read.on})`;
  const fetched = read.operations.length
    ? read.operations.map((operation) => `${operation.name} data.${operation.path.join('.')}${operation.when ? ` when ${operation.when}` : ''}`).join(', ')
    : read.kind === 'untraced' ? 'not fetched: the compiler lost the data before this read (TACTIQL1001, tactiql check shows it)' : 'no operation';
  return `${context.display(read.file)}:${read.line}:${read.column}  ${read.text}${on}  -> ${fetched}`;
}

/** A read of a field as `tactiql why Type.field --json` gives it. */
export function fieldReadJson(context: Context, read: FieldRead) {
  return {
    ...read,
    file: context.display(read.file),
    ...(read.landsIn ? { landsIn: { ...read.landsIn, file: context.display(read.landsIn.file) } } : {}),
    operations: read.operations.map((operation) => ({ ...operation, file: context.display(operation.file), ...(operation.bound ? { limits: boundLine(operation.bound) } : {}) })),
  };
}

/** A module alone: each request it starts and each fragment it makes, with the lens's title. */
function lenses(context: Context, compiler: Compiler, file: string, text: string, options: AtOptions): number {
  const first = lensesIn(compiler, file) ?? [];
  const all: Lens[] = options.resolve ? first.map((lens) => resolveLens(compiler, file, lens.name) ?? lens) : first;
  const place = (lens: Lens) => positionIn(text, lens.start);
  if (context.json) {
    context.emit({
      ok: all.length > 0,
      diagnostics: [],
      file: context.display(file),
      lenses: all.map((lens) => ({
        name: lens.name,
        kind: lens.kind,
        ...(lens.operationKind ? { operationKind: lens.operationKind } : {}),
        ...(lens.on ? { on: lens.on } : {}),
        ...place(lens),
        title: lens.title,
        fields: lens.fields,
        lists: lens.lists.map(({ path, fields, line }) => ({ path, fields, limits: line })),
        ...(lens.id ? { id: lens.id } : {}),
        ...(lens.operations ? { operations: lens.operations.map((operation) => ({ ...operation, file: context.display(operation.file) })) } : {}),
        ...(lens.after ? { after: lens.after } : {}),
        resolved: options.resolve ?? false,
      })),
    });
  } else if (!all.length) {
    console.log(`${context.display(file)} starts no request and makes no fragment. A line of it: tactiql at ${context.display(file)}:<line>.`);
  } else {
    const lines: string[] = [];
    for (const lens of all) {
      const { line, column } = place(lens);
      lines.push(`${context.display(file)}:${line}:${column}  ${lens.title}`);
      for (const after of lens.after?.lines ?? []) lines.push(`  ${after}`);
    }
    const unresolved = !options.resolve && all.some((lens) => lens.kind === 'fragment' || lens.operationKind === 'mutation');
    if (unresolved) lines.push('', "--resolve adds the operations each fragment is part of and what each mutation's queries do after it (a whole check).");
    console.log(lines.join('\n'));
  }
  return all.length ? 0 : 1;
}
