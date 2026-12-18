/**
 * The reads of schema data an editor asks about, as plain data: what the read at a position, or every read in a range,
 * selects, where it lands and which operations fetch it because of it (`readAt`, `readsIn`); every read of a field in
 * the project, the list to look at before changing or deprecating it (`fieldReads`). Built on what
 * `tactiql why` and `print --fields` compute (why.ts), so they agree. Offsets are into the text the compiler has for
 * the module (`ModuleAnalysis.sourceText`, overlays included).
 *
 * Two stages. Without `operations`, from the module's analysis alone: what is read, where it lands, the module's own
 * diagnostics. With it, also every operation that fetches the field because of the read, which links the module's
 * operations and, for a read in a fragment, walks up the modules that can include it (a scoped check, see scope.ts). An
 * editor shows the first and completes it with the second. A read of a value typed like `{ name: string }` is selected
 * where callers hand schema data in: it is found only with `operations`.
 */
import { isInterfaceType, isObjectType, isUnionType, type DocumentNode } from 'graphql';
import type { ReadProvenance, StructuralSelection } from './analysis-results.ts';
import type { ModuleAnalysis } from './analyze.ts';
import type { Compiler } from './compiler.ts';
import type { Diagnostic } from './diagnostics.ts';
import type { RootIR, SelectionSet } from './ir.ts';
import { documentSelects, formatConditions, whyOfModule, type WhyInclusion, type WhyOfModule, type WhyResult } from './why.ts';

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

/** What the operations stage asks of one module: its `why`, made when first asked, and the documents it parsed. */
class Asking {
  private module: WhyOfModule | undefined;
  readonly documents = new Map<string, DocumentNode | null>();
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

/** The document of each operation of the project, by file and name: a whole check, once per snapshot. */
function documentsOf(compiler: Compiler): ReadonlyMap<string, string> {
  return compiler.perSnapshot('documents', () => new Map(compiler.check().operations.map((operation) => [`${operation.file}\0${operation.name}`, operation.document])));
}

/** The operations `why` says include a read, each once, with where it starts. */
function operationsOf(asking: Asking, inclusions: readonly WhyInclusion[]): ReadOperation[] {
  const { compiler, documents } = asking;
  const out: ReadOperation[] = [];
  const seen = new Set<string>();
  for (const inclusion of inclusions) {
    const key = JSON.stringify([inclusion.operation.file, inclusion.operation.name, inclusion.via, inclusion.path]);
    if (seen.has(key)) continue;
    seen.add(key);
    // A fragment argument the operation passes as a constant can leave the field out (`compact` given as `true` around
    // `compact ? null : todo.done`): the operation spreads the fragment but does not fetch the field.
    const document = documentsOf(compiler).get(`${inclusion.operation.file}\0${inclusion.operation.name}`);
    if (document !== undefined && !documentSelects(document, inclusion.path, documents)) continue;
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
  /** None for an untraced read: a use of the field that nothing fetches (TACTIQL1001). */
  operations: ReadOperation[];
}

/** A coordinate the schema does not have, with the nearest one it has. */
export class UnknownCoordinate extends Error {
  readonly nearest: string | undefined;
  constructor(message: string, nearest: string | undefined) {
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
  if (!match) throw new UnknownCoordinate(`"${coordinate}" is no field: write it as Type.field, like Todo.text.`, undefined);
  const typeName = match[1]!;
  const fieldName = match[2]!;
  const typename = fieldName === '__typename';
  const types = Object.values(compiler.schema.schema.getTypeMap())
    .filter((type) => (isObjectType(type) || isInterfaceType(type) || (typename && isUnionType(type))) && !type.name.startsWith('__'));
  const type = types.find((candidate) => candidate.name === typeName);
  if (type && typename) return { type: typeName, field: fieldName };
  if (!type || !(isObjectType(type) || isInterfaceType(type))) {
    const nearest = closest(typeName, types.map((candidate) => candidate.name));
    throw new UnknownCoordinate(`The schema has no object or interface type "${typeName}"${nearest ? `: did you mean ${nearest}.${fieldName}?` : '.'}`, nearest && `${nearest}.${fieldName}`);
  }
  const fields = Object.keys(type.getFields());
  if (!fields.includes(fieldName)) {
    const nearest = closest(fieldName, fields);
    throw new UnknownCoordinate(`${typeName} has no field "${fieldName}"${nearest ? `: did you mean ${typeName}.${nearest}?` : '.'}`, nearest && `${typeName}.${nearest}`);
  }
  return { type: typeName, field: fieldName };
}

/** The candidate nearest a name: the same but for case, else the fewest edits (at most a third of its length, or two). */
function closest(name: string, candidates: readonly string[]): string | undefined {
  const lower = name.toLowerCase();
  const same = candidates.find((candidate) => candidate.toLowerCase() === lower);
  if (same) return same;
  let best: { name: string; distance: number } | undefined;
  for (const candidate of candidates) {
    const distance = editDistance(lower, candidate.toLowerCase());
    if (!best || distance < best.distance || (distance === best.distance && candidate < best.name)) best = { name: candidate, distance };
  }
  return best && best.distance <= Math.max(2, Math.ceil(name.length / 3)) ? best.name : undefined;
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = current;
  }
  return previous[b.length]!;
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
    for (const file of compiler.sourceFiles()) {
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
            operations: read.operations ?? [],
          });
        }
      }
    }
    return index;
  });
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
  return [...types]
    .flatMap((each) => index.get(`${each}.${field}`) ?? [])
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.at - b.at || a.on.localeCompare(b.on)));
}
