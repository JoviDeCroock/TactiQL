/**
 * What `tactiql why` and the editor ask of a read: where it lands, what it was given, the reads of
 * a module or a range, and the checks of the generated module's API methods.
 */
import type { LineCall, Lost, ReadProvenance } from './analysis-results.ts';
import type { FnNode } from './analysis-types.ts';
import { pathText, responsePath, within } from './analyze-functions.ts';
import { LOSS_CAUSES } from './analyze-messages.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { LIVE } from '../schema/codegen.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import type { FragmentIR, OperationIR, RootIR, SelectionSet, VariableDef } from '../ir.ts';
import { keyOf, same } from '../shared/node-keys.ts';
import { isRequiredInput } from '../schema/schema-defaults.ts';
import type { ModuleAnalysis } from './module/module-analysis.ts';
import { callOf, calleeMember, isFnNode, isWrapper, reportAt, skipOuter, textOf } from './syntax-helpers.ts';
import { nodeAt } from './owners/owner-guards.ts';
import { declarationOf, prefetchSymbols, prefetchTypes, symbolAt, typeAt } from './checker-access.ts';
import { updatedState } from './bindings/reducers.ts';
import { heldState } from './bindings/held-state.ts';
import { run } from './module/drive.ts';
import { withoutNullish } from './callbacks/expected-types.ts';
import { namesBound } from './module/compiled-imports.ts';
import { isValueReference } from './module/captures.ts';
import { entryOf, ownerName } from './owners/entries.ts';
import { heldTypenames } from './resolution/loose-values.ts';
import { listItemTypes } from './packages/row-types.ts';
import { isRecordType } from './bindings/container-puts.ts';
import { callbackOf } from './owners/callbacks-given.ts';
import { functionName, nameOfProperty } from './module-syntax.ts';
import { calleeText } from './owners/record-slots.ts';
import { carriedAt } from './owners/parameter-types.ts';
import { isExternalCall } from './spreads/actions.ts';
import { calleeBodies } from './fragment-arguments.ts';
import { resolve } from './resolution/traced-values.ts';
import { lostAt } from './resolution/lost-reads.ts';
import { isModuleLevel } from './operations/definition-operations.ts';
import { isConstName } from './bindings/assignments.ts';

/** Identities of a symbol's declarations, comparable between modules of one program. */
const declarationKeys = (symbol: Sync.Symbol): string[] =>
  symbol.declarations.map((declaration) => `${declaration.path}:${declaration.index}`);

function provenanceOf(mod: ModuleAnalysis, read: Ast.Node): ReadProvenance {
  const key = keyOf(read);
  let entry = mod.provenance.get(key);
  if (!entry) {
    const start = read.getStart(mod.sourceFile);
    entry = { start, end: read.end, at: nameStart(mod, read) ?? start, callEnd: callOf(mod, read)?.end, field: undefined, lands: [] };
    mod.provenance.set(key, entry);
  }
  return entry;
}

/** Where the name of a property read starts: `name` in `user.name`, `"name"` in `user["name"]`. */
function nameStart(mod: ModuleAnalysis, read: Ast.Node): number | undefined {
  const k = mod.kind;
  if (read.kind === k.PropertyAccessExpression) return (read as Ast.PropertyAccessExpression).name.getStart(mod.sourceFile);
  if (read.kind === k.ElementAccessExpression) return (read as Ast.ElementAccessExpression).argumentExpression.getStart(mod.sourceFile);
  if (read.kind === k.BindingElement) {
    const binding = read as Ast.BindingElement;
    return (binding.propertyName ?? binding.name)?.getStart(mod.sourceFile);
  }
  return undefined;
}

export function recordRead(mod: ModuleAnalysis, read: Ast.Node, land: ReadProvenance['lands'][number], structural?: Sync.Symbol): void {
  const entry = provenanceOf(mod, read);
  if (structural) {
    land.structural = true;
    const seen = mod.structural.some((other) => other.start === entry.start && other.end === entry.end && other.set === land.set && other.key === land.key);
    if (!seen) mod.structural.push({
      declarations: declarationKeys(structural),
      start: entry.start,
      end: entry.end,
      field: land.field,
      root: land.root,
      set: land.set,
      key: land.key,
    });
  } else {
    entry.field ??= land.field;
  }
  if (!entry.lands.some((other) => other.set === land.set && other.key === land.key)) entry.lands.push(land);
}

export function recordUntraced(mod: ModuleAnalysis, read: Ast.Node, field: string, lost: Ast.Node, at?: Lost): void {
  const entry = provenanceOf(mod, read);
  entry.field ??= field;
  entry.untraced = { start: lost.getStart(mod.sourceFile), end: lost.end, text: textOf(mod, lost) };
  if (at) entry.untraced.lost = { file: at.file, start: at.start, end: at.end, text: at.text };
}

/**
 * The innermost read of schema data around an offset of this module. A position in
 * the argument list of a called read (`avatar({ size: 48 })`) means that read.
 */
/**
 * The state of a `useState` that a read at this span is made through, when the compiler
 * follows it (`selected.author.name`, an update's `previous.id`; see `heldState`): its name
 * and where it is declared. For `tactiql why` and the snapshot's `#@` lines.
 */
