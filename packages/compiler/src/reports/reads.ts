/**
 * The reads of schema data an editor asks about, as plain data: what the read at a position, or every read in a range,
 * selects, where it lands and which operations fetch it because of it (`readAt`, `readsIn`); every read of a field in
 * the project, the list to look at before changing or deprecating it (`fieldReads`), and the same list from a position on
 * a read or on a field of the generated module (`readsAt`, an editor's "find reads"). Built on what
 * `tactiql why` and `print --fields` compute (why.ts), so they agree. Offsets are into the text the compiler has for
 * the module (`ModuleAnalysis.sourceText`, overlays included).
 *
 * Two stages. Without `operations`, from the module's analysis alone: what is read, where it lands, the module's own
 * diagnostics. With it, also every operation that fetches the field because of the read, which links the module's
 * operations and, for a read in a fragment, walks up the modules that can include it (a scoped check, see scope.ts). An
 * editor shows the first and completes it with the second. A read of a value typed like `{ name: string }` is selected
 * where callers hand schema data in: it is found only with `operations`.
 */
import { relative, sep } from 'node:path';
import { getNullableType, isInterfaceType, isListType, isObjectType, isUnionType } from 'graphql';
import type { ReadProvenance, StructuralSelection } from '../analysis/analysis-results.ts';
import type { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import type { Compiler } from '../compiler/compiler.ts';
import type { Diagnostic } from '../diagnostics/diagnostics.ts';
import type { RootIR, SelectionSet } from '../ir.ts';
import { within } from '../checker/text-reads.ts';
import { boundLine, type ListBound } from './list-bounds.ts';
import { didYouMean, nearestNames, nearestTypeNames } from '../shared/nearest-names.ts';
import { compareNames } from '../shared/compare-names.ts';
import { formatConditions } from './why-conditions.ts';
import { plainSchemaReadAt, whyOfModule, type WhyInclusion, type WhyOfModule, type WhyResult } from './why.ts';

/** A field as a read selects it: the type it is selected on, its name, the names of the arguments it is read with. */
export interface FieldCoordinate {
  type: string;
  field: string;
  arguments: string[];
  /** The schema's reason, when the field is deprecated. */
  deprecated?: string;
}

/** Where a read lands: the operation or fragment it adds the field to, and the response keys from it. */
export interface ReadRoot {
  kind: 'operation' | 'fragment';
  name: string;
  file: string;
  path: string[];
}

/** An operation that fetches a field because of a read, as `print --fields` names it. */
export interface ReadOperation {
  name: string;
  kind: string;
  file: string;
  /** The call it starts at (`startQuery()`, `executor.field(...)`); absent for a feed's pages operation, which no call of the module starts. */
  start?: number;
  end?: number;
  /** The fragments from the operation to the read, outermost first. */
  via: string[];
  /** Response keys from the operation's data to the field. */
  path: string[];
  /** When it fetches it (`$detailed and not $done`, as `why --brief` says it); absent when always. */
  when?: string;
  /** The arguments it sends the field with (`size: 24`, `first: $first = props.first`). */
  sent?: string[];
  /**
   * The lists the field is under in the operation's response, outermost first (its own when it is one), each with what
   * limits it, and the most objects it is fetched for when every one has a number (`up to 50 todos · up to 5 comments
   * each · at most 250`); absent under no list. As the snapshot's `per item of` labels them.
   */
  bound?: ListBound;
}

export interface ReadDiagnostic {
  code: string;
  severity: string;
  start: number;
  end: number;
  message: string;
  recipe?: string;
}

export interface ReadAt {
  file: string;
  /** The read's expression; a called read's range covers its argument list (`avatar({ size: 24 })`). */
  start: number;
  end: number;
  /** Where its name starts (`name` in `user.name`): the position `why` and `print --fields` give it. */
  at: number;
  text: string;
  /** `read`: selected; `structural`: schema data handed to a type that names fields; `untraced`: an error, nothing selected. */
  kind: 'read' | 'structural' | 'untraced';
  /** What it selects; for an untraced read, what it would (the field on the types of what it reads from). */
  coordinates: FieldCoordinate[];
  roots: ReadRoot[];
  /** For an untraced read: the expression whose source the compiler lost, and where it lost it (as TACTIQL1001 names it). */
  untraced?: { start: number; end: number; text: string; lost?: { file: string; start: number; end: number; text: string } };
  /**
   * A read inside an argument the code passes to a field or a fragment (`avatar({ size: settings.size })`,
   * `<Avatar size={settings.size} />`): the argument, the operation or fragment that takes it, and its expression.
   */
  argumentOf?: { argument: string; root: { kind: 'operation' | 'fragment'; name: string }; start: number; end: number; text: string };
  /** Fragments of functions the read hands data to here (`fullName(todo.author)`): their names and where they are spread. */
  passes?: { fragment: string; file: string; start: number; end: number }[];
  /** The module's diagnostics over the read; with `operations`, also what linking its operations reported there. */
  diagnostics: ReadDiagnostic[];
  /** With `operations`: every operation that fetches the field because of this read. */
  operations?: ReadOperation[];
}

export interface ReadOptions {
  /** Also every operation that fetches the field because of the read (the second stage: links them, see above). */
  operations?: boolean;
}

/** What the operations stage asks of one module: its `why`, made when first asked. */
class Asking {
  private module: WhyOfModule | undefined;
  readonly compiler: Compiler;
  readonly analysis: ModuleAnalysis;
  constructor(compiler: Compiler, analysis: ModuleAnalysis) {
    this.compiler = compiler;
    this.analysis = analysis;
  }
  get why(): WhyOfModule {
    return (this.module ??= whyOfModule(this.compiler, this.analysis.file)!);
  }
}

/** The innermost read at an offset of a module; undefined where nothing is read. */
export function readAt(compiler: Compiler, file: string, offset: number, options: ReadOptions = {}): ReadAt | undefined {
  const analysis = compiler.analyze(file);
  return analysis && readAtIn(analysis, offset, new Asking(compiler, analysis), options);
}

function readAtIn(analysis: ModuleAnalysis, offset: number, asking: Asking, options: ReadOptions): ReadAt | undefined {
  const { compiler } = asking;
  const file = analysis.file;
  const read = analysis.readAt(offset);
  if (read) {
    const described = describeRead(compiler, analysis, read);
    if (!options.operations) return described;
    // As `why` at the read's name, which `whyFile` and `print --fields` take it at.
    const result = asking.why.at(read.at);
    return {
      ...described,
      diagnostics: result.diagnostics.filter((diagnostic) => diagnostic.file === file).map(plainDiagnostic),
      operations: operationsOf(asking, result.operations),
    };
  }
  const site = innermostSite(analysis.structural, offset);
  if (site) return withSiteOperations(asking, describeSite(compiler, analysis, site), site, options);
  if (!options.operations) return undefined;
  const result = asking.why.at(offset);
  return result.kind === 'structural' && result.read ? describePlain(asking, result, offset) : undefined;
}

/** What an editor's hover says of a read (`hoverAt`): `readAt` with its operations, cut to what a hover holds. */
export interface ReadHover {
  /** The read's range, as `readAt` gives it. */
  start: number;
  end: number;
  /** The fields it selects (`Todo.text`); for an untraced read, the ones it would. */
  fields: string[];
  /** The fragment or operation it adds the field to. */
  landsIn?: { kind: 'operation' | 'fragment'; name: string };
  /** The schema's reason, when a field it selects is deprecated (with the field's name before it where the fields differ). */
  deprecated?: string;
  /** Each operation that fetches it because of this read, once: when (as `why --brief` says it), and how many objects (`boundLine`). */
  operations: { name: string; kind: string; when?: string; limits?: string }[];
  /** A read the compiler does not follow: the error's code and first sentence, in place of operations. */
  error?: { code: string; message: string };
  /**
   * Asked with `operations: 'known'` where the snapshot does not hold them yet: `operations` is empty and the Markdown says
   * they are not computed yet; `hoverAt` without it computes them. Also a plain read of a field the schema has, of a value
   * whose property the generated module declares (`Pick<User, 'name'>`, an interface extending a schema type), which
   * `why` finds a read when a caller hands schema data to its value: it may be none. Then `fields` is empty, and the
   * Markdown names the types that have the field and says that whether the value is schema data is not computed yet.
   */
  pending?: true;
  /** The hover's Markdown, made from the fields above. */
  markdown: string;
}

export interface HoverOptions {
  /**
   * `all` (the default): with the operations, whatever they cost; in a snapshot with no whole check, the first hover of a
   * read in a fragment links every operation that includes it, which analyses every module those operations spread (on a
   * large project, most of a check). `known`: what the read's module gives (its analysis: the field, the fragment, a
   * deprecation, an untraced read's error), with the operations only where the snapshot holds them: a hover of this read
   * made before, or a whole check (then they cost a lookup). Otherwise `pending`, for the editor to show at once and ask
   * again without `known` when it has time.
   */
  operations?: 'all' | 'known';
}

/** The most operations a hover lists; the rest are counted, with the `tactiql why` that lists every one. */
const HOVER_OPERATIONS = 6;

/**
 * What an editor's hover says of the read at an offset: its field, the fragment it lands in, the operations that fetch it
 * because of it with their conditions and bounds (`up to 50 todos · up to 5 comments each · at most 250`); for a read
 * the compiler does not follow, the error instead. Undefined where nothing is read (the editor's own hover then).
 * The same `why` as `readAt` with `operations`: what the last check kept is reused, no other check is made. With
 * `operations: 'known'`, only what the module and the snapshot already hold (see `HoverOptions`).
 */
export function hoverAt(compiler: Compiler, file: string, offset: number, options: HoverOptions = {}): ReadHover | undefined {
  const held = compiler.perSnapshot('hovers', () => new Map<string, ReadHover>());
  if (options.operations === 'known') {
    const read = readAt(compiler, file, offset);
    if (!read) {
      if (compiler.checkedWhole()) return hoverAt(compiler, file, offset);
      // A read only `why` finds (of a value typed structurally that callers hand schema data to) needs the callers: a
      // plain read of a field the schema has may be one, not computed yet.
      const analysis = compiler.analyze(file);
      const plain = analysis && plainSchemaReadAt(compiler, analysis, offset);
      if (!plain) return undefined;
      const known = held.get(hoverKey({ file, ...plain }));
      if (known) return known;
      // Only of a value whose property the generated module declares (a schema type, or part of one: `Pick<User, 'name'>`,
      // an interface extending it; the checker's paths, lowercased where the disk ignores case). Of any other (an object
      // literal, `{ name: string }`), the editor's own hover.
      if (!plain.declarations.some((key) => key.slice(0, key.lastIndexOf(':')) === compiler.generatedPath)) return undefined;
      // Whether the value is schema data is what is not known: the hover says only which types have the field.
      const markdown = plainMarkdown(compiler, plain.field);
      return markdown ? { start: plain.start, end: plain.end, fields: [], operations: [], pending: true, markdown } : undefined;
    }
    const known = held.get(hoverKey(read));
    if (known) return known;
    if (read.kind === 'untraced') return hoverOf(read, read.diagnostics);
    if (!compiler.checkedWhole()) return hoverOf(read, undefined);
  }
  const read = readAt(compiler, file, offset, { operations: true });
  if (!read) return undefined;
  const hover = hoverOf(read, read.diagnostics, whyCommand(compiler, read));
  held.set(hoverKey(read), hover);
  return hover;
}

/**
 * The pending hover of a plain read of a name the schema has: the types that have it (three, then a count), and no more.
 * Undefined when only input types have it: what a query returns is never of those.
 */
function plainMarkdown(compiler: Compiler, field: string): string | undefined {
  const types = Object.values(compiler.schema.schema.getTypeMap())
    .filter((type) => (isObjectType(type) || isInterfaceType(type)) && !type.name.startsWith('__') && field in type.getFields())
    .map((type) => `\`${type.name}\``)
    .sort();
  if (!types.length) return undefined;
  const named = types.length > 3 ? [...types.slice(0, 3), `${types.length - 3} more`] : types;
  const list = named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named[0];
  return `\`${field}\` is a field of ${list}. Whether this value is schema data is not computed yet.`;
}

/** One read starts and ends at a range of a module, in a snapshot. */
const hoverKey = (read: { file: string; start: number; end: number }) => `${read.file}\u0000${read.start}\u0000${read.end}`;

/** A hover of a read: with `diagnostics` and its operations, or without (`pending`, see `HoverOptions`). */
function hoverOf(read: ReadAt, diagnostics: readonly ReadDiagnostic[] | undefined, why = 'tactiql why'): ReadHover {
  const selected = ownCoordinates(read);
  const fields = selected.map((coordinate) => `${coordinate.type}.${coordinate.field}`);
  const root = read.roots[0];
  const hover: Omit<ReadHover, 'markdown'> = { start: read.start, end: read.end, fields, ...(root ? { landsIn: { kind: root.kind, name: root.name } } : {}), operations: [] };
  const deprecated = selected.filter((coordinate) => coordinate.deprecated !== undefined);
  if (deprecated.length) {
    const reasons = new Set(deprecated.map((coordinate) => coordinate.deprecated));
    hover.deprecated = reasons.size === 1 && deprecated.length === selected.length
      ? deprecated[0]!.deprecated!
      : deprecated.map((coordinate) => `${coordinate.type}.${coordinate.field}: ${coordinate.deprecated}`).join('; ');
  }
  if (read.kind === 'untraced') {
    const diagnostic = diagnostics?.find((each) => each.severity === 'error') ?? diagnostics?.[0];
    hover.error = diagnostic
      ? { code: diagnostic.code, message: firstSentence(diagnostic.message) }
      : { code: '', message: `The compiler cannot follow "${read.untraced?.text ?? read.text}" back to a query or a parameter.` };
  } else if (!diagnostics) {
    hover.pending = true;
  } else {
    const seen = new Set<string>();
    for (const operation of read.operations ?? []) {
      const limits = operation.bound && boundLine(operation.bound);
      const entry = { name: operation.name, kind: operation.kind, ...(operation.when ? { when: operation.when } : {}), ...(limits ? { limits } : {}) };
      const key = JSON.stringify(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      hover.operations.push(entry);
    }
  }
  return { ...hover, markdown: hoverMarkdown(hover, why) };
}

/** The fields a read selects itself, not the key fields a read handed whole adds (`edge.node` given to a component: `TodoEdge.node`). */
function ownCoordinates(read: ReadAt): FieldCoordinate[] {
  const name = /([_$A-Za-z][\w$]*)\s*(?:\([\s\S]*\))?\s*$/.exec(read.text)?.[1];
  const own = read.coordinates.filter((coordinate) => coordinate.field === name);
  return own.length ? own : read.coordinates;
}

const firstSentence = (message: string) => /^[\s\S]*?[.!?](?=\s|$)/.exec(message)?.[0] ?? message;

/** The Markdown of a hover: the field and where it lands, then a line per operation. */
function hoverMarkdown(hover: Omit<ReadHover, 'markdown'>, why: string): string {
  const head = `**${hover.fields.join(' | ') || 'schema data'}**${hover.landsIn ? ` · in ${hover.landsIn.kind} \`${hover.landsIn.name}\`` : ''}` +
    (hover.deprecated !== undefined ? `\n\nDeprecated: ${hover.deprecated}` : '');
  if (hover.error) return `${head}\n\nNot fetched: ${hover.error.code ? `${hover.error.code} ` : ''}${hover.error.message}`;
  if (hover.pending) return `${head}\n\nOperations: not computed yet.`;
  if (!hover.operations.length) return `${head}\n\nNo operation fetches it yet: nothing renders this with query data.`;
  const lines = hover.operations.slice(0, HOVER_OPERATIONS).map((operation) =>
    `- \`${operation.name}\`${operation.kind === 'query' ? '' : ` (${operation.kind})`}${operation.when ? ` · when \`${operation.when}\`` : ''}${operation.limits ? ` · ${operation.limits}` : ''}`);
  const more = hover.operations.length - HOVER_OPERATIONS;
  if (more > 0) lines.push(`- and ${more} more: \`${why}\` lists them all`);
  return `${head}\n\n${lines.join('\n')}`;
}

