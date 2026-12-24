/**
 * `tactiql why`: why the compiler selects a field, or why a read is not followed, from the reads in the project.
 */
import { Compiler, callsOnLine, untypedReadsOnLine, why, whyLine, boundLine, fieldReads, schemaCoordinate, UnknownCoordinate, type FieldRead, guardedFields, type WhyCall, type WhyUntyped, formatConditions, type FieldRow, questionScope, type WhyResult, type WhyGuarded } from '@tactiql/compiler';
import { fieldReadJson, fieldReadLine } from './at.ts';
import { UsageError } from './errors.ts';
import { Context } from './context.ts';
import { help } from './help.ts';
import { modules } from './project.ts';

export function explainRead(context: Context, compiler: Compiler, spec: string | undefined, brief: boolean): number {
  // `Todo.text`: a position always has a line (`:5`), and a module a file extension.
  if (spec && /^[_A-Za-z]\w*\.[_A-Za-z]\w*$/.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec)) return explainField(context, compiler, spec);
  const match = spec && /^(.*?):(\d+)(?::(\d+))?$/.exec(spec);
  if (!match) throw new UsageError(`Expected <file>:<line> or <file>:<line>:<column>, like src/TodoItem.tsx:5:20, or a field, like Todo.text.\n\n${help('why')}`);
  const [, file, line, column] = match;
  const [path] = modules(context, compiler, [file!]);
  // A line past the end is a usage problem, as a file that is not there.
  // As an editor counts them: a last newline starts no line of its own.
  const lines = (compiler.analyze(path!)?.sourceText.replace(/\n$/, '') ?? '').split('\n').length;
  if (Number(line) < 1 || Number(line) > lines) throw new UsageError(`${context.display(path!)} has ${lines} line${lines === 1 ? '' : 's'}: line ${line} is past its end.`);
  const results = column === undefined ? whyLine(compiler, path!, Number(line))! : [why(compiler, path!, Number(line), Number(column))!];
  const diagnostics = [...new Set(results.flatMap((result) => result.diagnostics))];
  const ok = !diagnostics.some((diagnostic) => diagnostic.severity === 'error');
  // A line without reads: what is on it instead, first the reads the compiler does not follow (through a value typed any).
  const calls = column === undefined && !results.length ? callsOnLine(compiler, path!, Number(line))! : [];
  const untyped = column === undefined && !results.length ? untypedReadsOnLine(compiler, path!, Number(line)) : [];
  // A guard at the position that an operation does not keep: what it does not decide.
  const guarded = guardedFields(compiler, path!, Number(line), column === undefined ? undefined : Number(column));
  const guardedJson = guarded.length ? { guarded: guarded.map((entry) => ({ ...entry, guard: displayGuard(context, entry.guard), fields: entry.fields.map((field) => ({ ...field, file: context.display(field.file) })) })) } : {};
  if (brief) {
    const rows = results.flatMap((result) => briefRows(result, (file) => context.display(file)));
    if (context.json) {
      context.emit({
        ok,
        diagnostics: context.diagnostics(diagnostics),
        file: context.display(path!),
        reads: rows,
        ...(untyped.length ? { untyped } : {}),
        ...(calls.length ? { calls } : {}),
        ...guardedJson,
        scope: questionScope(compiler),
      });
    } else {
      const where = `${context.display(path!)}:${line}`;
      if (!results.length && !guarded.length) console.log(untyped.length ? formatUntyped(where, untyped) : formatCalls(where, calls));
      if (guarded.length) console.log(formatGuarded(context, guarded));
      for (const row of rows) {
        const at = row.kind === 'argument'
          ? row.variable ? `${row.operation} $${row.variable.name} = ${row.variable.expr}${row.ambient ? ' (ambient)' : ''}` : `${row.operation} ${row.literal}`
          : row.operation ? `${row.operation} data.${row.path}` : row.path ? `(no operation) ${row.path}` : '';
        const lost = row.lost ? `lost at ${row.lost.file ? `${row.lost.file}:` : ''}${row.lost.line}:${row.lost.column} ${row.lost.text}` : '';
        console.log([`${row.line}:${row.column}`, row.text, row.kind, at, row.when ? `when ${row.when}` : '', lost].filter(Boolean).join('  '));
      }
      context.report(diagnostics);
    }
    return ok ? 0 : 1;
  }
  if (context.json) {
    if (column === undefined) {
      context.emit({
        ok,
        diagnostics: context.diagnostics(diagnostics),
        file: context.display(path!),
        line: Number(line),
        reads: results.map((result) => ({ line: result.line, column: result.column, ...whyJson(context, result) })),
        ...(untyped.length ? { untyped } : {}),
        ...(calls.length ? { calls } : {}),
        ...guardedJson,
        scope: questionScope(compiler),
      });
    } else {
      context.emit({ ok, diagnostics: context.diagnostics(diagnostics), ...whyJson(context, results[0]!), ...guardedJson, scope: questionScope(compiler) });
    }
  } else {
    const where = `${context.display(path!)}:${line}`;
    const guards = guarded.length ? formatGuarded(context, guarded) : '';
    if (!results.length) console.log(guards || (untyped.length ? formatUntyped(where, untyped) : formatCalls(where, calls)));
    else if (column !== undefined && results[0]!.kind === 'none' && guards) console.log(guards);
    else console.log([...results.map((result) => formatWhy(context, result)), ...(guards ? [guards] : [])].join('\n\n'));
    context.report(diagnostics);
  }
  return ok ? 0 : 1;
}