export function stateOf(mod: ModuleAnalysis, start: number, end: number): { name: string; start: number } | undefined {
  const k = mod.kind;
  let node = nodeAt(mod, start, end);
  while (node && (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression || node.kind === k.CallExpression ||
      node.kind === k.NonNullExpression || node.kind === k.ParenthesizedExpression)) {
    node = (node as Ast.PropertyAccessExpression).expression;
  }
  if (node?.kind !== k.Identifier) return undefined;
  const declaration = declarationOf(mod, node);
  if (declaration?.getSourceFile() !== mod.sourceFile) return undefined;
  const element = declaration?.kind === k.Parameter && isFnNode(mod, declaration.parent) && same((declaration.parent as FnNode).parameters[0], declaration)
    ? updatedState(mod, declaration.parent as FnNode)
    : declaration?.kind === k.BindingElement && declaration.parent.kind === k.ArrayBindingPattern ? declaration as Ast.BindingElement : undefined;
  if (!element || element.name?.kind !== k.Identifier || !heldState(mod, element)) return undefined;
  return { name: (element.name as Ast.Identifier).text, start: element.getStart(mod.sourceFile) };
}

/** The reads that landed in a root of this module, for checks across modules (see test-reads.ts). */
export function readsOf(mod: ModuleAnalysis, root: RootIR): ReadProvenance[] {
  run(mod);
  return [...mod.provenance.values()].filter((entry) => entry.lands.some((land) => land.root === root));
}

export function readAt(mod: ModuleAnalysis, offset: number): ReadProvenance | undefined {
  let best: ReadProvenance | undefined;
  const size = (entry: ReadProvenance) => (entry.callEnd ?? entry.end) - entry.start;
  for (const entry of mod.provenance.values()) {
    if (offset < entry.start || offset > (entry.callEnd ?? entry.end)) continue;
    if (!best || size(entry) < size(best)) best = entry;
  }
  return best;
}

/**
 * For a read the compiler cannot follow (`ReadProvenance.untraced`), which lands nowhere: the schema types of what it
 * reads from, whose field it would select (reads.ts, `readAt`). The type of the receiver (`x` in `x.text`), or of the
 * pattern a destructured name is taken from. Asked once per such read, on demand.
 */
/**
 * The schema types the value at a range of this module carries (itself, or what a list or other container of it
 * holds): what a place the compiler does not follow, such as data handed to a library typed any (TACTIQL1352), may
 * read the fields of (`tactiql usage`). Asked once per such place, on demand.
 */
export function carriedTypesAt(mod: ModuleAnalysis, start: number, end: number): readonly string[] {
  const node = nodeAt(mod, start, end);
  return node ? mod.facts.carried(withoutNullish(mod, typeAt(mod, node))) : [];
}

export function untracedTypes(mod: ModuleAnalysis, start: number, end: number): readonly string[] {
  const k = mod.kind;
  let found: Ast.Node | undefined;
  const visit = (node: Ast.Node): void => {
    if (found || node.end < start || node.pos > end) return;
    if ((node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression || node.kind === k.BindingElement) &&
        node.end === end && node.getStart(mod.sourceFile) === start) {
      found = node;
      return;
    }
    node.forEachChild(visit);
  };
  mod.sourceFile.forEachChild(visit);
  if (!found) return [];
  const from = found.kind === k.BindingElement ? found.parent : (found as Ast.PropertyAccessExpression | Ast.ElementAccessExpression).expression;
  return mod.facts.direct(withoutNullish(mod, typeAt(mod, from)));
}

/**
 * `Pick<Todo, '<field>'>` for a schema type, for messages that suggest declaring only what a callback reads. The
 * compiler cannot see which fields those are, so the message says to write them in place of `<field>`: two fields of
 * the type would read as the answer, and code reading others would be typed to match them.
 */
export function pickHint(mod: ModuleAnalysis, typename: string | undefined): string {
  return typename ? `Pick<${typename}, '<field>'>` : 'a type that names only those fields';
}

/**
 * Who a fragment of this module belongs to, for `print`: the function whose reads it
 * holds and, for a consumer fragment, the function whose query it is read from. For a
 * function literal handed to a project function that calls it, that function and the
 * parameter it is passed as (`calledBy`), and the named function it is written in.
 */
/**
 * What a definition's variable is computed from besides its argument: the declarations
 * (file and position) of the names its expression reads that are declared outside the
 * definition's function, module constants and imports. Two definitions whose
 * expressions read alike are the same query only when these are the same too: `size`
 * in two modules is two constants. A variable whose expression is not at hand (a
 * condition) and names anything but the function's parameters is told apart by module.
 */