/**
 * `tactiql why` of a read, as it takes a position: the path from the project's root, the 1-based line and column of the
 * read's name (`at`), in the text its module was analysed from.
 */
function whyCommand(compiler: Compiler, read: ReadAt): string {
  const above = (compiler.analyze(read.file)?.sourceText ?? '').slice(0, read.at);
  return `tactiql why ${relative(compiler.config.root, read.file).split(sep).join('/')}:${above.split('\n').length}:${read.at - above.lastIndexOf('\n')}`;
}

/** Every read that starts in a range of a module (a selection, a component), in source order. */
export function readsIn(compiler: Compiler, file: string, start: number, end: number, options: ReadOptions = {}): ReadAt[] {
  const analysis = compiler.analyze(file);
  if (!analysis) return [];
  const asking = new Asking(compiler, analysis);
  const out: ReadAt[] = [];
  const offsets = options.operations ? asking.why.readOffsets(start, end) : analysis.readsIn(start, end).map((read) => read.at);
  for (const offset of new Set(offsets)) {
    const read = readAtIn(analysis, offset, asking, options);
    // (A structural site found at the name of a read is listed below, once.)
    if (read && read.at === offset) out.push(read);
  }
  for (const site of analysis.structural) {
    if (site.start >= start && site.start <= end) out.push(withSiteOperations(asking, describeSite(compiler, analysis, site), site, options));
  }
  return out.sort((a, b) => a.at - b.at || a.start - b.start);
}