/**
 * `why Type.field`: every read of the field in the project and the operations that fetch it because of each, from the
 * compiler's `fieldReads`. Exit 0, also when nothing reads it; 2 when the schema has no such type or field.
 */
function explainField(context: Context, compiler: Compiler, coordinate: string): number {
  let reads: FieldRead[];
  try {
    reads = fieldReads(compiler, coordinate);
  } catch (error) {
    if (error instanceof UnknownCoordinate) throw new UsageError(error.message, 'usage', undefined, error.nearest);
    throw error;
  }
  if (context.json) {
    context.emit({
      ok: true,
      diagnostics: [],
      coordinate,
      reads: reads.map((read) => fieldReadJson(context, read)),
    });
    return 0;
  }
  const asked = schemaCoordinate(compiler, coordinate);
  const deprecated = compiler.schema.field(asked.type, asked.field)?.deprecationReason;
  if (deprecated != null) console.log(`${asked.type}.${asked.field} is deprecated: ${deprecated}`);
  if (!reads.length) console.log(`Nothing in the project reads ${coordinate}.`);
  for (const read of reads) console.log(fieldReadLine(context, read, [coordinate]));
  return 0;
}

/** The reads on a line the compiler does not follow, and the diagnostic on the type of what they read from. */
function formatUntyped(where: string, untyped: readonly WhyUntyped[]): string {
  return untyped.map((read) =>
    `${where}:${read.column}: ${read.text}: not followed: "${read.name}" is typed any where it is declared (${read.code} at ${read.at.line}:${read.at.column}), ` +
      'so the fields read from it are not fetched. Type it as that diagnostic says: tactiql check shows it.').join('\n');
}

/**
 * What a guard does not decide (`guardedAt`): `"open" (src/List.tsx:26) is not kept by the
 * query (declared at line 24, after startQuery()): query List fetches, whatever it says: ...`.
 */
function formatGuarded(context: Context, guarded: readonly WhyGuarded[]): string {
  const lines: string[] = [];
  const byGuard = new Map<string, WhyGuarded[]>();
  for (const entry of guarded) {
    const key = `${entry.guard.file}:${entry.guard.start}`;
    byGuard.set(key, [...(byGuard.get(key) ?? []), entry]);
  }
  for (const entries of byGuard.values()) {
    const { guard } = entries[0]!;
    const given = guard.passed ? `, given ${guard.passed.text} at ${context.display(guard.passed.file)}:${guard.passed.line}` : '';
    lines.push(`${context.display(guard.file)}:${guard.line}:${guard.column}: "${guard.text}" is a guard the query cannot compute where it starts (${guard.why}${given}).${lateHint(guard.why)}`);
    for (const entry of entries) {
      const every = entry.guard.list ? ` for every item of ${entry.guard.list}` : '';
      const shown = entry.fields.slice(0, 6).map((field) => field.path);
      const more = entry.fields.length > shown.length ? `, and ${entry.fields.length - shown.length} more` : '';
      lines.push(`  query ${entry.operation} fetches${every}, whatever it says: ${shown.join(', ')}${more}`);
    }
  }
  return lines.join('\n');
}

/**
 * State declared after the call that starts the query looks like state declared before it,
 * and does something else: said where `why` names such a guard.
 */