export function variableOrigin(mod: ModuleAnalysis, operation: OperationIR, variable: VariableDef): string {
  const k = mod.kind;
  const fn = mod.operationMeta.get(operation)?.pages?.page;
  const node = mod.variableNodes.get(variable);
  if (!fn) return operation.file;
  if (!node) {
    const params = new Set(fn.parameters.flatMap((parameter) => namesBound(mod, parameter.name).map((name) => name.text)));
    const names = variable.expr.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '').match(/(?<![\w$.])[A-Za-z_$][\w$]*/g) ?? [];
    return names.every((name) => params.has(name) || name === 'null' || name === 'undefined' || name === 'true' || name === 'false') ? '' : operation.file;
  }
  const origins = new Set<string>();
  const visit = (child: Ast.Node) => {
    if (child.kind === k.Identifier && isValueReference(mod, child)) {
      const declaration = declarationOf(mod, child);
      if (!declaration) origins.add(`?${textOf(mod, child)}`);
      else if (!within(declaration, fn)) {
        let file: Ast.Node | undefined = declaration;
        while (file && file.kind !== k.SourceFile) file = file.parent;
        origins.add(`${(file as Ast.SourceFile | undefined)?.fileName ?? '?'}:${declaration.pos}`);
      }
    }
    child.forEachChild(visit);
  };
  visit(node);
  return [...origins].sort().join(',');
}

/**
 * The parameter slot a fragment of a function is the data of, for printing its
 * fixture: the parameter's index, the property of it (a component's prop), and how
 * many lists the data is in there (`todos: readonly Todo[]` is one). Asked only by
 * `print --fixture`, so the types are looked at then.
 */
export function fixtureSlotOf(mod: ModuleAnalysis, fragment: FragmentIR): { index: number; property: string | undefined; list: number; boxes?: string[] } | undefined {
  const fn = mod.fragmentFns.get(fragment);
  const slot = fn && entryOf(mod, fn)?.slots.find((candidate) => candidate.fragment === fragment.name);
  const parameter = slot && fn.parameters[slot.index];
  if (!slot || !parameter) return undefined;
  let type: Sync.Type | undefined = typeAt(mod, parameter);
  for (const name of slot.path) {
    const base = mod.checker.getNonNullableType(type);
    const property = mod.checker.getPropertiesOfType(base).find((candidate) => candidate.name === name);
    type = property && mod.facts.typesOfSymbols([property])[0];
    if (!type) break;
  }
  // The lists, Maps, Sets and records the data is in, outside in: each printed around it (`$` is what it holds).
  const { TypeFlags, IndexKind } = mod.host.backend.sync;
  const boxes: string[] = [];
  let list = 0;
  let lists = true;
  let base = type && mod.checker.getNonNullableType(type);
  for (; base && boxes.length < 8;) {
    // A tuple (`readonly [Todo, number]`, a row of `todos.map((todo, at) => [todo, at])`): the data at its place, a value
    // of each other element's type around it.
    if (mod.checker.isTupleType(base)) {
      const elements = mod.facts.typeArguments(base);
      const at = elements.findIndex((element) => heldTypenames(mod, mod.checker.getNonNullableType(element)).length > 0);
      if (at < 0) break;
      const placeholder = (element: Sync.Type) => element.flags & TypeFlags.NumberLike ? '0' : element.flags & TypeFlags.StringLike ? "''"
        : element.flags & TypeFlags.BooleanLike ? 'false' : element.flags & TypeFlags.Null ? 'null'
        : element.flags & (TypeFlags.Undefined | TypeFlags.Void) ? 'undefined' : 'undefined as never';
      boxes.push(`[${elements.map((element, index) => (index === at ? '$' : placeholder(element))).join(', ')}]`);
      lists = false;
      base = mod.checker.getNonNullableType(elements[at]!);
      continue;
    }
    if (mod.facts.isList(base)) {
      const [element] = listItemTypes(mod, base);
      boxes.push('[$]');
      if (lists) list++;
      base = element && mod.checker.getNonNullableType(element);
      continue;
    }
    const name = base.getSymbol()?.name ?? '';
    const args = /^(Readonly)?(Map|Set)$/.test(name) ? mod.facts.typeArguments(base) : [];
    const keyOf = (key: Sync.Type | undefined) =>
      !key ? undefined : key.flags & TypeFlags.StringLike ? "'key'" : key.flags & TypeFlags.NumberLike ? '0' : key.flags & TypeFlags.BooleanLike ? 'true' : undefined;
    let inner: Sync.Type | undefined;
    if (/Map$/.test(name) && args.length === 2 && keyOf(args[0])) {
      boxes.push(`new Map([[${keyOf(args[0])}, $]])`);
      inner = args[1];
    } else if (/Set$/.test(name) && args.length === 1) {
      boxes.push('new Set([$])');
      inner = args[0];
    } else if (isRecordType(mod, base) && !mod.facts.direct(base).length) {
      inner = mod.checker.getIndexTypeOfType(base, IndexKind.String) ?? mod.checker.getIndexTypeOfType(base, IndexKind.Number);
      if (inner) boxes.push('{ key: $ }');
    }
    if (!inner) break;
    lists = false;
    base = mod.checker.getNonNullableType(inner);
  }
  // A parameter of a library's type that holds the data deeper (`info: CellContext<Todo>`, its `row.original`): the
  // fixture is the data, not a value of the parameter.
  if (base && base.flags & TypeFlags.Object && !mod.facts.direct(base).length && heldTypenames(mod, base).length) return undefined;
  return lists ? { index: slot.index, property: slot.path[0], list } : { index: slot.index, property: slot.path[0], list, boxes };
}

/**
 * Where the first read that adds a field to each selection set of this module is, for
 * printing a fixture as the type the component narrows to first.
 */