/** A read of a structurally typed value, from `why`: selected where callers hand schema data in (`selectedAt`). */
function describePlain(asking: Asking, result: WhyResult, at: number): ReadAt {
  const { compiler, analysis } = asking;
  const coordinates: FieldCoordinate[] = [];
  const roots: ReadRoot[] = [];
  for (const selected of result.selectedAt) {
    addCoordinate(compiler, coordinates, selected.on, selected.field, undefined);
    addRoot(roots, { kind: selected.root.kind, name: selected.root.name, file: selected.root.file, path: selected.path });
  }
  const read = result.read!;
  return {
    file: analysis.file,
    start: read.start,
    end: read.end,
    at,
    text: read.text,
    kind: 'structural',
    coordinates,
    roots,
    diagnostics: result.diagnostics.filter((diagnostic) => diagnostic.file === analysis.file).map(plainDiagnostic),
    operations: operationsOf(asking, result.operations),
  };
}

function withSiteOperations(asking: Asking, read: ReadAt, site: StructuralSelection, options: ReadOptions): ReadAt {
  if (!options.operations) return read;
  const path = read.roots[0]?.path;
  return { ...read, operations: path ? operationsOf(asking, asking.why.includedIn(site.root, path)) : [] };
}

/** The operations `why` says include a read, each once, with where it starts. */
function operationsOf(asking: Asking, inclusions: readonly WhyInclusion[]): ReadOperation[] {
  const { compiler } = asking;
  const out: ReadOperation[] = [];
  const seen = new Set<string>();
  for (const inclusion of inclusions) {
    const key = JSON.stringify([inclusion.operation.file, inclusion.operation.name, inclusion.via, inclusion.path]);
    if (seen.has(key)) continue;
    seen.add(key);
    const ir = compiler.analyze(inclusion.operation.file)?.operations.find((operation) => operation.name === inclusion.operation.name);
    const when = formatConditions(inclusion.conditions);
    out.push({
      name: inclusion.operation.name,
      kind: inclusion.operation.kind,
      file: inclusion.operation.file,
      ...(ir ? { start: ir.start, end: ir.end } : {}),
      via: [...inclusion.via],
      path: [...inclusion.path],
      ...(when ? { when } : {}),
      ...(inclusion.sent?.length ? { sent: [...inclusion.sent] } : {}),
      ...(inclusion.bound ? { bound: inclusion.bound } : {}),
    });
  }
  return out;
}