function lateHint(why: string): string {
  const late = /^declared at line \d+, after (.+)$/.exec(why);
  return late ? ` Declared before ${late[1]}, it would be @include: fetched only while it holds, and the query asked again when it changes.` : '';
}

/** What `why` says about a line without reads: its calls, or that there is nothing. */
function formatCalls(where: string, calls: readonly WhyCall[]): string {
  if (!calls.length) return `${where}: no read of schema data on this line.`;
  return [`${where}: no read of schema data on this line. Its calls:`, ...calls.map((call) => `  ${call.line}:${call.column} ${call.text}: ${call.note}.`)].join('\n');
}

interface BriefRow {
  line: number;
  column: number;
  text: string;
  kind: WhyResult['kind'];
  /** The operation that includes the read; null when none does (yet) or it is untraced. */
  operation: string | null;
  /** The response path in the operation's data, or in its fragment when no operation includes it. */
  path: string | null;
  /** For an untraced read: the expression the compiler could not follow. */
  lost?: { file?: string; text: string; line: number; column: number };
  /** For an argument expression: the variable it is sent as, with the expression computing it where the query starts. */
  variable?: { name: string; type: string; expr: string };
  /** For an argument expression folded into the document: the literal. */
  literal?: string;
  /** For an ambient value: computed by every operation including the fragment, where it starts. */
  ambient?: true;
  /** When the operation fetches the read (see `formatConditions`); absent when always. */
  when?: string;
}

/** `why --brief` rows of argument expressions: `operation` is the one whose variable (`path`: `$n`) it becomes. */
function argumentRows(result: WhyResult): BriefRow[] {
  return result.arguments.map((argument) => ({
    line: argument.line,
    column: argument.column,
    text: argument.text,
    kind: 'argument' as const,
    operation: argument.root.name,
    path: argument.variable ? `$${argument.variable.name}` : argument.ambient ? `$${argument.ambient.name}` : null,
    ...(argument.ambient
      ? { variable: argument.ambient, ambient: true as const }
      : argument.variable ? { variable: argument.variable } : { literal: argument.literal! }),
  }));
}

/** `why --brief`: a read as one row per operation that includes it. */
function briefRows(result: WhyResult, display: (file: string) => string): BriefRow[] {
  if (result.kind === 'argument') return argumentRows(result);
  return [...readRows(result, display), ...argumentRows(result)];
}

function readRows(result: WhyResult, display: (file: string) => string): BriefRow[] {
  // The position asked about: on a line, each read's name.
  const base = { line: result.line, column: result.column, text: result.read?.text ?? '', kind: result.kind };
  if (result.kind === 'untraced') {
    const lost = result.untraced?.lost ?? result.untraced;
    const file = lost && 'file' in lost && lost.file !== result.file ? { file: display(lost.file) } : {};
    return [{ ...base, operation: null, path: null, ...(lost ? { lost: { ...file, text: lost.text, line: lost.line, column: lost.column } } : {}) }];
  }
  if (result.kind === 'none') return [{ ...base, operation: null, path: null }];
  const rows = new Map<string, BriefRow>();
  for (const inclusion of result.operations) {
    const path = inclusion.path.join('.');
    const when = formatConditions(inclusion.conditions);
    rows.set(`${inclusion.operation.name} ${path}`, { ...base, operation: inclusion.operation.name, path, ...(when ? { when } : {}) });
  }
  if (!rows.size) {
    for (const landing of [...result.landings, ...result.selectedAt]) {
      const path = `${landing.root.name}.${landing.path.join('.')}`;
      rows.set(path, { ...base, operation: null, path });
    }
  }
  return rows.size ? [...rows.values()] : [{ ...base, operation: null, path: null }];
}