export function firstReads(mod: ModuleAnalysis): ReadonlyMap<SelectionSet, number> {
  if (mod.firstReadsOf) return mod.firstReadsOf;
  const out = new Map<SelectionSet, number>();
  for (const entry of mod.provenance.values()) {
    for (const land of entry.lands) {
      if (land.structural) continue;
      const known = out.get(land.set);
      if (known === undefined || entry.at < known) out.set(land.set, entry.at);
    }
  }
  return (mod.firstReadsOf = out);
}

/** What a fragment belongs to (see `ownerOf`). */
export interface FragmentOwner {
  function: string | undefined;
  readsFrom: string | undefined;
  /** `readsFrom` is a definition (`defineQuery()`), not a function. */
  definition?: true;
  /** `readsFrom` is a context its providers' queries select for. */
  context?: true;
  /** Read from a live query (`api.live(definition)`, the definition is `readsFrom`) held by this name. */
  live?: string;
  /** `readsFrom` is a module-level `computed()` signal of another module, merged into its function's query. */
  signal?: true;
  calledBy?: { function: string; as: string } | undefined;
}

export function ownerOf(mod: ModuleAnalysis, fragment: FragmentIR): FragmentOwner {
  const readsFrom = mod.consumers.get(fragment);
  let fn = mod.fragmentFns.get(fragment);
  const bound = fn && callbackOf(mod, fn)?.bound;
  if (fn && bound) {
    const callee = functionName(mod, bound.callee) ?? calleeText(mod, bound.node);
    const as = bound.path.length ? pathText(bound.path) : `argument ${bound.index + 1}`;
    return { function: ownerName(mod, fn) ?? mod.moduleName, readsFrom, calledBy: { function: callee, as } };
  }
  if (!fn && mod.signalReaders.has(fragment)) {
    // One per named function that reads the signal, named for it.
    const owner = mod.signalReaders.get(fragment);
    return {
      function: owner,
      readsFrom,
      ...(mod.definitionConsumers.has(fragment) ? { definition: true as const } : {}),
      ...(mod.liveReaders.has(fragment) ? { live: mod.liveReaders.get(fragment)! } : { signal: true as const }),
    };
  }
  if (!fn) {
    // A consumer fragment spans the call it reads from: the owner is the function around it.
    const find = (node: Ast.Node): Ast.Node | undefined => {
      if (node.getStart(mod.sourceFile) === fragment.start && node.end === fragment.end) return node;
      if (node.getStart(mod.sourceFile) > fragment.start || node.end < fragment.end) return undefined;
      return node.forEachChild(find);
    };
    for (let node = find(mod.sourceFile)?.parent; node && !fn; node = node.parent) if (isFnNode(mod, node)) fn = node;
  }
  return {
    function: fn && (functionName(mod, fn) ?? '(anonymous)'),
    readsFrom,
    ...(mod.definitionConsumers.has(fragment) ? { definition: true as const } : {}),
    ...(mod.contextReaders.has(fragment) ? { context: true as const } : {}),
    ...(mod.liveReaders.has(fragment) ? { live: mod.liveReaders.get(fragment)! } : mod.signalReaders.has(fragment) ? { signal: true as const } : {}),
  };
}

/**
 * For what a function reads of a live query (a fragment of `current.data.value`, or of a member
 * of what its definition returns, `current.data.value.todo`): the live query as the function
 * names it (`current`, `queries.current`), whether its data is a list (a feed's pages, a list
 * the definition returns), where in it the fragment reads (`['todo']`; empty for all of it) and
 * whether that part is a list, for `mockLive(current, ...)` of `print --fixture`. Undefined for
 * any other fragment.
 */
export function liveFixtureOf(mod: ModuleAnalysis, fragment: FragmentIR): { live: string; list: boolean; path: readonly string[]; partList: boolean } | undefined {
  const path = mod.livePaths.get(fragment);
  if (!mod.liveReaders.has(fragment) || !path) return undefined;
  const find = (node: Ast.Node): Ast.Node | undefined => {
    if (node.getStart(mod.sourceFile) === fragment.start && node.end === fragment.end) return node;
    if (node.getStart(mod.sourceFile) > fragment.start || node.end < fragment.end) return undefined;
    return node.forEachChild(find);
  };
  let node = find(mod.sourceFile);
  if (!node) return undefined;
  // `queries.current` for a member of a namespace import.
  const parent = node.parent;
  if (parent?.kind === mod.kind.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) node = parent;
  // A live feed's data is `pages`: a list, one entry per page.
  const type = typeAt(mod, node);
  const data = mod.facts.propertyType(type, 'data') ?? mod.facts.propertyType(type, 'pages');
  const value = data && mod.facts.propertyType(data, 'value');
  let part = value && withoutNullish(mod, value);
  const list = !!part && mod.facts.isList(part);
  if (!path.length) return { live: textOf(mod, node), list, path, partList: false };
  // The member's type, from an entry of the list.
  const { IndexKind } = mod.host.backend.sync;
  if (part && list) part = mod.checker.getIndexTypeOfType(part, IndexKind.Number);
  for (const key of path) {
    const member = part && mod.facts.propertyType(mod.checker.getNonNullableType(part), key);
    part = member && withoutNullish(mod, member);
  }
  return { live: textOf(mod, node), list, path, partList: !!part && mod.facts.isList(part) };
}

