/**
 * What an editor shows above the places in a module where a request starts or a fragment is made (`lensesIn`): the
 * operation or fragment, how many fields it selects, the lists in it with what limits each, in the words of the hover,
 * `tactiql why` and the operations snapshot (`boundLine`: `up to 50 todos · up to 5 comments each · at most 250`,
 * `unbounded todos`), and the operation's persisted id for `tactiql print`.
 *
 * Two stages, as reads.ts has them. The first is the module's analysis and the linking of its own operations, what
 * `transform` makes of the module: no check. The second (`lensesIn` with `operations`, or `resolveLens` for one) adds,
 * for a fragment, the operations that include it, found by walking up the modules that import it (scope.ts); that walk
 * is a whole check when it cannot be complete (a module that many import, a dynamic import), once per snapshot. For a
 * mutation it adds what each query does after it (`after`), which needs every query: a whole check, once per snapshot.
 */
import { getNamedType, getNullableType, isListType, Kind, parse, type FragmentDefinitionNode, type OperationDefinitionNode, type SelectionSetNode } from 'graphql';
import type { Compiler } from '../compiler/compiler.ts';
import type { FragmentIR, OperationIR, SelectionSet } from '../ir.ts';
import { boundLine, listBounds, type ListBound } from '../reports/list-bounds.ts';
import { printInline } from '../shared/print.ts';
import { afterMutationLines } from '../reports/snapshot/sections.ts';
import { within } from '../checker/text-reads.ts';
import { whyOfModule } from '../reports/why.ts';

/** A list in an operation's response with no list under it: its response path and what limits it and the lists above it. */
export interface LensList {
  /** Response keys from the operation's data to the list. */
  path: string[];
  /** The fields on the way, as the operations snapshot prints them: `todos(limit: 50)`, `comments(first: 5)`. */
  fields: string[];
  bound: ListBound;
  /** `boundLine` of `bound`: `up to 50 todos · up to 5 comments each · at most 250`. */
  line: string;
}

/** An operation that includes a fragment (the second stage), with the lists above the fragment in its response. */
export interface LensOperation {
  name: string;
  kind: string;
  file: string;
  id: string;
  /** `boundLine` of the lists the fragment is under in it; absent under none. */
  bound?: string;
}

/** What each query does after a mutation, as the operations snapshot says it (`TodoListQuery: asked again: list of Todo`). */
export interface LensAfter {
  /** The queries asked again after it. */
  asked: string[];
  /** The queries its result patches. */
  patched: string[];
  /** The queries a call's `refetch` leaves alone (`not asked again: refetch: false`). */
  notAsked: string[];
  /** The snapshot's lines, one a query. */
  lines: string[];
}

export interface Lens {
  kind: 'operation' | 'fragment';
  name: string;
  /** The call that starts the request (`startQuery()`, `mutation.addTodo(...)`), or the function whose reads make the fragment. */
  start: number;
  end: number;
  /** An operation's kind: `query`, `mutation`, `subscription`. */
  operationKind?: string;
  /** A fragment's type. */
  on?: string;
  /** The fields it selects (response paths, `__typename` left out); a fragment's own, not those of fragments it spreads. */
  fields: number;
  /** An operation's lists with nothing listed under them, in document order. */
  lists: LensList[];
  /** An operation's persisted id: `tactiql print` shows its document. */
  id?: string;
  /** A fragment's operations, with `operations` or from `resolveLens`. */
  operations?: LensOperation[];
  /**
   * A mutation's: what each query does after it, with `operations` or from `resolveLens` (a whole check): the
   * snapshot's `# after this mutation:` lines (`lines`), and the queries of each by its prefix.
   */
  after?: LensAfter;
  /** One line: `ListQuery · query · 11 fields · unbounded search; up to 50 todos · up to 5 comments each · at most 250`. */
  title: string;
}