function whyJson(context: Context, result: WhyResult) {
  const landing = <T extends { root: { file: string } }>(value: T) => ({ ...value, root: { ...value.root, file: context.display(value.root.file) } });
  return {
    kind: result.kind,
    read: result.read && {
      field: result.read.field,
      text: result.read.text,
      range: context.positions.range(result.file, result.read.start, result.read.end),
    },
    landings: result.landings.map(landing),
    operations: result.operations.map((inclusion) => ({
      ...inclusion,
      operation: { ...inclusion.operation, file: context.display(inclusion.operation.file) },
      ...(inclusion.bound ? { limits: boundLine(inclusion.bound) } : {}),
      ...(inclusion.dropped ? { dropped: inclusion.dropped.map((guard) => displayGuard(context, guard)) } : {}),
      conditions: inclusion.conditions.map((conditions) =>
        conditions.map((condition) => ({
          ...condition,
          sources: condition.sources.map(({ file, text, start, end }) => ({ file: context.display(file), text, range: context.positions.range(file, start, end) })),
        })),
      ),
    })),
    untraced: result.untraced && {
      ...result.untraced,
      ...(result.untraced.lost ? { lost: { ...result.untraced.lost, file: context.display(result.untraced.lost.file) } } : {}),
    },
    selectedAt: result.selectedAt.map((site) => ({ ...landing(site), file: context.display(site.file) })),
    nearest: result.nearest,
    ...(result.arguments.length ? { arguments: result.arguments } : {}),
  };
}

/**
 * A guard an operation drops, as `print` and `why` say it: `for every item of todos whatever
 * "todo.done" says (query data, src/List.tsx:14), around <Details todo={todo} />`.
 */
export function ignoredGuardLine(
  context: Context,
  guard: { text: string; file: string; line: number; why: string; list?: string | undefined; site?: { text: string } | undefined; around?: { text: string; spread?: string } | undefined; passed?: { text: string; file: string; line: number } | undefined },
): string {
  const every = guard.list ? `for every item of ${guard.list} ` : '';
  const site = guard.site?.text ?? (guard.around?.spread !== undefined ? guard.around.text : undefined);
  const where = `${context.display(guard.file)}:${guard.line}`;
  const why = guard.passed ? `${where}, given ${guard.passed.text} at ${context.display(guard.passed.file)}:${guard.passed.line}: ${guard.why}` : `${guard.why}, ${where}`;
  return `fetched ${every}whatever "${guard.text}" says (${why})${site ? `, around ${site}` : ''}`;
}

/** A guard's files (its own, the site's, where its value is passed) as the CLI shows them. */
function displayGuard<T extends { file: string; site?: { file: string } | undefined; around?: { file: string } | undefined; passed?: { file: string } | undefined }>(context: Context, guard: T): T {
  return {
    ...guard,
    file: context.display(guard.file),
    ...(guard.site ? { site: { ...guard.site, file: context.display(guard.site.file) } } : {}),
    ...(guard.around ? { around: { ...guard.around, file: context.display(guard.around.file) } } : {}),
    ...(guard.passed ? { passed: { ...guard.passed, file: context.display(guard.passed.file) } } : {}),
  };
}

/** A row of `print --json --fields`, its files as the CLI shows them. */
export function fieldJson(context: Context, row: FieldRow) {
  const display = <T extends { file: string }>(value: T): T => ({ ...value, file: context.display(value.file) });
  return {
    ...row,
    because: row.because.map((entry) =>
      'file' in entry ? { ...display(entry), ...(entry.ignoredGuard ? { ignoredGuard: displayGuard(context, entry.ignoredGuard) } : {}) } : entry),
  };
}

/** What each argument expression becomes: `limit: p.n` is `$n` of the query, computed as `p.n` where it starts. */
function formatArguments(result: WhyResult): string[] {
  return result.arguments.map((argument) => {
    const at = `  ${argument.line}:${argument.column} ${argument.text} (argument ${argument.argument})`;
    const root = `${argument.root.kind} ${argument.root.name}`;
    if (argument.literal !== undefined) return `${at}: a constant, written into the document of ${root} as ${argument.literal}`;
    if (argument.ambient) {
      const { name, type, expr } = argument.ambient;
      return `${at}: ambient, $${name}: ${type} of ${root}; every query including it computes it where it starts, as: ${expr}`;
    }
    const variable = argument.variable!;
    return `${at}: variable $${variable.name}: ${variable.type} of ${root}, computed where it starts as: ${variable.expr}`;
  });
}

function formatWhy(context: Context, result: WhyResult): string {
  const where = `${context.display(result.file)}:${result.line}:${result.column}`;
  const text = formatWhyRead(context, result, where);
  return result.arguments.length ? [text, ...formatArguments(result)].join('\n') : text;
}