/** Every read that starts in a range of this module (a line), in source order. */
/** The reads whose field lands at a response path of an operation or fragment of this module. */
export function readsLandingAt(mod: ModuleAnalysis, root: string, path: readonly string[]): ReadProvenance[] {
  return [...mod.provenance.values()]
    .filter((entry) => !entry.untraced && entry.lands.some((land) => {
      if (land.structural || land.root.name !== root) return false;
      const at = responsePath(land.root.set, land.set);
      return !!at && at.length + 1 === path.length && at.every((key, index) => key === path[index]) && land.key === path.at(-1);
    }))
    .sort((a, b) => a.at - b.at);
}

export function readsIn(mod: ModuleAnalysis, start: number, end: number): ReadProvenance[] {
  return [...mod.provenance.values()]
    .filter((entry) => entry.at >= start && entry.at < end)
    .sort((a, b) => a.at - b.at || a.end - b.end);
}

/**
 * The reads in a range the compiler does not follow because what they read from is declared
 * with a type a TACTIQL1160 or TACTIQL1215 is reported on (`issue: any`, then `issue.title`), each
 * with that diagnostic: what `why` says on a line without reads. Asking does not change what the
 * analysis reported.
 */
export function untypedReadsIn(mod: ModuleAnalysis, start: number, end: number): { at: number; text: string; name: string; diagnostic: Diagnostic }[] {
  const k = mod.kind;
  const reported = mod.diagnostics.filter((diagnostic) => diagnostic.code === codes.typedAny || diagnostic.code === codes.castBack);
  if (!reported.length) return [];
  const out: { at: number; text: string; name: string; diagnostic: Diagnostic }[] = [];
  const visit = (node: Ast.Node): void => {
    if (node.end < start || node.getStart(mod.sourceFile) > end) return;
    node.forEachChild(visit);
    if (node.kind !== k.PropertyAccessExpression) return;
    const receiver = (node as Ast.PropertyAccessExpression).expression;
    const at = node.getStart(mod.sourceFile);
    if (receiver.kind !== k.Identifier || at < start || at > end) return;
    // The diagnostics are this module's, at positions in its own file: a receiver declared in another file has none here.
    const declaration = declarationOf(mod, receiver);
    const type = declaration?.getSourceFile() === mod.sourceFile ? (declaration as { type?: Ast.Node }).type : undefined;
    if (!type) return;
    const from = type.getStart(mod.sourceFile);
    const diagnostic = reported.find((each) => each.start >= from && each.end <= type.end);
    if (diagnostic) out.push({ at, text: textOf(mod, node), name: textOf(mod, receiver), diagnostic });
  };
  visit(mod.sourceFile);
  return out.sort((a, b) => a.at - b.at);
}

/**
 * The calls in a range that are not reads of schema data, for `why` on a line without
 * reads: each with what it is (an array method, a project function, code outside the
 * project), whether schema data goes in or comes out, and whether the compiler follows
 * what it returns. Asking does not change what the analysis reported.
 */
export function callsIn(mod: ModuleAnalysis, start: number, end: number): LineCall[] {
  const k = mod.kind;
  const out: LineCall[] = [];
  const reported = mod.diagnostics.length;
  const visit = (node: Ast.Node): void => {
    if (node.end < start || node.getStart(mod.sourceFile) > end) return;
    node.forEachChild(visit);
    if (node.kind !== k.CallExpression || mod.provenance.has(keyOf(node))) return;
    const call = node as Ast.CallExpression;
    const callee = skipOuter(mod, call.expression);
    const member = calleeMember(mod, callee);
    const nameNode = member?.nameNode ?? callee;
    const at = nameNode.getStart(mod.sourceFile);
    if (at < start || at > end || mod.provenance.has(keyOf(call.expression))) return;
    const inputs = [...(member ? [member.receiver] : []), ...call.arguments];
    const data = carriedAt(mod, call).length > 0 || inputs.some((input) => carriedAt(mod, input).length > 0);
    const list = !!member && mod.facts.isList(withoutNullish(mod, typeAt(mod, member.receiver)));
    // Like `lostAt`: a function of the project only when its code is in sight.
    const own = !isExternalCall(mod, call) && calleeBodies(mod, call).length > 0;
    const kind = own ? 'function' : list ? 'array' : 'library';
    const name = member ? `.${member.name ?? textOf(mod, nameNode)}()` : `${textOf(mod, callee)}()`;
    const result = data && carriedAt(mod, call).length ? resolve(mod, call) : undefined;
    const traced = result && (result.targets.length > 0 || !!(result.param || result.members || result.lazy || result.result || result.feed || result.page || result.computed));
    let note: string;
    if (!data) note = `${name} takes and returns no schema data`;
    else if (!result) note = `${name} takes schema data and returns none: reads inside it are explained on their own lines`;
    else if (traced) note = `${name} returns schema data the compiler follows: reads of what it returns are explained where they are read`;
    else note = `${name} returns schema data the compiler cannot follow: ${LOSS_CAUSES[lostAt(mod, call).cause](lostAt(mod, call))}`;
    // From its name on: `.map((edge) => ...)` rather than the whole chain before it.
    const from = member ? member.nameNode.getStart(mod.sourceFile) : call.getStart(mod.sourceFile);
    const written = `${member ? '.' : ''}${mod.sourceFile.text.slice(from, call.end)}`.replace(/\s+/g, ' ');
    const text = written.length > 60 ? `${written.slice(0, 57)}...` : written;
    out.push({ start: call.getStart(mod.sourceFile), end: call.end, at, text, kind, data, traced: !!traced, note });
  };
  visit(mod.sourceFile);
  mod.diagnostics.length = reported;
  return out.sort((a, b) => a.at - b.at);
}