function describeRead(compiler: Compiler, analysis: ModuleAnalysis, read: ReadProvenance): ReadAt {
  const text = analysis.sourceText;
  const coordinates: FieldCoordinate[] = [];
  const roots: ReadRoot[] = [];
  for (const land of read.lands) {
    addCoordinate(compiler, coordinates, land.set.type, land.field, land.set.fields.get(land.key)?.args.map((argument) => argument.name));
    const path = rootPath(land.root, land.set);
    if (path) addRoot(roots, { kind: land.root.kind, name: land.root.name, file: land.root.file, path: [...path, land.key] });
  }
  // An untraced read lands nowhere: what it would select, from the type of what it reads from.
  if (read.untraced && read.field !== undefined) {
    for (const type of analysis.untracedTypes(read.start, read.end)) addCoordinate(compiler, coordinates, type, read.field, undefined);
  }
  const range = { start: read.start, end: read.callEnd ?? read.end };
  const result: ReadAt = {
    file: analysis.file,
    start: range.start,
    end: range.end,
    at: read.at,
    text: text.slice(range.start, range.end),
    kind: read.untraced ? 'untraced' : read.lands.length && read.lands.every((land) => land.structural) ? 'structural' : 'read',
    coordinates,
    roots,
    diagnostics: diagnosticsOver(analysis.diagnostics, analysis.file, range, read.untraced),
  };
  if (read.untraced) {
    const { lost } = read.untraced;
    result.untraced = { start: read.untraced.start, end: read.untraced.end, text: read.untraced.text, ...(lost ? { lost: { ...lost } } : {}) };
  }
  // The argument expression around it, other than one that is the read itself.
  const argument = analysis.argumentsIn(read.start, read.start)
    .filter((site) => site.start <= read.start && site.end >= read.end && !(site.start === range.start && site.end === range.end))
    .sort((a, b) => a.end - a.start - (b.end - b.start))[0];
  if (argument) {
    result.argumentOf = { argument: argument.argument, root: { kind: argument.root.kind, name: argument.root.name }, start: argument.start, end: argument.end, text: text.slice(argument.start, argument.end) };
  }
  const passes = spreadsAround(analysis, read.start, read.end);
  if (passes.length) result.passes = passes;
  return result;
}

function describeSite(compiler: Compiler, analysis: ModuleAnalysis, site: StructuralSelection): ReadAt {
  const coordinates: FieldCoordinate[] = [];
  addCoordinate(compiler, coordinates, site.set.type, site.field, site.set.fields.get(site.key)?.args.map((argument) => argument.name));
  const path = rootPath(site.root, site.set);
  return {
    file: analysis.file,
    start: site.start,
    end: site.end,
    at: site.start,
    text: analysis.sourceText.slice(site.start, site.end),
    kind: 'structural',
    coordinates,
    roots: path ? [{ kind: site.root.kind, name: site.root.name, file: site.root.file, path: [...path, site.key] }] : [],
    diagnostics: diagnosticsOver(analysis.diagnostics, analysis.file, site, undefined),
  };
}

function addCoordinate(compiler: Compiler, out: FieldCoordinate[], type: string, field: string, args: readonly string[] | undefined): void {
  const coordinate: FieldCoordinate = { type, field, arguments: [...(args ?? [])] };
  const deprecated = compiler.schema.field(type, field)?.deprecationReason;
  if (deprecated) coordinate.deprecated = deprecated;
  if (!out.some((other) => JSON.stringify(other) === JSON.stringify(coordinate))) out.push(coordinate);
}

