/**
 * The reads of schema data an editor asks about, as plain data: what the read at a position, or every read in a range,
 * selects, where it lands and which operations fetch it because of it (`readAt`, `readsIn`). Built on what
 * `tactiql why` and `print --fields` compute (why.ts), so they agree. Offsets are into the text the compiler has for
 * the module (`ModuleAnalysis.sourceText`, overlays included).
 *
 * This stage answers from the module's analysis alone: what is read, where it lands, the module's own diagnostics.
 */
import type { ReadProvenance, StructuralSelection } from './analysis-results.ts';
import type { ModuleAnalysis } from './analyze.ts';
import type { Compiler } from './compiler.ts';
import type { Diagnostic } from './diagnostics.ts';
import type { RootIR, SelectionSet } from './ir.ts';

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
  /** The module's diagnostics over the read. */
  diagnostics: ReadDiagnostic[];
}

/** The innermost read at an offset of a module, from its analysis; undefined where nothing is read. */
export function readAt(compiler: Compiler, file: string, offset: number): ReadAt | undefined {
  const analysis = compiler.analyze(file);
  if (!analysis) return undefined;
  const read = analysis.readAt(offset);
  if (read) return describeRead(compiler, analysis, read);
  const site = innermostSite(analysis.structural, offset);
  return site && describeSite(compiler, analysis, site);
}

/** Every read that starts in a range of a module (a selection, a component), in source order. */
export function readsIn(compiler: Compiler, file: string, start: number, end: number): ReadAt[] {
  const analysis = compiler.analyze(file);
  if (!analysis) return [];
  const out: ReadAt[] = [];
  for (const offset of new Set(analysis.readsIn(start, end).map((read) => read.at))) {
    const read = readAt(compiler, file, offset);
    if (read) out.push(read);
  }
  for (const site of analysis.structural) if (site.start >= start && site.start <= end) out.push(describeSite(compiler, analysis, site));
  return out.sort((a, b) => a.at - b.at || a.start - b.start);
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