/** An expression's text on one line, cut at 60 characters. */
export function shortText(mod: ModuleAnalysis, node: Ast.Node): string {
  const text = node.getText().replace(/\s+/g, ' ');
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

/**
 * Property reads in a range that no query or fragment selects, with the declarations
 * of the property they read: inside a function typed structurally (`{ name: string }`),
 * `why` matches these against the `structural` selections of the callers. With `fields`, only reads of these names.
 */
export function plainReadsIn(mod: ModuleAnalysis, start: number, end: number, fields?: ReadonlySet<string>): { start: number; end: number; at: number; callEnd: number | undefined; field: string; declarations: string[] }[] {
  const k = mod.kind;
  const out: { start: number; end: number; at: number; callEnd: number | undefined; field: string; declarations: string[] }[] = [];
  const asked = (name: string): boolean => !fields || fields.has(name);
  // The destructured names' types and properties in a few round trips, not two per name.
  const named: { element: Ast.BindingElement; field: string }[] = [];
  const members: Ast.Node[] = [];
  const collect = (node: Ast.Node): void => {
    if (node.end < start || node.getStart(mod.sourceFile) > end) return;
    if (node.kind === k.BindingElement && node.parent.kind === k.ObjectBindingPattern && !mod.provenance.has(keyOf(node))) {
      const element = node as Ast.BindingElement;
      const key: Ast.Node | undefined = element.propertyName ?? element.name;
      const field = element.dotDotDotToken || !key ? undefined : nameOfProperty(mod, key);
      if (field !== undefined && asked(field) && key!.getStart(mod.sourceFile) >= start && key!.getStart(mod.sourceFile) <= end) named.push({ element, field });
    } else if (fields && node.kind === k.PropertyAccessExpression && !mod.provenance.has(keyOf(node))) {
      const { name } = node as Ast.PropertyAccessExpression;
      if (asked(name.text) && name.getStart(mod.sourceFile) >= start && name.getStart(mod.sourceFile) <= end) members.push(name);
    }
    node.forEachChild(collect);
  };
  collect(mod.sourceFile);
  if (members.length > 1) prefetchSymbols(mod, members);
  if (named.length > 1) {
    prefetchTypes(mod, named.map(({ element }) => element.parent));
    mod.facts.prefetchProperties(named.map(({ element, field }) => ({ type: typeAt(mod, element.parent), name: field })));
  }
  const visit = (node: Ast.Node): void => {
    if (node.end < start || node.getStart(mod.sourceFile) > end) return;
    if (node.kind === k.PropertyAccessExpression && !mod.provenance.has(keyOf(node))) {
      const name = (node as Ast.PropertyAccessExpression).name;
      const at = name.getStart(mod.sourceFile);
      const symbol = at >= start && at <= end && asked(name.text) ? symbolAt(mod, name) : undefined;
      if (symbol && symbol.flags & mod.host.backend.sync.SymbolFlags.Property) {
        out.push({ start: node.getStart(mod.sourceFile), end: node.end, at, callEnd: callOf(mod, node)?.end, field: name.text, declarations: declarationKeys(symbol) });
      }
    } else if (node.kind === k.BindingElement && node.parent.kind === k.ObjectBindingPattern && !mod.provenance.has(keyOf(node))) {
      // `{ name }` destructured from a structurally typed value: a read of its property.
      const element = node as Ast.BindingElement;
      const key: Ast.Node | undefined = element.propertyName ?? element.name;
      const field = element.dotDotDotToken || !key ? undefined : nameOfProperty(mod, key);
      const at = key ? key.getStart(mod.sourceFile) : -1;
      if (field !== undefined && asked(field) && at >= start && at <= end) {
        const symbol = mod.facts.propertySymbol(mod.facts.nonNullable(typeAt(mod, element.parent)), field);
        if (symbol && symbol.flags & mod.host.backend.sync.SymbolFlags.Property) {
          out.push({ start: node.getStart(mod.sourceFile), end: node.end, at, callEnd: undefined, field, declarations: declarationKeys(symbol) });
        }
      }
    }
    node.forEachChild(visit);
  };
  visit(mod.sourceFile);
  return out.sort((a, b) => a.at - b.at);
}

/**
 * `const { fetch } = api; fetch(definition)` → `api.fetch(definition)` (and
 * `const run = api.fetch` alike): every call of the name the method is held in, written as
 * a call on the api, and the name taken out. Only when every use of the name is a call, it
 * is not exported, and the api is a name the whole module sees (a module-level const, or
 * an import) that nothing in the module declares again.
 */
function methodFix(mod: ModuleAnalysis, holder: Ast.VariableDeclaration | Ast.BindingElement, method: string, api: Ast.Node | undefined): Pick<Diagnostic, 'fix'> | undefined {
  const k = mod.kind;
  const receiver = api && skipOuter(mod, api);
  const held = holder.name;
  if (!receiver || receiver.kind !== k.Identifier || !held || held.kind !== k.Identifier) return undefined;
  const apiSymbol = symbolAt(mod, receiver);
  const apiDeclaration = declarationOf(mod, receiver);
  const moduleWide = apiSymbol && (apiSymbol.flags & mod.host.backend.sync.SymbolFlags.Alias ||
    (apiDeclaration?.kind === k.VariableDeclaration && isModuleLevel(mod, apiDeclaration as Ast.VariableDeclaration) && isConstName(mod, (apiDeclaration as Ast.VariableDeclaration).name)));
  if (!moduleWide) return undefined;
  // The statement the name is declared in, and what to take out of it.
  let declaration: Ast.Node = holder;
  while (declaration.kind !== k.VariableDeclaration) declaration = declaration.parent!;
  const list = declaration.parent as Ast.VariableDeclarationList;
  const statement = list.parent;
  if (statement.kind !== k.VariableStatement || list.declarations.length !== 1 ||
    (statement as Ast.VariableStatement).modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) return undefined;
  let removal: { start: number; end: number };
  if (holder.kind === k.BindingElement && ((holder.parent as Ast.ObjectBindingPattern).elements.length > 1)) {
    const elements = (holder.parent as Ast.ObjectBindingPattern).elements;
    const index = elements.findIndex((element) => same(element, holder));
    removal = index < elements.length - 1
      ? { start: holder.getStart(mod.sourceFile), end: elements[index + 1]!.getStart(mod.sourceFile) }
      : { start: elements[index - 1]!.end, end: holder.end };
  } else {
    const text = mod.sourceFile.text;
    let end = statement.end;
    while (text[end] === ' ' || text[end] === '\t') end++;
    if (text[end] === '\n') end++;
    removal = { start: statement.getStart(mod.sourceFile), end };
  }
  const local = (held as Ast.Identifier).text;
  const target = symbolAt(mod, held);
  const apiName = (receiver as Ast.Identifier).text;
  const uses: Ast.Node[] = [];
  let ok = !!target;
  const visit = (node: Ast.Node) => {
    if (!ok) return;
    if (node.kind === k.Identifier && !same(node, held)) {
      const text = (node as Ast.Identifier).text;
      const parent = node.parent;
      // (`export { run }` and `{ run }` name it too, though the checker gives them a symbol of their own.)
      if (text === local && (parent?.kind === k.ExportSpecifier || parent?.kind === k.ShorthandPropertyAssignment || symbolAt(mod, node)?.id === target!.id)) {
        if (parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).expression, node)) uses.push(node);
        else ok = false;
      }
      // A second declaration of the api's name would be what a call written elsewhere sees.
      if (text === apiName && symbolAt(mod, node) && symbolAt(mod, node)!.id !== apiSymbol!.id) ok = false;
    }
    node.forEachChild(visit);
  };
  visit(mod.sourceFile);
  if (!ok || !uses.length) return undefined;
  return {
    fix: {
      description: `Call ${method}() on ${apiName}`,
      edits: [
        { file: mod.file, start: removal.start, end: removal.end, text: '' },
        ...uses.map((use) => ({ file: mod.file, start: use.getStart(mod.sourceFile), end: use.end, text: `${apiName}.${method}` })),
      ],
    },
  };
}