function addRoot(out: ReadRoot[], root: ReadRoot): void {
  if (!out.some((other) => JSON.stringify(other) === JSON.stringify(root))) out.push(root);
}

function diagnosticsOver(diagnostics: readonly Diagnostic[], file: string, range: { start: number; end: number }, untraced: ReadProvenance['untraced']): ReadDiagnostic[] {
  return diagnostics
    .filter((diagnostic) => diagnostic.file === file && ((diagnostic.start <= range.end && diagnostic.end >= range.start) ||
      (!!untraced && diagnostic.start === untraced.start && diagnostic.end === untraced.end)))
    .map(plainDiagnostic);
}

export function plainDiagnostic(diagnostic: Diagnostic): ReadDiagnostic {
  return {
    code: diagnostic.code,
    severity: diagnostic.severity,
    start: diagnostic.start,
    end: diagnostic.end,
    message: diagnostic.message,
    ...(diagnostic.recipe ? { recipe: diagnostic.recipe } : {}),
  };
}

/** The innermost structural site around an offset. */
function innermostSite(sites: readonly StructuralSelection[], offset: number): StructuralSelection | undefined {
  let best: StructuralSelection | undefined;
  for (const site of sites) {
    if (offset < site.start || offset > site.end) continue;
    if (!best || site.end - site.start < best.end - best.start) best = site;
  }
  return best;
}

/** The fragments spread at places of the module around a range: where data read there is handed to a function. Innermost first. */
function spreadsAround(analysis: ModuleAnalysis, start: number, end: number): NonNullable<ReadAt['passes']> {
  const out: NonNullable<ReadAt['passes']> = [];
  const seen = new Set<string>();
  const visit = (set: SelectionSet, depth: number) => {
    if (depth > 64) return;
    for (const spread of set.spreads.values()) {
      for (const place of spread.sites?.length ? spread.sites : [{ start: spread.start, end: spread.end }]) {
        const key = `${spread.file}#${spread.name}@${place.start}:${place.end}`;
        if (place.end > place.start && place.start <= start && place.end >= end && !seen.has(key)) {
          seen.add(key);
          out.push({ fragment: spread.name, file: spread.file, start: place.start, end: place.end });
        }
      }
    }
    for (const field of set.fields.values()) if (field.set) visit(field.set, depth + 1);
    for (const inline of set.inline.values()) visit(inline, depth + 1);
  };
  for (const root of [...analysis.operations, ...analysis.fragments.values()]) visit(root.set, 0);
  return out.sort((a, b) => b.start - a.start || a.end - b.end);
}

/** Response keys from a root to a set in it; for a feed's pages operation, from the entity each route's path leads to (as why.ts has it). */
function rootPath(root: RootIR, set: SelectionSet): string[] | undefined {
  const within = (from: SelectionSet, depth: number): string[] | undefined => {
    if (from === set) return [];
    if (depth > 64) return undefined;
    for (const [key, field] of from.fields) {
      const rest = field.set && within(field.set, depth + 1);
      if (rest) return [key, ...rest];
    }
    for (const inline of from.inline.values()) {
      const rest = within(inline, depth + 1);
      if (rest) return rest;
    }
    return undefined;
  };
  return within(root.set, 0) ?? (root.kind === 'operation' && root.derived ? within(root.derived.entity, 0) : undefined);
}

/** A read of a field in the project (`fieldReads`): where, the type it is read on, and the operations it is fetched in. */
export interface FieldRead {
  file: string;
  start: number;
  end: number;
  /** Where the read's name starts, and its 1-based line and column there (as `why` gives them). */
  at: number;
  line: number;
  column: number;
  text: string;
  kind: ReadAt['kind'];
  /** The type it is read on: the type asked about, an interface it implements, or a type implementing the interface asked about. */
  on: string;
  field: string;
  /** The names of the arguments this read gives the field. */
  arguments: string[];
  deprecated?: string;
  /** The fragment or operation the read adds the field to, and its file; none for an untraced read. */
  landsIn?: { kind: 'operation' | 'fragment'; name: string; file: string };
  /** None for an untraced read: a use of the field that nothing fetches (TACTIQL1001). */
  operations: ReadOperation[];
}

/** A coordinate the schema does not have, with the nearest ones it has (`nearestNames`; empty when none is near). */
export class UnknownCoordinate extends Error {
  readonly nearest: readonly string[];
  constructor(message: string, nearest: readonly string[]) {
    super(message);
    this.name = 'UnknownCoordinate';
    this.nearest = nearest;
  }
}

/**
 * `Type.field` of an object or interface type of the schema, or `Type.__typename` of any type with fields or a union;
 * `UnknownCoordinate` naming the nearest otherwise.
 */
export function schemaCoordinate(compiler: Compiler, coordinate: string): { type: string; field: string } {
  const match = /^([_A-Za-z][_0-9A-Za-z]*)\.([_A-Za-z][_0-9A-Za-z]*)$/.exec(coordinate);
  if (!match) throw new UnknownCoordinate(`"${coordinate}" is no field: write it as Type.field, like Todo.text.`, []);
  const typeName = match[1]!;
  const fieldName = match[2]!;
  const typename = fieldName === '__typename';
  const types = Object.values(compiler.schema.schema.getTypeMap())
    .filter((type) => (isObjectType(type) || isInterfaceType(type) || (typename && isUnionType(type))) && !type.name.startsWith('__'));
  const type = types.find((candidate) => candidate.name === typeName);
  if (type && typename) return { type: typeName, field: fieldName };
  if (!type || !(isObjectType(type) || isInterfaceType(type))) {
    const nearest = nearestTypeNames(typeName, types.map((candidate) => candidate.name)).map((name) => `${name}.${fieldName}`);
    throw new UnknownCoordinate(`The schema has no object or interface type "${typeName}".${didYouMean(nearest)}`, nearest);
  }
  const fields = Object.keys(type.getFields());
  if (!fields.includes(fieldName)) {
    const nearest = nearestNames(fieldName, fields).map((name) => `${typeName}.${name}`);
    throw new UnknownCoordinate(`${typeName} has no field "${fieldName}".${didYouMean(nearest)}`, nearest);
  }
  return { type: typeName, field: fieldName };
}

