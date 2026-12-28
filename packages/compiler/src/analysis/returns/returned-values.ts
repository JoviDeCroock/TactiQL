/**
 * What a call gives back by the summary: the data itself, a field of it, a list of it, or something made beside it.
 */
import type { Lost, Returned, ReturnStep } from '../analysis-results.ts';
import { ANY_FIELD, type ComputedMember, type FnNode, type Value } from '../analysis-types.ts';
import { lateTargets, lazyValue, within } from '../analyze-functions.ts';
import { CALLED, COMPUTED, EMPTY, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import type { Called, Unresolved } from '../generic-effects.ts';
import { dependsOnVariable, type SelectionSet } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { Lazy } from '../../checker/text-reads.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { entryOf } from '../owners/entries.ts';
import { calleeMember, isFnNode, isFunctionLiteral, skipOuter, textOf } from '../syntax-helpers.ts';
import { shortText } from '../provenance.ts';
import { functionName, keptByHook, nameOfProperty } from '../module-syntax.ts';
import { withWritten, writtenAnew } from '../resolution/object-members.ts';
import { declarationOf, prefetchTypes, primitiveOnly, typeAt } from '../checker-access.ts';
import { summarize, typeHolds } from './summaries.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { lineIn, lossIn } from '../resolution/lost-reads.ts';
import { memberImplementations } from '../callbacks/member-writes.ts';
import { functionsRun } from '../callbacks/bound-callbacks.ts';
import { actionsOf, calleeFunction, functionFromDeclaration } from '../spreads/actions.ts';
import { placedArguments } from '../spreads/returned-items.ts';
import { foreignText } from '../places/storage.ts';
import { mergeLost, resolve, union } from '../resolution/traced-values.ts';
import { calledParameter, heldResult } from '../packages/sinks.ts';
import { genericFlow } from '../packages/generic-calls.ts';
import { holdsNoData, structuredFlows } from '../packages/structured-data.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { genericEffects } from '../packages/generic-summaries.ts';
import { functionsCalled } from '../callbacks/function-values.ts';
import { implementationOf } from '../fragment-arguments.ts';
import { consumerFragment, directCallee } from './consumers.ts';
import { returnSources } from '../owners/record-slots.ts';
import { memberOf } from '../resolution/member-types.ts';
import { selectField } from '../selections.ts';
import { isConstName } from '../bindings/assignments.ts';
import { calleeTarget } from './settled-bindings.ts';
import { isNullish } from '../contexts/context-readers.ts';
import { fieldSitesIn, namedBy, overlap } from '../places/field-sites.ts';
import { scopeNode } from '../places/run-order.ts';
import { differs } from '../places/aliases.ts';

export function returned(mod: ModuleAnalysis, 
  fn: FnNode,
  name: string,
  value: Value,
  carried: boolean,
  node: Ast.Node,
  path: readonly string[],
  depth: number,
  out: Returned[],
): void {
  const opaque = (why: string, lost?: Lost, data?: true) => void out.push({ kind: 'opaque', why, ...(lost ? { lost } : {}), ...(data ? { data } : {}) });
  if (value.why === REPORTED) return opaque(REPORTED);
  let own = false;
  for (const target of value.targets) {
    const root = target.root;
    // Data of an operation this module starts, or that a function it calls returns (a
    // consumer fragment): callers read it through consumer fragments of their own.
    if (root.kind === 'operation' || (root.kind === 'fragment' && mod.consumers.has(root))) {
      let byPath = mod.ownReturns.get(keyOf(fn));
      if (!byPath) mod.ownReturns.set(keyOf(fn), (byPath = new Map()));
      const pathKey = path.join('.');
      let entry = byPath.get(pathKey);
      if (!entry) byPath.set(pathKey, (entry = { path, targets: [], site: node }));
      if (!entry.targets.includes(target)) entry.targets.push(target);
      own = true;
      continue;
    }
    const owned = root.kind === 'fragment' && mod.fragmentFns.get(root) === fn;
    const slot = owned ? entryOf(mod, fn)?.slots.find((candidate) => candidate.fragment === root.name) : undefined;
    const steps = slot && stepsTo(mod, root.set, target.set);
    if (!slot || !steps) {
      // State a hook keeps, set by a function it hands out with what that function is given.
      const other = root.kind === 'fragment' ? mod.fragmentFns.get(root) : undefined;
      const taken = other && !same(other, fn) && within(other, fn) ? entryOf(mod, other)?.slots.find((candidate) => candidate.fragment === root.name) : undefined;
      const parameter = taken && other!.parameters[taken.index];
      // A closure over the data of the function around it (`const who = () => todo.author`): what to write instead.
      const around = !parameter && other && !same(other, fn) && within(fn, other) ? entryOf(mod, other)?.slots.find((candidate) => candidate.fragment === root.name) : undefined;
      const aroundName = around && other!.parameters[around.index]!.name;
      const held = around && [aroundName!.kind === mod.kind.Identifier ? textOf(mod, aroundName!) : undefined, ...around.path].filter((part) => part !== undefined).join('.');
      opaque(parameter
        ? `"${name}" may return what a function written in it is given ("${shortText(mod, parameter.name)}", at ${mod.host.position(other!)}), and the compiler does not follow that to where the function is called. ` +
          `Keep the id of the object in "${name}" and look it up in the query's data where it is read, or keep plain values, one for each field that is edited`
        : held
          ? `"${name}" returns data of "${held}", which it takes from the function around it, not through its parameters, and the compiler ` +
            `follows what a function returns only from what it is given. Read the fields of "${held}" where "${name}" is called, or give ` +
            `"${name}" the data as a parameter and pass it there: const ${name} = (data: ${around!.on}) => ...; ${name}(${held})`
          : `"${name}" returns data it does not get through its parameters`, undefined, true);
      continue;
    }
    const variable = steps.find((step) => step.args.some(dependsOnVariable));
    if (variable) {
      // (Passing constants does not help: the arguments are its parameters wherever it is called.)
      opaque(`"${name}" returns a field read with arguments that depend on its parameters ("${variable.name}"). Read "${variable.name}" ` +
        `where "${name}" is called, in place of the call, or give it arguments in "${name}" that do not depend on its parameters`);
      continue;
    }
    out.push({ kind: 'slot', index: slot.index, path: slot.path, steps, ...(target.over?.size ? { over: [...target.over] } : {}), ...(target.late ? { late: true } : {}) });
  }
  if (own) out.push({ kind: 'query', on: '' });
  // A parameter spread into the object (`({ ...props, wide: true })`), with the members written beside it, see below.
  const from = value.param && same(value.param.fn, fn) && !value.targets.length && !value.open && !value.page && (value.members || value.lazy) && depth < 4
    ? { index: value.param.index, path: value.param.path } : undefined;
  if (value.param && !from) {
    if (same(value.param.fn, fn)) out.push({ kind: 'slot', index: value.param.index, path: value.param.path, steps: [] });
    else {
      // A function written in it, handed out (`const { paginate } = usePages()`): what a call of it returns is followed
      // where it is called by name, in the function that writes it.
      const handed = within(value.param.fn, fn) ? functionName(mod, value.param.fn) : undefined;
      opaque(handed
        ? `"${name}" returns "${handed}", a function written in it, and the compiler follows what such a function returns of the ` +
          `data it is given only where it is called by name in the function that writes it. Write "${handed}" at module level, ` +
          `with what it takes from "${name}" as a parameter, and call it by name: ${handed}(data, ...)`
        : `"${name}" returns an object it does not get through its parameters`);
    }
  }
  // Fields a copy of the data writes anew where the value has no members of its own (`Object.assign({}, todo, { author })`, a
  // list of such copies, see `Target.written`): what they are written as is what the caller reads there.
  const anew = new Set(value.targets.flatMap(({ written }) => [...written?.keys() ?? []]).filter((field) => !value.members?.has(field) && !value.lazy?.has(field) &&
    !(field === ANY_FIELD && value.computed?.length)));
  if ((value.members || value.lazy || anew.size) && depth < 4) {
    const members = new Map<string, readonly Returned[]>();
    for (const field of anew) {
      const written = writtenAnew(mod, value.targets, field);
      const summary: Returned[] = [];
      if (written) returned(mod, fn, name, written, false, node, [...path, field === ANY_FIELD ? COMPUTED : field], depth + 1, summary);
      if (summary.length) members.set(field === ANY_FIELD ? COMPUTED : field, summary);
    }
    // The summary of each named member needs its own type, including
    // literal members that the flow checks can leave out.
    if (value.members && value.members.size > 1) prefetchTypes(mod, [...value.members.values()].flat());
    for (const [member, nodes] of value.members ?? []) {
      const summary = summarize(mod, fn, name, nodes, [...path, member], depth + 1);
      if (summary.length) members.set(member, summary);
    }
    for (const [member, get] of value.lazy ?? []) {
      const summary: Returned[] = [];
      returned(mod, fn, name, get(), false, node, [...path, member], depth + 1, summary);
      if (summary.length) members.set(member, summary);
    }
    // Properties under keys it cannot name: callers may read any of them under any key.
    const computed: Returned[] = [];
    for (const { get } of value.computed ?? []) returned(mod, fn, name, get(), false, node, [...path, COMPUTED], depth + 1, computed);
    if (computed.length) members.set(COMPUTED, [...(members.get(COMPUTED) ?? []), ...computed]);
    // (A name written after the spread is never the parameter's, also where it holds no data.)
    if (from) for (const member of value.after ?? []) if (!members.has(member)) members.set(member, []);
    if (from) out.push({ kind: 'object', members, from });
    else if (members.size || value.members || value.lazy) out.push(value.page || (anew.size && mod.facts.isList(withoutNullish(mod, typeAt(mod, node)))) ? { kind: 'object', members, list: true } : { kind: 'object', members });
    if (value.open) out.push({ kind: 'opaque', why: `"${name}" returns an object with properties the compiler cannot follow`, open: true });
  }
  // A feed (`Pages<Todo>`) carries its pages' types; they are summarized as `pages`.
  // A list of objects the code made (`todos.map((todo) => ({ todo }))`) is summarized by its members.
  if (carried && !value.targets.length && !value.param && !value.feed && !value.page && !value.lazy?.has('pages')) {
    opaque(value.why ?? `"${name}" returns "${textOf(mod, node)}", which cannot be traced`, value.lost ?? lossIn(mod, node), true);
  }
}

/** The fields from a slot's selection down to one of its nested selections. */
function stepsTo(mod: ModuleAnalysis, from: SelectionSet, to: SelectionSet): ReturnStep[] | undefined {
  if (from === to) return [];
  for (const field of from.fields.values()) {
    if (!field.set) continue;
    const rest = stepsTo(mod, field.set, to);
    if (rest) return [{ name: field.name, key: field.key, args: field.args, on: mod.schema.possibleTypes(from.type) }, ...rest];
  }
  for (const inline of from.inline.values()) {
    const rest = stepsTo(mod, inline, to);
    if (rest) return rest;
  }
  return undefined;
}

/**
 * The result of calling a project function: its summary replayed on what this call
 * passes, so reads of the result select on the caller's own data.
 */
/**
 * What a method call returns when the method that runs may be one of several of the project
 * (`functionsRun`): each one's result together. Undefined when it is the one declared, or
 * not a method of the project.
 */
export function dispatchedMethods(mod: ModuleAnalysis, call: Ast.CallExpression): Value | undefined {
  const callee = skipOuter(mod, call.expression);
  if (calleeMember(mod, callee)?.name === undefined || !memberImplementations(mod, callee)) return undefined;
  const found = functionsRun(mod, callee);
  const declared = calleeFunction(mod, call);
  if (!found.unknown && !found.params.length && found.fns.length === 1 && declared && same(declared, found.fns[0]!)) return undefined;
  // No code of the project at all (an interface's method on a parameter): what the declaration says, below.
  if (!found.fns.length) return undefined;
  if (found.unknown || found.params.length) {
    const what = found.unknown ? foreignText(mod, found.unknown) : textOf(mod, callee);
    return {
      targets: EMPTY.targets,
      why: `"${textOf(mod, call.expression)}" may run a method the compiler cannot see (${what}${found.unknown ? `, ${mod.host.position(found.unknown)}` : ''}), ` +
        'so it cannot tell where what it returns comes from. Have every class or object that may be the receiver declare the method with its code, ' +
        'or pass the data itself instead of an object whose method returns it',
    };
  }
  return mergeLost(mod, found.fns.map((fn) => callResult(mod, call, fn) ?? EMPTY));
}

export function callResult(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode, args?: readonly Ast.Node[]): Value | undefined {
  const summary = mod.host.summaryFor(fn);
  // A summary that finds no data in what the function returns, or loses it, where the body confirms the result holds
  // only the items given (see `heldResult`).
  const held = !args && call.kind === mod.kind.CallExpression && (!summary.length || summary.some((returned) => returned.kind === 'opaque'))
    ? heldResult(mod, call, fn) : undefined;
  if (held) return held;
  const beside = !args && call.kind === mod.kind.CallExpression ? besideResult(mod, call, fn) : undefined;
  if (beside) return beside;
  if (!summary.length) return undefined;
  return mergeLost(mod, summary.map((returned) => fromReturned(mod, returned, call, fn, [], args)));
}

/**
 * What a call of a generic function of the project returns when its body puts a value nothing follows beside the data it
 * is given (`(cache.get('last') ?? fallback) as T`) and the result can hold schema data: data the compiler cannot tell the
 * source of, so a read of it is TACTIQL1001 rather than a field selected on the argument alone. Undefined otherwise, also
 * where the body lets the data escape, which is said at the call (see `reportEscape`).
 */
function besideResult(mod: ModuleAnalysis, call: Ast.CallExpression, fn: FnNode): Value | undefined {
  if (!fn.body || !fn.typeParameters?.length || call.arguments.some((arg) => arg.kind === mod.kind.SpreadElement)) return undefined;
  let beside: Pick<Unresolved, 'at'> | undefined;
  for (const [index, arg] of call.arguments.entries()) {
    const flow = genericFlow(mod, fn, index);
    const flows: readonly { items: boolean; called?: Called }[] = flow ? [flow] : structuredFlows(mod, fn, index);
    if (!flows.length || !carriedAt(mod, arg).length) continue;
    // The parameter's default, where the call may pass undefined.
    const initializer = fn.parameters[index]?.initializer;
    if (initializer && !holdsNoData(mod, initializer) && mayBeUndefined(mod, typeAt(mod, arg))) beside ??= { at: initializer };
    for (const { items, called } of flows) {
      const effects = fn.getSourceFile().fileName === mod.file ? genericEffects(mod, fn, index, items, 0, called) : mod.host.genericEffectsFor(fn, index, items, 0, called);
      if (!effects || effects.unresolved.some((each) => each.kind === 'escape')) return undefined;
      // (A call of a function the caller passes, `make()`: the summary follows what it returns, see `summarize`.)
      beside ??= effects.unresolved.find((each) => each.kind === 'beside' && !calledParameter(mod, each.at, fn) && !(initializer && within(each.at, initializer)));
    }
  }
  if (!beside || (!carriedAt(mod, call).length && !typeHolds(mod, typeAt(mod, call)))) return undefined;
  return {
    targets: EMPTY.targets,
    why: `it is what "${shortText(mod, call.expression)}" returns, which may also be "${shortText(mod, beside.at)}" (${lineIn(mod, beside.at)}), a value the compiler ` +
      `cannot follow. Pass that value to "${shortText(mod, call.expression)}" as a parameter, or read the fields before the call`,
  };
}

function mayBeUndefined(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  return (type.flags & TypeFlags.Union ? (type as Sync.UnionType).getTypes() : [type]).some((member) => member.flags & TypeFlags.Undefined);
}

/**
 * Whether a call returns schema data, or a list, promise or other container of it (`loadTodo()`, `getRows()`), and not
 * a value that holds something else (`makeColumns()`'s columns). From what `carriedAt` asked of the call's type: its
 * union's members, and each reference's type arguments.
 */
export function returnsSchemaData(mod: ModuleAnalysis, call: Ast.CallExpression): boolean {
  const type = typeAt(mod, call);
  const members = type.flags & mod.host.backend.sync.TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
  return members.some((member) => mod.facts.direct(member).length > 0 ||
    (member.isTypeReference() && mod.facts.typeArguments(member).some((argument) => mod.facts.direct(argument).length > 0)));
}

/**
 * What a tagged template evaluates to: what its tag returns, as a call's result (also of a generic tag within another,
 * `tag\`${generic\`${todo}\`}\``): each function the tag may be, given the strings and then each substitution. A tag the
 * compiler cannot follow to its functions returns what it cannot trace.
 */
export function resolveTagged(mod: ModuleAnalysis, node: Ast.TaggedTemplateExpression): Value {
  const found = functionsCalled(mod, node.tag);
  if (!found.unknown && !found.params.length && found.fns.length) {
    const results = found.fns.map((fn) => callResult(mod, node, implementationOf(mod, fn) ?? fn));
    if (results.every((result) => !!result)) return mergeLost(mod, results);
  }
  if (!carriedAt(mod, node).length && !typeHolds(mod, typeAt(mod, node))) return EMPTY;
  return {
    targets: EMPTY.targets,
    why: `it is what the tag "${shortText(mod, node.tag)}" returns, and the compiler follows what a tag returns only where it names its functions ` +
      '(a function, a const, a property of a const object). Call it by its name, or read the fields before the tag',
  };
}

/** A call's arguments; a tagged template's are its strings, then each substitution. */
export function writtenArguments(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.TaggedTemplateExpression): readonly Ast.Node[] {
  if (call.kind !== mod.kind.TaggedTemplateExpression) return call.arguments;
  const template = call.template;
  const spans = template.kind === mod.kind.TemplateExpression ? template.templateSpans.map((span) => span.expression) : [];
  return [template, ...spans];
}

/** What a call runs, as written: its callee, or a tagged template's tag. */
export function calleeOf(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.TaggedTemplateExpression): Ast.Node {
  return call.kind === mod.kind.TaggedTemplateExpression ? call.tag : call.expression;
}

/** (`args`: what `fn`'s parameters get, where the call does not pass them as written: a call of what .bind() made.) */
export function fromReturned(mod: ModuleAnalysis, 
  returned: Returned,
  call: Ast.CallExpression | Ast.TaggedTemplateExpression,
  fn: FnNode,
  path: readonly string[],
  args?: readonly Ast.Node[],
): Value {
  switch (returned.kind) {
    case 'opaque':
      return returned.lost ? { targets: EMPTY.targets, why: returned.why, lost: returned.lost } : { targets: EMPTY.targets, why: returned.why };
    case 'query': {
      // (A tag named where it is used gets its consumer fragment as a call by name does.)
      const consumer = consumerFragment(mod, call, fn, path, returned.on, returned.split);
      if (consumer && returned.whole) mod.wholeResults.add(consumer);
      if (consumer) return { targets: [{ set: consumer.set, root: consumer }] };
      const name = functionName(mod, fn);
      const elsewhere = calleeMember(mod, calleeOf(mod, call)) && fn.getSourceFile() !== mod.sourceFile;
      if (name === undefined) {
        return {
          targets: EMPTY.targets,
          why: `"${shortText(mod, calleeOf(mod, call))}" may run a function without a name (${mod.host.position(fn)}), which returns data of its own query, and only calls ` +
            'the compiler can follow to it get their reads added to that query: keep the function in a const (const read = () => ...) and call it by that name (read())',
        };
      }
      return {
        targets: EMPTY.targets,
        why: `"${textOf(mod, calleeOf(mod, call))}" may run "${name}" (or any function of its type), which returns data of its own query, and only calls the compiler can follow ` +
          `to it get their reads added to that query: ${elsewhere ? `export "${name}" by itself and call it by its name (${name}(...)), not as a property of an object of another module`
            : `call it by name (${name}(...)), through a const, a property of a const object, or a conditional`}`,
      };
    }
    case 'function': {
      const result = lazyValue(() => mergeLost(mod, returned.returns.map((item) => fromReturned(mod, item, call, fn, [...path, CALLED], args))));
      return { targets: EMPTY.targets, result };
    }
    case 'object': {
      const lazy = new Map<string, Lazy<Value>>();
      let computed: ComputedMember[] | undefined;
      for (const [name, members] of returned.members) {
        const get = lazyValue(() => mergeLost(mod, members.map((member) => fromReturned(mod, member, call, fn, [...path, name], args))));
        if (name === COMPUTED) computed = [{ get }];
        else lazy.set(name, get);
      }
      if (returned.from) return writtenOnto(mod, slotValue(mod, { kind: 'slot', ...returned.from, steps: [] }, call, fn, args), lazy, computed, call);
      return returned.list ? { targets: EMPTY.targets, lazy, computed, page: true } : { targets: EMPTY.targets, lazy, computed };
    }
    case 'slot': {
      const value = slotValue(mod, returned, call, fn, args);
      const { over } = returned;
      if (!over) return value;
      // The fields the function writes itself are not those of what the call passes.
      const without = <T>(members: ReadonlyMap<string, T> | undefined) => members && new Map([...members].filter(([name]) => !over.includes(name)));
      return { ...value, targets: value.targets.map((target) => ({ ...target, over: new Set([...target.over ?? [], ...over]) })), members: without(value.members), lazy: without(value.lazy) };
    }
  }
}

/** What a call passes, with the members a function writes onto a copy of it (`({ ...props, wide: true })`). */
function writtenOnto(mod: ModuleAnalysis, base: Value, written: ReadonlyMap<string, Lazy<Value>>, computed: readonly ComputedMember[] | undefined, call: Ast.Node): Value {
  const made = base.members || base.lazy;
  // Lost as a whole: so is what is read of the copy.
  if (base.why && !base.targets.length && !base.param && !made) return base;
  const members = base.members && new Map([...base.members].filter(([name]) => !written.has(name)));
  const lazy = new Map([...base.lazy ?? [], ...written]);
  const all = [...base.computed ?? [], ...computed ?? []];
  const over = new Set([...written.keys()].filter((name) => mod.schema.isFieldName(name)));
  const targets = !over.size || mod.facts.isList(withoutNullish(mod, typeAt(mod, call))) ? base.targets : base.targets.map((target) => ({ ...target, over: new Set([...target.over ?? [], ...over]) }));
  return {
    targets: withWritten(mod, targets, members, lazy, all), members, lazy, computed: all.length ? all : undefined,
    param: base.param, after: base.param && new Set([...base.after ?? [], ...written.keys()]),
    // (Anything else it is, a feed, data the compiler cannot trace: spread, its members are not known.)
    open: !!base.open || !!base.feed || !!base.page || (!base.targets.length && !base.param && !made),
  };
}

/** What a call passes at the place a function returns (see `Returned`), and the fields it reads from there. */
function slotValue(mod: ModuleAnalysis, returned: Returned & { kind: 'slot' }, call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode, args?: readonly Ast.Node[]): Value {
  const value = passedValue(mod, returned, call, fn, args);
  return returned.late ? lateValue(mod, value) : value;
}

/** A value, and all it holds, as an earlier render may have had it (see `Target.late`). */
function lateValue(mod: ModuleAnalysis, value: Value): Value {
  const lazy = new Map<string, Lazy<Value>>();
  for (const [name, nodes] of value.members ?? []) lazy.set(name, lazyValue(() => lateValue(mod, union(mod, nodes))));
  for (const [name, get] of value.lazy ?? []) lazy.set(name, lazyValue(() => lateValue(mod, get())));
  const { result } = value;
  return {
    ...value,
    targets: lateTargets(value.targets),
    ...(lazy.size ? { members: undefined, lazy } : {}),
    ...(result ? { result: lazyValue(() => lateValue(mod, result())) } : {}),
  };
}

function passedValue(mod: ModuleAnalysis, returned: Returned & { kind: 'slot' }, call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode, args?: readonly Ast.Node[]): Value {
  const placed = placedArguments(mod, args ?? writtenArguments(mod, call));
  // (After a spread the compiler cannot read, that spread: which argument is where is not known.)
  const arg = placed[returned.index] ?? (placed.at(-1)?.kind === mod.kind.SpreadElement ? placed.at(-1) : undefined);
  // Not passed, where the parameter is then undefined or a default that holds no object (`defaultValue = undefined`).
  const parameter = fn.parameters[returned.index];
  if (!arg && parameter && !parameter.dotDotDotToken && (!parameter.initializer || primitiveOnly(mod, parameter.initializer) ||
      skipOuter(mod, parameter.initializer).kind === mod.kind.Identifier && (skipOuter(mod, parameter.initializer) as Ast.Identifier).text === 'undefined') &&
      returned.path[0] !== CALLED) return EMPTY;
  if (!arg || arg.kind === mod.kind.SpreadElement) {
    return {
      targets: EMPTY.targets,
      why: `"${textOf(mod, calleeOf(mod, call))}" returns what is passed as its argument ${returned.index + 1}, and this call does not pass it`,
    };
  }
  let value: Value;
  let segments = returned.path;
  if (segments[0] === CALLED) {
    // What the function passed there returns, written in place or declared in this module (a function out of sight
    // that returns data is said by `returnSources`, naming it).
    const sources = returnSources(mod, [arg]);
    if (typeof sources === 'string') return { targets: EMPTY.targets, why: sources };
    value = union(mod, sources);
    segments = segments.slice(1);
  } else {
    value = resolve(mod, arg);
  }
  for (const segment of segments) {
    if (value.why && !value.targets.length) break;
    value = memberOf(mod, value, segment, arg, undefined);
  }
  if (!returned.steps.length) return value;
  let targets = value.targets;
  if (!targets.length) return { targets, why: value.why ?? `"${textOf(mod, arg)}" cannot be traced` };
  for (const step of returned.steps) targets = selectField(mod, targets, step.on, step.name, call, step);
  return { targets };
}

/**
 * Whether a call runs `fn` in a way its module finds the call (see
 * `Compiler.consumersOf`): by its name, through imports, or through bindings that do
 * not change (see `calledFunctions`).
 */
export function callsFunction(mod: ModuleAnalysis, call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode): boolean {
  if (same(directCallee(mod, call), fn)) return true;
  return !!calledFunctions(mod, calleeOf(mod, call))?.some((other) => same(other, fn));
}

/**
 * The functions a callee runs, followed through bindings that cannot change: a `const`
 * initialized with one (`const useData = useViewer`), a property of a `const` object
 * literal the module does not write (`const hooks = { useViewer }`, `hooks.useViewer`),
 * the function `useCallback` or `useMemo` keeps, and both branches of a conditional. Undefined when any of them cannot be followed.
 * Only syntax the hook's module follows back from the function is accepted, so both
 * agree on which calls read its data.
 */
export function calledFunctions(mod: ModuleAnalysis, expression: Ast.Node, depth = 0): FnNode[] | undefined {
  if (depth > 6) return undefined;
  const k = mod.kind;
  const node = skipOuter(mod, expression);
  if (isFunctionLiteral(mod, node)) return [node];
  // (`ready ? () => q.user : undefined`: a call of it runs the one function, or none.)
  if (depth && isNullish(mod, node)) return [];
  if (node.kind === k.ConditionalExpression) {
    const conditional = node as Ast.ConditionalExpression;
    const whenTrue = calledFunctions(mod, conditional.whenTrue, depth + 1);
    const whenFalse = whenTrue && calledFunctions(mod, conditional.whenFalse, depth + 1);
    return whenTrue && whenFalse && [...whenTrue, ...whenFalse.filter((fn) => !whenTrue.some((other) => same(other, fn)))];
  }
  // `useCallback(() => q.user, [q])` is the function given to it, `useMemo(() => () => q.user, [q])` the one made there.
  if (node.kind === k.CallExpression) {
    const each = keptByHook(mod, node)?.map((kept) => calledFunctions(mod, kept, depth + 1));
    if (!each?.length || each.includes(undefined)) return undefined;
    return each.flatMap((fns) => fns!).filter((fn, index, every) => every.findIndex((other) => same(other, fn)) === index);
  }
  const fromDeclaration = (declaration: Ast.Node | undefined): FnNode[] | undefined => {
    if (!declaration) return undefined;
    if (isFnNode(mod, declaration)) return declaration.body ? [declaration] : undefined;
    // `const [run] = useAction(fn)`: `run` runs `fn`.
    if (declaration.kind === k.BindingElement) {
      const action = functionFromDeclaration(mod, declaration);
      const pattern = declaration.parent?.parent;
      return action && pattern?.kind === k.VariableDeclaration && isConstName(mod, (pattern as Ast.VariableDeclaration).name) ? [action] : undefined;
    }
    if (declaration.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !variable.initializer || !isConstName(mod, variable.name)) return undefined;
    return calledFunctions(mod, variable.initializer, depth + 1);
  };
  // The `run` of a `useAction(fn)`, kept whole, destructured later or handed back by a hook (one of several, too).
  if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
    const actions = actionsOf(mod, node);
    if (actions?.length) return [...actions];
  }
  if (node.kind === k.Identifier) return fromDeclaration(declarationOf(mod, node));
  if (node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return undefined;
  const access = node as Ast.PropertyAccessExpression;
  const target = calleeTarget(mod, node, 'literal');
  if (!target) return undefined;
  const handle = target.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
  const named = handle?.resolve();
  if (named && isFnNode(mod, named)) return named.body ? [named] : undefined; // a namespace import, a method
  // A property of a constant object literal.
  const object = skipOuter(mod, access.expression);
  const declaration = object.kind === k.Identifier ? declarationOf(mod, object) : undefined;
  if (!declaration || declaration.kind !== k.VariableDeclaration) return undefined;
  const variable = declaration as Ast.VariableDeclaration;
  // (`const api = useMemo(() => ({ get: () => q.user }), [q])` holds the one literal written there.)
  const kept = variable.initializer && keptByHook(mod, variable.initializer);
  const literal = kept?.length === 1 ? skipOuter(mod, kept[0]!) : variable.initializer && skipOuter(mod, variable.initializer);
  if (variable.name.kind !== k.Identifier || !isConstName(mod, variable.name) || literal?.kind !== k.ObjectLiteralExpression) return undefined;
  let value: Ast.Node | undefined;
  for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
    // A spread after the property may replace it.
    if (property.kind === k.SpreadAssignment) value = undefined;
    else if (nameOfProperty(mod, property.name) === target.text) {
      value = property.kind === k.ShorthandPropertyAssignment ? property.name
        : property.kind === k.PropertyAssignment ? property.initializer
        : undefined;
    }
  }
  if (!value) return undefined;
  // The property is written somewhere it is visible, on an object that may be this one
  // (see `writtenAfter`): it may hold another function by the call.
  if (declaration.getSourceFile().fileName !== mod.file) return undefined;
  const roots = new Set([keyOf(declaration)]);
  // Another `const` made with its own literal holds another object.
  const otherLiteral = (receiver: Ast.Node) => {
    const node = skipOuter(mod, receiver);
    const other = node.kind === k.Identifier ? declarationOf(mod, node) : undefined;
    if (!other || other.kind !== k.VariableDeclaration || same(other, declaration)) return false;
    const { name, initializer } = other as Ast.VariableDeclaration;
    return isConstName(mod, name) && !!initializer && skipOuter(mod, initializer).kind === k.ObjectLiteralExpression;
  };
  const written = fieldSitesIn(mod, scopeNode(mod, declaration)).sites.some((site) =>
    !site.binding && overlap(mod, site.names, namedBy(mod, target.text)) !== undefined &&
    !(site.receiver && (site.path?.length ? false : otherLiteral(site.receiver))) &&
    !(site.receiver && differs(mod, site.receiver, site.path ?? [], { roots, at: site.site })));
  if (written) return undefined;
  return value.kind === k.Identifier ? fromDeclaration(declarationOf(mod, value)) : calledFunctions(mod, value, depth + 1);
}