/**
 * `api.fetch`, `preload`, `watch` and `query` are compiled where they are called on
 * what `connect(client)` returned: the definition they run (or the ad-hoc callback) is
 * found at the call. A method taken off the object and called later is not seen as one.
 */
export function checkApiMethods(mod: ModuleAnalysis, accesses: readonly Ast.Node[], bindings: readonly Ast.BindingElement[]): void {
  const k = mod.kind;
  const methods = new Set(['fetch', 'preload', 'watch', 'query', LIVE]);
  const message = (name: string) =>
    `Call ${name}() on what connect(client) returned, api.${name}(...), instead of taking it off the object: the compiler ` +
    `finds what api.${name}() runs at that call, and what is read from its result would not be fetched otherwise.`;
  for (const access of accesses) {
    // `api.fetch`, or `api['fetch']`: the same method.
    const name = access.kind === k.PropertyAccessExpression
      ? (access as Ast.PropertyAccessExpression).name.text
      : access.kind === k.ElementAccessExpression
        ? stringKey(mod, (access as Ast.ElementAccessExpression).argumentExpression)
        : undefined;
    if (!name || !methods.has(name)) continue;
    let callee: Ast.Node = access;
    while (callee.parent && isWrapper(mod, callee.parent)) callee = callee.parent;
    if (callee.parent?.kind === k.CallExpression && same((callee.parent as Ast.CallExpression).expression, callee)) continue;
    if (!mod.facts.isApi(typeAt(mod, (access as Ast.PropertyAccessExpression).expression))) continue;
    const holder = callee.parent;
    const held = holder?.kind === k.VariableDeclaration && same((holder as Ast.VariableDeclaration).initializer, callee);
    reportAt(mod, 'error', codes.apiMethodNotCalled, access, message(name),
      held ? methodFix(mod, holder as Ast.VariableDeclaration, name, (access as Ast.PropertyAccessExpression).expression) : undefined);
    if (held) mod.takenMethods.add(keyOf(holder));
  }
  for (const binding of bindings) {
    const name = nameOfProperty(mod, binding.propertyName ?? binding.name);
    if (!name || !methods.has(name) || binding.parent.kind !== k.ObjectBindingPattern) continue;
    if (!mod.facts.isApi(typeAt(mod, binding.parent))) continue;
    const declaration = binding.parent.parent;
    reportAt(mod, 'error', codes.apiMethodNotCalled, binding, message(name),
      declaration.kind === k.VariableDeclaration && !binding.dotDotDotToken ? methodFix(mod, binding, name, (declaration as Ast.VariableDeclaration).initializer) : undefined);
    mod.takenMethods.add(keyOf(binding));
  }
}