/** 1-based line and column (UTF-16) of an offset. */
function lineColumn(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let start = 0;
  for (let index = text.indexOf('\n'); index !== -1 && index < offset; index = text.indexOf('\n', index + 1)) {
    line++;
    start = index + 1;
  }
  return { line, column: offset - start + 1 };
}

/** Every read of the project by `Type.field`, with its operations: a whole check, once per snapshot (`Compiler.perSnapshot`). */
function fieldReadIndex(compiler: Compiler): ReadonlyMap<string, readonly FieldRead[]> {
  return compiler.perSnapshot('fieldReads', () => {
    const index = new Map<string, FieldRead[]>();
    compiler.check();
    for (const file of compiler.readingModules()) {
      const analysis = compiler.analyze(file);
      if (!analysis || analysis.file !== file) continue;
      const text = analysis.sourceText;
      for (const read of readsIn(compiler, file, 0, text.length, { operations: true })) {
        for (const coordinate of read.coordinates) {
          const key = `${coordinate.type}.${coordinate.field}`;
          const list = index.get(key) ?? index.set(key, []).get(key)!;
          list.push({
            file,
            start: read.start,
            end: read.end,
            at: read.at,
            ...lineColumn(text, read.at),
            text: read.text,
            kind: read.kind,
            on: coordinate.type,
            field: coordinate.field,
            arguments: coordinate.arguments,
            ...(coordinate.deprecated ? { deprecated: coordinate.deprecated } : {}),
            ...(read.roots[0] ? { landsIn: { kind: read.roots[0].kind, name: read.roots[0].name, file: read.roots[0].file } } : {}),
            operations: read.operations ?? [],
          });
        }
      }
    }
    return index;
  });
}

/** Every read of the project by the `Type.field` it selects (the type it is selected on): `fieldReads`' index, for `schemaUsage`. */
export function allFieldReads(compiler: Compiler): ReadonlyMap<string, readonly FieldRead[]> {
  return fieldReadIndex(compiler);
}

/**
 * Every read of a field in the project (`Todo.author`), with the operations each is fetched in: read on the type asked
 * about, on an interface it implements, or, asked about an interface, on a type implementing it; each says the type it
 * is read on (`on`), and its own arguments. The list to look at before changing or deprecating the field; an untraced
 * read is in it with no operations. A whole check the first time in a snapshot, a lookup after. Throws
 * `UnknownCoordinate` for a type or field the schema does not have.
 */
export function fieldReads(compiler: Compiler, coordinate: string): FieldRead[] {
  const { type, field } = schemaCoordinate(compiler, coordinate);
  const schema = compiler.schema.schema;
  const named = schema.getType(type);
  const types = new Set<string>([type]);
  if (isObjectType(named) || isInterfaceType(named)) for (const implemented of named.getInterfaces()) types.add(implemented.name);
  if (isInterfaceType(named)) {
    const implementations = schema.getImplementations(named);
    for (const each of [...implementations.objects, ...implementations.interfaces]) types.add(each.name);
  }
  if (isUnionType(named)) for (const member of named.getTypes()) types.add(member.name);
  // `__typename` read on a union of the type (`result.__typename` of a SearchResult).
  if (field === '__typename' && isObjectType(named)) {
    for (const each of Object.values(schema.getTypeMap())) if (isUnionType(each) && each.getTypes().some((member) => member.name === type)) types.add(each.name);
  }
  const index = fieldReadIndex(compiler);
  return [...types].flatMap((each) => index.get(`${each}.${field}`) ?? []).sort(byPlace);
}

const byPlace = (a: FieldRead, b: FieldRead) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.at - b.at || compareNames(a.on, b.on));

/** What `readsAt` gives: the fields a position names, and every read of them in the project. */
export interface ReadsAt {
  /** The fields, as `tactiql why` takes them (`Todo.title`): a member of the generated module, or what a read selects. */
  fields: string[];
  /** What the position is on: the member's name in the generated module, the read's expression in the app's code. */
  start: number;
  end: number;
  /** Every read of those fields, as `why Type.field` lists each (`fieldReads`), once, by file and position. */
  reads: FieldRead[];
}

/**
 * The reads of the field at a position, for an editor's "find reads": on a field of an object type in the generated
 * module (`readonly title: string`, `todos(args?: ...)`), or on a read in the app's code (the fields it selects itself,
 * as its hover names them). The same list as `tactiql why Type.field` (`fieldReads`): reads on the type, on an interface
 * it implements and, of an interface's field, on each type implementing it. Undefined on anything else (an argument, an
 * input type, a union's alias, a helper, code that reads nothing). The generated module is read as text, without the
 * checker; the first call in a snapshot builds `fieldReads`' index (a whole check, if none was made), a lookup after.
 */
export function readsAt(compiler: Compiler, file: string, offset: number): ReadsAt | undefined {
  const frame = compiler.questionFrame();
  return frame ? within(frame, () => readsAtIn(compiler, file, offset)) : readsAtIn(compiler, file, offset);
}

function readsAtIn(compiler: Compiler, file: string, offset: number): ReadsAt | undefined {
  const named = file === compiler.config.output ? generatedFieldAt(compiler, file, offset) : fieldsOfReadAt(compiler, file, offset);
  if (!named?.fields.length) return undefined;
  const reads = new Map<string, FieldRead>();
  for (const coordinate of named.fields) {
    for (const read of fieldReads(compiler, coordinate)) reads.set(`${read.file}:${read.start}:${read.end}:${read.on}.${read.field}`, read);
  }
  return { ...named, reads: [...reads.values()].sort(byPlace) };
}