function formatWhyRead(context: Context, result: WhyResult, where: string): string {
  const lines: string[] = [];
  const operations = () => {
    for (const inclusion of result.operations) {
      // A fragment spread through a component loaded lazily says so at that hop: `Details_todo (through lazy(() => import('./Details')))`.
      const hop = (name: string) => {
        const lazy = inclusion.through?.find((each) => each.fragment === name);
        return lazy ? `${name} (through ${lazy.call})` : name;
      };
      const via = inclusion.via.length ? ` via ${inclusion.via.map(hop).join(' → ')}` : '';
      lines.push(`  in ${inclusion.operation.kind} ${inclusion.operation.name}${via}: data.${inclusion.path.join('.')}`);
      // Under lists: how many objects it is fetched for, as an editor's hover says it.
      if (inclusion.bound) lines.push(`    ${boundLine(inclusion.bound)}`);
      if (inclusion.test) {
        lines.push(`    a test's read: it adds nothing to the app's ${inclusion.operation.kind} (the config's "tests"), which ${inclusion.test.fetched ? 'fetches it' : 'does not fetch it: TACTIQL1320'}`);
      }
      if (inclusion.sent) lines.push(`    sent with ${inclusion.sent.join(', ')}`);
      if (inclusion.part) {
        lines.push(inclusion.part.first
          ? `    inside <Later> (part ${inclusion.part.label}), but it comes with the first part: it is also read outside <Later>`
          : `    arrives with part ${inclusion.part.label} (<Later>), after the first part`);
      }
      if (inclusion.key) {
        lines.push(`    under ${inclusion.key.key}, the key of its own of the site at ${inclusion.key.site} (${inclusion.key.why}); the compiler passes it in $tactiql`);
      }
      for (const guard of inclusion.dropped ?? []) lines.push(`    ${ignoredGuardLine(context, guard)}${lateHint(guard.why)}`);
      if (!inclusion.conditions.length) continue;
      lines.push(`    fetched only when ${formatConditions(inclusion.conditions)}`);
      for (const condition of new Map(inclusion.conditions.flat().map((condition) => [condition.variable, condition])).values()) {
        const sources = condition.sources.map((source) => `"${source.text}" (${context.display(source.file)}:${source.line}:${source.column})`);
        lines.push(`      $${condition.variable} = ${condition.expr}${sources.length ? `, from ${sources.join(', ')}` : ''}`);
      }
    }
  };
  switch (result.kind) {
    case 'argument':
      return `${where}: an argument expression, not a read of schema data:`;
    case 'none': {
      const nearest = result.nearest
        ? ` The nearest read on line ${result.nearest.line} is "${result.nearest.text}" at column ${result.nearest.column}.`
        : ` Line ${result.line} has no reads of schema data.`;
      return `${where}: no read of schema data at this position.${nearest}`;
    }
    case 'untraced':
      lines.push(
        `${where}: ${result.read!.text}`,
        `  "${result.read!.field}" is not fetched: the compiler cannot follow "${result.untraced!.text}" ` +
          `(${result.untraced!.line}:${result.untraced!.column}) back to a query or a parameter.`,
      );
      const lost = result.untraced!.lost;
      if (lost) {
        const file = lost.file === result.file ? '' : `${context.display(lost.file)}:`;
        lines.push(`  It is lost at "${lost.text}" (${file}${lost.line}:${lost.column}); the error there says why.`);
      }
      return lines.join('\n');
    case 'structural':
      lines.push(
        `${where}: ${result.read!.text}`,
        `  not schema-typed here: "${result.read!.field}" is read on a plain object type. It is selected where schema data is passed in:`,
      );
      for (const site of result.selectedAt) {
        lines.push(
          `  ${context.display(site.file)}:${site.line}:${site.column} ${site.text}: selects ${site.on}.${site.field} ` +
            `in ${site.root.kind} ${site.root.name} at ${site.path.join('.')}`,
        );
      }
      operations();
      return lines.join('\n');
    case 'read':
      lines.push(`${where}: ${result.read!.text}`);
      for (const landing of result.landings) {
        const passed = landing.structural ? ' (named by the type it is passed to)' : '';
        const state = landing.state
          ? `, read through state "${landing.state.name}" (${landing.state.line}:${landing.state.column}): fetched whatever the read's conditions, since it may hold an object of an earlier render`
          : '';
        lines.push(
          `  selects ${landing.on}.${landing.field}${passed} in ${landing.root.kind} ${landing.root.name} ` +
            `(${context.display(landing.root.file)}) at ${landing.path.join('.')}${state}`,
        );
      }
      if (!result.operations.length) lines.push('  no operation includes it yet: nothing renders this with query data.');
      operations();
      return lines.join('\n');
  }
}