/** The text of a string literal (`'fetch'`, `` `fetch` ``), a key or any other value, else undefined. */
export function stringKey(mod: ModuleAnalysis, key: Ast.Node): string | undefined {
  const node = skipOuter(mod, key);
  return node.kind === mod.kind.StringLiteral || node.kind === mod.kind.NoSubstitutionTemplateLiteral ? (node as Ast.StringLiteral).text : undefined;
}

/** Whether a callee names a method reported as taken off `connect(client)` (see `checkApiMethods`). */
export function isTakenMethod(mod: ModuleAnalysis, callee: Ast.Node): boolean {
  const name = skipOuter(mod, callee);
  if (name.kind !== mod.kind.Identifier) return false;
  const declaration = declarationOf(mod, name);
  return !!declaration && mod.takenMethods.has(keyOf(declaration));
}

/**
 * TACTIQL1010's recipe written for a field read off an executor, `mutation.closeIssue`: the field as
 * a function that calls it, its required arguments as parameters typed with the generated types;
 * in the declaration that stores it, when it is stored.
 */
function wrapExample(mod: ModuleAnalysis, access: Ast.Node): { before: string; after: string } | undefined {
  if (access.kind !== mod.kind.PropertyAccessExpression) return undefined;
  const { expression, name } = access as Ast.PropertyAccessExpression;
  const kind = mod.facts.executorKind(typeAt(mod, expression));
  const root = kind === 'mutation' ? mod.schema.mutationType : kind === 'subscription' ? mod.schema.subscriptionType : undefined;
  const field = root && mod.schema.field(root, textOf(mod, name));
  if (!field) return undefined;
  const required = field.args.filter(isRequiredInput);
  // Typed as the generated method takes them: a custom scalar, and an ID, may be anything the config says.
  const signature = mod.checker.getSignaturesOfType(typeAt(mod, access), mod.host.backend.sync.SignatureKind.Call).at(-1);
  const given = signature && required.length ? mod.facts.parameterType(signature, 0) : undefined;
  const typeOf = (arg: string) => {
    const type = given && mod.facts.propertyType(given, arg);
    return type ? mod.checker.typeToString(type) : 'unknown';
  };
  const call = `(${required.map((arg) => `${arg.name}: ${typeOf(arg.name)}`).join(', ')}) => ${textOf(mod, access)}(${required.length ? `{ ${required.map((arg) => arg.name).join(', ')} }` : ''})`;
  const declaration = access.parent;
  if (declaration.kind === mod.kind.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer === access) {
    const list = textOf(mod, declaration.parent);
    return { before: `${list};`, after: `${list.replace(textOf(mod, access), call)};` };
  }
  return { before: textOf(mod, access), after: call };
}

/**
 * Executor fields compile to operations only where they are called directly; a field
 * read off an executor and called later cannot be tied to a call site.
 */
export function checkExecutorUses(mod: ModuleAnalysis, accesses: readonly Ast.Node[], bindings: readonly Ast.BindingElement[]): void {
  const message = (name: string) =>
    `Call "${name}" directly, like ${name}({ ... }): each call of a mutation or subscription field is compiled into its ` +
    'own operation, so the field cannot be stored, passed around or picked at runtime.';
  for (const access of accesses) {
    if (!mod.facts.executorKind(typeAt(mod, (access as Ast.PropertyAccessExpression).expression))) continue;
    const call = callOf(mod, access);
    if (call && mod.operationsByCall.get(keyOf(call))) continue;
    // A key that names no single field is already reported as such.
    if (access.kind === mod.kind.ElementAccessExpression) {
      const key = (access as Ast.ElementAccessExpression).argumentExpression;
      if (mod.reported.has(`${codes.executorKey}:${key.getStart(mod.sourceFile)}:${key.end}`)) continue;
    }
    reportAt(mod, 'error', codes.executorNotCalled, access, message(textOf(mod, access)), { example: wrapExample(mod, access) });
  }
  for (const binding of bindings) {
    if (!mod.facts.executorKind(typeAt(mod, binding.parent))) continue;
    reportAt(mod, 'error', codes.executorNotCalled, binding, message(textOf(mod, binding.propertyName ?? binding)));
  }
}