/**
 * Where the generated module declares a field (`Todo.title`): its member's name in the declaration of the type, where
 * `readsAt` answers for it; an editor's "find references" lists it as the declaration. Read as text, as `readsAt` reads
 * it; undefined for a field the module has no member of (an input type's, a type the schema does not have).
 */
export function generatedMember(compiler: Compiler, field: string): { file: string; start: number; end: number } | undefined {
  const frame = compiler.questionFrame();
  return frame ? within(frame, () => generatedMemberIn(compiler, field)) : generatedMemberIn(compiler, field);
}

function generatedMemberIn(compiler: Compiler, field: string): { file: string; start: number; end: number } | undefined {
  const [type, name] = field.split('.');
  const file = compiler.config.output;
  const text = compiler.sourceTextOf(file);
  if (text === undefined || !type || !name) return undefined;
  // The lines of the type's declaration, up to the line at the margin that closes it.
  let inType = false;
  for (let at = 0; at <= text.length;) {
    const end = text.indexOf('\n', at);
    const line = text.slice(at, end < 0 ? text.length : end);
    if (line && !/^\s/.test(line)) inType = DECLARATION.exec(line)?.slice(1).find(Boolean) === type;
    else if (inType) {
      const member = MEMBER.exec(line);
      if (member?.[2] === name) {
        const start = at + 2 + (member[1]?.length ?? 0);
        return { file, start, end: start + name.length };
      }
    }
    if (end < 0) break;
    at = end + 1;
  }
  return undefined;
}

/** Where the schema defines a field: its file and the range of its name, or for an introspection result the file alone. */
export interface SchemaDefinition {
  /** `Todo.title`. */
  coordinate: string;
  file: string;
  /** The field's name in the file; absent for a schema read from an introspection result (`introspection`). */
  start?: number;
  end?: number;
  line?: number;
  column?: number;
  /** The schema file is an introspection result: its SDL is printed by TactiQL, no line of the file is the field's. */
  introspection?: true;
  description?: string;
  deprecated?: string;
}

/**
 * Where the schema defines the field at a position, for an editor's "go to definition" to go to the schema rather than to
 * the generated types: from a read in the app's code (each field it selects itself, as its hover names them) or from a
 * field's member in the generated module. A field of an `extend type` is in the file of the extension. Undefined where
 * `readsAt` is. Asks the checker nothing a read's analysis has not.
 */
export function schemaAt(compiler: Compiler, file: string, offset: number): SchemaDefinition[] | undefined {
  const frame = compiler.questionFrame();
  const run = () => {
    const named = file === compiler.config.output ? generatedFieldAt(compiler, file, offset) : fieldsOfReadAt(compiler, file, offset);
    if (!named?.fields.length) return undefined;
    const out: SchemaDefinition[] = [];
    for (const coordinate of named.fields) {
      const [type, field] = coordinate.split('.') as [string, string];
      const definition = compiler.schema.definitionOf(type, field);
      if (!definition) continue;
      const { description, deprecationReason } = compiler.schema.field(type, field)!;
      out.push({ coordinate, ...definition, ...(description ? { description } : {}), ...(deprecationReason != null ? { deprecated: deprecationReason } : {}) });
    }
    return out.length ? out : undefined;
  };
  return frame ? within(frame, run) : run();
}

/** The fields the read at a position selects itself, and its range (see `ownCoordinates`). */
function fieldsOfReadAt(compiler: Compiler, file: string, offset: number): Omit<ReadsAt, 'reads'> | undefined {
  const read = readAt(compiler, file, offset);
  return read && { fields: [...new Set(ownCoordinates(read).map((coordinate) => `${coordinate.type}.${coordinate.field}`))], start: read.start, end: read.end };
}