export interface LensOptions {
  /** Also each fragment's operations and each mutation's `after`: may be a whole check (see the top of this file). */
  operations?: boolean;
}

/**
 * The lenses of a module, in source order: each operation it starts and each fragment its functions' reads make. Without
 * `operations`, the module's analysis and its own operations linked (no check); with it, each fragment's operations too,
 * which can cost a whole check. Undefined for a file that is not a module of the project.
 */
export function lensesIn(compiler: Compiler, file: string, options: LensOptions = {}): Lens[] | undefined {
  return asked(compiler, () => {
    const analysis = compiler.analyze(file);
    if (!analysis) return undefined;
    const lenses = [
      ...analysis.operations.filter((operation) => !operation.derived).map((operation) => operationLens(compiler, operation, options.operations === true)),
      ...[...analysis.fragments.values()].filter((fragment) => !fragment.consumer).map((fragment) => fragmentLens(compiler, fragment, options.operations === true)),
    ];
    return lenses.sort((a, b) => a.start - b.start || a.end - b.end);
  });
}

/**
 * One lens of a module by its name, with its second stage: what an editor asks when it shows a lens (codeLens/resolve).
 * For a fragment, the walk up from this module alone: a whole check only when that walk cannot be complete.
 */
export function resolveLens(compiler: Compiler, file: string, name: string): Lens | undefined {
  return asked(compiler, () => {
    const analysis = compiler.analyze(file);
    if (!analysis) return undefined;
    const operation = analysis.operations.find((each) => each.name === name && !each.derived);
    if (operation) return operationLens(compiler, operation, true);
    const fragment = analysis.fragments.get(name);
    return fragment && !fragment.consumer ? fragmentLens(compiler, fragment, true) : undefined;
  });
}

/** Under the compiler's question frame when no frame is running (see `Compiler.questionFrame`). */
function asked<T>(compiler: Compiler, run: () => T): T {
  const frame = compiler.questionFrame();
  return frame ? within(frame, run) : run();
}

function operationLens(compiler: Compiler, operation: OperationIR, resolved: boolean): Lens {
  const linked = compiler.link(operation);
  const { fields, lists } = responseShape(compiler, linked);
  // Each list's line apart (`;`): a line's ` · ` joins the lists one is under.
  const title = `${[operation.name, operation.operation, plural(fields, 'field')].join(' · ')}${lists.length ? ` · ${lists.map((list) => list.line).join('; ')}` : ''}`;
  const lens: Lens = {
    kind: 'operation',
    name: operation.name,
    start: operation.start,
    end: operation.end,
    operationKind: operation.operation,
    fields,
    lists,
    id: linked.id,
    title,
  };
  const lines = resolved && operation.operation === 'mutation' ? afterMutationLines(compiler, operation.name) : undefined;
  if (lines) {
    const of = (prefix: string) => lines.filter((line) => line.slice(line.indexOf(': ') + 2).startsWith(prefix)).map((line) => line.slice(0, line.indexOf(': ')));
    const after: LensAfter = { asked: of('asked again'), patched: of('patched'), notAsked: of('not asked again'), lines };
    lens.after = after;
    const parts = [
      after.asked.length && `${plural(after.asked.length, 'query', 'queries')} asked again`,
      after.patched.length && `${after.patched.length} patched`,
      after.notAsked.length && `${after.notAsked.length} not asked again`,
    ].filter(Boolean);
    lens.title += ` · after it: ${parts.length ? parts.join(', ') : 'nothing asked again'}`;
  }
  return lens;
}