/** A member of the generated module's interface for an object type, on its first line: `  readonly title: string;`, `  todos(args?: ...)`. */
const MEMBER = /^ {2}(readonly )?([_A-Za-z][_0-9A-Za-z]*)(?:<\$R>)?\??[(:]/;

/** The line that declares an object type in the generated module: `export type Todo = {`, or `export interface Todo {` in a module generated before codegen wrote aliases. */
const DECLARATION = /^export (?:type ([_A-Za-z][_0-9A-Za-z]*) = |interface ([_A-Za-z][_0-9A-Za-z]*) )\{$/;

/** The schema field whose member the position is on, by the generated module's text (see codegen.ts). */
function generatedFieldAt(compiler: Compiler, file: string, offset: number): Omit<ReadsAt, 'reads'> | undefined {
  const text = compiler.sourceTextOf(file);
  if (text === undefined || offset < 0 || offset > text.length) return undefined;
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const lineEnd = text.indexOf('\n', offset);
  const member = MEMBER.exec(text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd));
  if (!member) return undefined;
  const field = member[2]!;
  const start = lineStart + 2 + (member[1]?.length ?? 0);
  if (offset < start || offset > start + field.length) return undefined;
  // The interface it is in: the nearest line at the margin above it.
  let at = lineStart;
  while (at > 0) {
    const previous = text.lastIndexOf('\n', at - 2) + 1;
    const line = text.slice(previous, at - 1);
    at = previous;
    if (/^\s/.test(line) || !line) continue;
    const type = DECLARATION.exec(line)?.slice(1).find(Boolean);
    const named = type === undefined ? undefined : compiler.schema.type(type);
    if (!isObjectType(named) || !(field in named.getFields())) return undefined;
    return { fields: [`${type}.${field}`], start, end: start + field.length };
  }
  return undefined;
}

/** An inlay hint after a read of a list inside a list: for how many objects at most it is fetched (`×250`). */
export interface ListHint {
  /** Where the hint goes: the end of the read. */
  at: number;
  /** The read (`todo.comments({ first: 5 })`). */
  start: number;
  end: number;
  /** `×250`; `×unbounded` when a list on the way has no limit; `×$limit×5` when a variable sets one. */
  label: string;
  /** Each operation's bound in the hover's words, a line each: `ListQuery: up to 50 todos · up to 5 comments each · at most 250`. */
  tooltip: string;
  operations: { name: string; bound: string }[];
  /**
   * Asked with `operations: 'known'`: a read of a list of objects whose hint takes what is not held yet (empty `label`,
   * `tooltip` and `operations`; show nothing, ask again without it when the editor has time). It may have none.
   */
  pending?: true;
}

export interface ListHintOptions {
  /**
   * `known`: never a check, never a link, nothing asked of the checker but the module's own analysis (inlay hints are
   * asked on every scroll): the hints of reads that land only in operations the module starts and that are linked
   * already (as its lenses link them), and hints made before in this snapshot; a whole check held, every hint. Else
   * `pending`.
   */
  operations?: 'all' | 'known';
}

/**
 * The inlay hints of a range of a module: after each read of a list that is under another list in an operation that
 * fetches it, the most objects it is fetched for (`ListBound.atMost`, the snapshot's `at most`), or `×unbounded`. Of
 * several operations, the worst, listed first in the tooltip: unbounded, then a variable's, then the largest number.
 * Made from `readsIn` with `operations` (as the hover): cheap in the module that starts the request, a walk up the
 * importers in a fragment's module, which is a whole check when it cannot be complete (once per snapshot). Ask it for
 * the range the editor shows.
 */
export function listHintsIn(compiler: Compiler, file: string, start: number, end: number, options: ListHintOptions = {}): ListHint[] {
  const frame = compiler.questionFrame();
  const run = () => {
    if (options.operations === 'known' && !compiler.checkedWhole()) return knownHints(compiler, file, start, end);
    const held = heldHints(compiler);
    const hints: ListHint[] = [];
    for (const read of readsIn(compiler, file, start, end, { operations: true })) {
      const hint = hintOf(compiler, read);
      held.set(hoverKey(read), hint ?? null);
      if (hint) hints.push(hint);
    }
    return hints;
  };
  return frame ? within(frame, run) : run();
}

/** The hints made in this snapshot, by read; `null` where a read has none. */
const heldHints = (compiler: Compiler) => compiler.perSnapshot('listHints', () => new Map<string, ListHint | null>());

/** `listHintsIn` with `operations: 'known'` and no whole check held (see `ListHintOptions`). */
function knownHints(compiler: Compiler, file: string, start: number, end: number): ListHint[] {
  const analysis = compiler.analyze(file);
  if (!analysis) return [];
  const held = heldHints(compiler);
  const own = new Map(analysis.operations.filter((operation) => !operation.derived).map((operation) => [operation.name, operation]));
  const hints: ListHint[] = [];
  for (const read of readsIn(compiler, file, start, end)) {
    if (read.kind !== 'read' || !listOfObjects(compiler, read)) continue;
    const key = hoverKey(read);
    let hint = held.get(key);
    // Landing only in requests the module starts, linked already: their documents say it, with no link and no walk.
    if (hint === undefined && read.roots.length && read.roots.every((root) => root.kind === 'operation' && root.file === analysis.file && !!own.get(root.name) && !!compiler.heldLink(own.get(root.name)!))) {
      const full = readAt(compiler, file, read.at, { operations: true });
      hint = (full && hintOf(compiler, full)) ?? null;
      held.set(key, hint);
    }
    if (hint) hints.push(hint);
    else if (hint === undefined) hints.push({ at: read.end, start: read.start, end: read.end, label: '', tooltip: '', operations: [], pending: true });
  }
  return hints;
}

/** Whether a read selects a list of objects (one of scalars is left bare, as in the snapshot: nothing is fetched per item of it). */
function listOfObjects(compiler: Compiler, read: ReadAt): boolean {
  return ownCoordinates(read).some((coordinate) => {
    const field = compiler.schema.field(coordinate.type, coordinate.field);
    return !!field && compiler.schema.compositeFieldType(field) !== undefined && isListType(getNullableType(field.type));
  });
}

/** The hint of a read with its operations (`readAt` with `operations`): undefined unless a list it reads is under another in one. */
function hintOf(compiler: Compiler, read: ReadAt): ListHint | undefined {
  if (read.kind !== 'read' || !listOfObjects(compiler, read)) return undefined;
  // The read is the list itself (its own step is the last), under at least one more.
  const nested = (read.operations ?? []).filter((operation) => {
    const steps = operation.bound?.steps;
    return !!steps && steps.length >= 2 && steps.at(-1)!.path.join('.') === operation.path.join('.');
  });
  if (!nested.length) return undefined;
  // The worst first: a list with no limit on the way, then one a variable limits, then the most objects.
  const rank = (bound: ListBound) => bound.steps.some((step) => step.by === 'unbounded') ? Infinity
    : bound.steps.some((step) => step.by === 'variable') ? Number.MAX_SAFE_INTEGER : bound.atMost ?? 0;
  const bounds = nested.map((operation) => ({ name: operation.name, bound: operation.bound! })).sort((a, b) => rank(b.bound) - rank(a.bound));
  const worst = bounds[0]!.bound;
  // One sign throughout (`×$limit×5`): the snapshot's `·` separates steps.
  const label = worst.steps.some((step) => step.by === 'unbounded')
    ? '×unbounded'
    : worst.atMost === undefined
      ? `×${worst.steps.map((step) => (step.by === 'variable' ? `$${step.variable}` : String(step.limit))).join('×')}`
      : `×${worst.atMost}`;
  const operations = [...new Map(bounds.map(({ name, bound }) => [`${name} ${boundLine(bound)}`, { name, bound: boundLine(bound) }])).values()];
  return { at: read.end, start: read.start, end: read.end, label, tooltip: operations.map((each) => `${each.name}: ${each.bound}`).join('\n'), operations };
}