function fragmentLens(compiler: Compiler, fragment: FragmentIR, withOperations: boolean): Lens {
  const fields = ownFields(fragment.set);
  const lens: Lens = {
    kind: 'fragment',
    name: fragment.name,
    start: fragment.start,
    end: fragment.end,
    on: fragment.on,
    fields,
    lists: [],
    title: `fragment ${fragment.name} on ${fragment.on} · ${plural(fields, 'field')} read here`,
  };
  if (!withOperations) return lens;
  const operations: LensOperation[] = [];
  const seen = new Set<string>();
  for (const inclusion of whyOfModule(compiler, fragment.file)?.includedIn(fragment, []) ?? []) {
    const bound = inclusion.bound && boundLine(inclusion.bound);
    const key = `${inclusion.operation.file}\u0000${inclusion.operation.name}\u0000${bound ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    operations.push({ ...inclusion.operation, ...(bound ? { bound } : {}) });
  }
  lens.operations = operations;
  const names = operations.map((operation) => `${operation.name}${operation.bound ? ` (${operation.bound})` : ''}`);
  lens.title += operations.length ? ` · in ${names.join(', ')}` : ' · in no operation';
  return lens;
}

const plural = (count: number, noun: string, many = `${noun}s`) => `${count} ${count === 1 ? noun : many}`;

/** The fields a fragment's reads select themselves: its set's fields, nested, and the inline fragments' (not spreads). */
function ownFields(set: SelectionSet): number {
  let count = 0;
  for (const field of set.fields.values()) {
    if (field.name !== '__typename') count++;
    if (field.set) count += ownFields(field.set);
  }
  for (const inline of set.inline.values()) count += ownFields(inline);
  return count;
}

/** An operation's fields, by response path through fragments and inline fragments, and its lists with none under them. */
function responseShape(compiler: Compiler, operation: { kind: string; document: string }): { fields: number; lists: LensList[] } {
  const { schema } = compiler;
  const document = parse(operation.document, { noLocation: true });
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  const definition = document.definitions.find((each): each is OperationDefinitionNode => each.kind === Kind.OPERATION_DEFINITION);
  const rootType = { query: schema.queryType, mutation: schema.mutationType, subscription: schema.subscriptionType }[operation.kind];
  const paths = new Map<string, { path: string[]; fields: string[]; list: boolean }>();
  const visit = (set: SelectionSetNode, on: string, path: readonly string[], printed: readonly string[], spreads: ReadonlySet<string>) => {
    for (const selection of set.selections) {
      if (selection.kind === Kind.INLINE_FRAGMENT) visit(selection.selectionSet, selection.typeCondition?.name.value ?? on, path, printed, spreads);
      else if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments.get(selection.name.value);
        if (fragment && !spreads.has(fragment.name.value)) visit(fragment.selectionSet, fragment.typeCondition.name.value, path, printed, new Set([...spreads, fragment.name.value]));
      } else if (selection.name.value !== '__typename') {
        const at = [...path, (selection.alias ?? selection.name).value];
        const fields = [...printed, `${selection.name.value}${selection.arguments?.length ? `(${selection.arguments.map(printInline).join(', ')})` : ''}`];
        const type = schema.field(on, selection.name.value)?.type;
        const key = at.join('\u0000');
        // A list of objects; a list of scalars is left bare, as in the snapshot: nothing is fetched per item of it.
        if (!paths.has(key)) paths.set(key, { path: at, fields, list: !!type && isListType(getNullableType(type)) && !!selection.selectionSet });
        if (selection.selectionSet && type) visit(selection.selectionSet, getNamedType(type).name, at, fields, spreads);
      }
    }
  };
  if (definition && rootType) visit(definition.selectionSet, rootType, [], [], new Set());
  const listPaths = [...paths.values()].filter((each) => each.list);
  const under = (outer: string[], inner: string[]) => inner.length > outer.length && outer.every((key, index) => inner[index] === key);
  const bounds = listBounds(schema, operation);
  const lists: LensList[] = [];
  for (const { path, fields } of listPaths) {
    if (listPaths.some((other) => under(path, other.path))) continue;
    const bound = bounds(path);
    if (bound) lists.push({ path, fields, bound, line: boundLine(bound) });
  }
  return { fields: paths.size, lists };
}
