/**
 * What is put into a container and taken out of it again: elements, containers in containers, containers handed on,
 * and writes under a name.
 */
import type { FnNode } from '../analysis-types.ts';
import { CYCLE } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { NEW_LISTS, FILLERS, isExternalPath, ITEM_CALLBACKS, ONE_ITEM, RETURNS_RECEIVER, SAME_ITEMS } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, isFunctionBoundary, isFunctionLiteral, isWrapper, skipOuter, textOf } from '../syntax-helpers.ts';
import { shortText } from '../provenance.ts';
import { lineOf } from '../resolution/lost-reads.ts';
import { declarationOf, typeAt, withoutNullishType } from '../checker-access.ts';
import { calleeBodies } from '../fragment-arguments.ts';
import { isAssignment } from './assignments.ts';
import { placesWritten, valuesPut } from '../written-places.ts';
import { valuesOf } from './fill-names.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { heldTypenames } from '../resolution/loose-values.ts';
import { functionName, nameOfProperty } from '../module-syntax.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { fillsOf } from './list-fills.ts';
import { isEmptyLiteral, resolve } from '../resolution/traced-values.ts';
import { entryOf } from '../owners/entries.ts';
import { mayBeKey } from '../places/passed-arguments.ts';

/** A call given a value of a name, and which argument it is (see `handedTo`). */
export interface HandedCall {
  call: Ast.CallExpression;
  index: number;
}

/**
 * What to write instead of handing a container on: a callback written where its lists
 * are handed to it (`m.forEach((list) => list.push(todo))`), or the fill where it is read,
 * in the form its kind takes (`m.set(key, todo)`, `rec[key] = todo`).
 */
export function fillAdvice(mod: ModuleAnalysis, name: Ast.Node, label: string, escape: Ast.Node): string {
  const k = mod.kind;
  if (escape.kind === k.CallExpression) {
    const callee = skipOuter(mod, (escape as Ast.CallExpression).expression);
    const callback = (escape as Ast.CallExpression).arguments.find((arg) => !isFunctionLiteral(mod, skipOuter(mod, arg)) &&
      mod.checker.getSignaturesOfType(typeAt(mod, arg), mod.host.backend.sync.SignatureKind.Call).length > 0);
    if (callee.kind === k.PropertyAccessExpression && callback) {
      return `"${textOf(mod, callback)}" is given its lists, and what it puts into them is not followed: write the function there, ` +
        `${textOf(mod, callee)}((list) => list.push(todo)), or call it with each list and what to put in, ${textOf(mod, callback)}(list, todo), when it is a function of this module that puts in only what it is given`;
    }
  }
  const type = withoutNullishType(mod, typeAt(mod, name));
  const kind = type.getSymbol()?.name ?? '';
  const { IndexKind } = mod.host.backend.sync;
  const held = /Map$/.test(kind) ? mod.facts.typeArguments(type)[1]
    : isRecordType(mod, type) ? mod.checker.getIndexTypeOfType(type, IndexKind.String) ?? mod.checker.getIndexTypeOfType(type, IndexKind.Number) : undefined;
  const lists = !!held && mod.facts.isList(withoutNullishType(mod, held));
  const form = /Map$/.test(kind) ? (lists ? `${label}.set(key, [...(${label}.get(key) ?? []), todo])` : `${label}.set(key, todo)`)
    : /Set$/.test(kind) ? `${label}.add(todo)`
    : isRecordType(mod, type) ? (lists ? `(${label}[key] ??= []).push(todo)` : `${label}[key] = todo`)
    : `${label}.push(todo)`;
  return `Fill it where it is read (${form}), and pass on what is read of it, or fill it in a function of this module given what it puts in (fill(${label}, todo))`;
}

/**
 * The expression standing for a list kept in a container (`m.get(key)`, `rec[key]`), past
 * what makes one when it is missing (`rec[key] ??= []`, `m.get(key) ?? []`,
 * `rec[key] ?? (rec[key] = [])`). Undefined when the container is not read by key, or the
 * element is assigned (`rec[key] = list`, a put of its own).
 */
export function elementOfContainer(mod: ModuleAnalysis, container: Ast.Node, unwrap: (node: Ast.Node) => Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  const parent = container.parent;
  let element: Ast.Node | undefined;
  // (Not a method by its name: `rows['push'](todo)`.)
  if (parent?.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, container)) {
    const callee = unwrap(parent);
    if (callee.parent?.kind !== k.CallExpression || !same((callee.parent as Ast.CallExpression).expression, callee)) element = parent;
  }
  else if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, container) &&
      (parent as Ast.PropertyAccessExpression).name.text === 'get' && parent.parent?.kind === k.CallExpression &&
      same((parent.parent as Ast.CallExpression).expression, parent)) element = parent.parent;
  // A record's list under a name (`rec.own.push(todo)`, `(rec.own ??= []).push(todo)`).
  else if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, container) &&
      !(parent.parent?.kind === k.CallExpression && same((parent.parent as Ast.CallExpression).expression, parent)) &&
      isRecordType(mod, typeAt(mod, container)) && isContainerType(mod, typeAt(mod, parent))) element = parent;
  if (!element) return undefined;
  let at = unwrap(element);
  for (;;) {
    const up = at.parent;
    if (!up || up.kind !== k.BinaryExpression || !same((up as Ast.BinaryExpression).left, at)) return at;
    const operator = (up as Ast.BinaryExpression).operatorToken.kind;
    if (operator === k.EqualsToken) return undefined;
    if (![k.QuestionQuestionToken, k.BarBarToken, k.QuestionQuestionEqualsToken, k.BarBarEqualsToken].includes(operator)) return at;
    at = unwrap(up);
  }
}

/**
 * The lists a container hands out where they may be filled (`for (const list of
 * m.values())`, `m.forEach((list) => ...)`, `Object.values(rec)`, `const [first] =
 * lists`): the bindings or expressions that are its lists, which are followed as it is.
 * Only items that are lists or collections themselves; a list of todos hands out
 * todos, which nothing fills. Undefined when `node` is not used this way.
 */
export function takenOut(mod: ModuleAnalysis, node: Ast.Node, unwrap: (node: Ast.Node) => Ast.Node): Ast.Node[] | undefined {
  const k = mod.kind;
  const parent = node.parent;
  if (!parent) return undefined;
  const iterable = (expression: Ast.Node) => (holdsContainers(mod, typeAt(mod, expression)) ? [expression] : []);
  const item = (expression: Ast.Node) => (isContainerType(mod, typeAt(mod, expression)) ? [expression] : []);
  const bound = (name: Ast.Node) => (name.kind !== k.Identifier || isContainerType(mod, typeAt(mod, name)) ? [name] : []);
  // A function named elsewhere (`lists.forEach(fill)`) is not followed: it is where they may be filled.
  const parameter = (callback: Ast.Node | undefined, index: number, at: Ast.Node): Ast.Node[] => {
    const fn = callback && skipOuter(mod, callback);
    if (!fn || !isFunctionLiteral(mod, fn)) return iterable(node).length ? [at] : [];
    const declared = fn.parameters[index];
    return declared ? bound(declared.name) : [];
  };
  if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, node)) {
    const call = parent.parent;
    if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, parent)) return undefined;
    const method = (parent as Ast.PropertyAccessExpression).name.text;
    const args = (call as Ast.CallExpression).arguments;
    const result = unwrap(call);
    const out: Ast.Node[] = [];
    if (ITEM_CALLBACKS.has(method)) out.push(...parameter(args[0], 0, call));
    else if (method === 'reduce' || method === 'reduceRight') out.push(...parameter(args[0], 1, call));
    if (SAME_ITEMS.has(method)) out.push(...iterable(result));
    if (ONE_ITEM.has(method)) out.push(...item(result));
    return ITEM_CALLBACKS.has(method) || SAME_ITEMS.has(method) || ONE_ITEM.has(method) || method === 'reduce' || method === 'reduceRight' ? out : undefined;
  }
  // `Object.values(rec)`, `Object.entries(rec)`, `Array.from(m)`, `Array.from(m, ([key, list]) => ...)`.
  if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node)) {
    const callee = textOf(mod, skipOuter(mod, (parent as Ast.CallExpression).expression));
    if (callee === 'Object.values' || callee === 'Object.entries' || (callee === 'Array.from' && (parent as Ast.CallExpression).arguments.length === 1)) {
      return iterable(unwrap(parent));
    }
    if (callee === 'Array.from') return parameter((parent as Ast.CallExpression).arguments[1], 0, parent);
    return undefined;
  }
  // `for (const list of lists)`, `for (const [key, list] of m)`.
  if (parent.kind === k.ForOfStatement && same((parent as Ast.ForOfStatement).expression, node)) {
    const initializer = (parent as Ast.ForOfStatement).initializer;
    if (initializer.kind === k.VariableDeclarationList) {
      const declared = (initializer as Ast.VariableDeclarationList).declarations[0];
      return declared ? bound(declared.name) : [];
    }
    return iterable(node).length ? [initializer] : [];
  }
  // `[...m.values()]`.
  if (parent.kind === k.SpreadElement && parent.parent?.kind === k.ArrayLiteralExpression) return iterable(unwrap(parent.parent));
  // `const [first] = lists`, `const { open } = rec`.
  if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, node) &&
      ((parent as Ast.VariableDeclaration).name.kind === k.ArrayBindingPattern || (parent as Ast.VariableDeclaration).name.kind === k.ObjectBindingPattern)) {
    return [(parent as Ast.VariableDeclaration).name];
  }
  return undefined;
}

/** Whether values of a type are lists or collections the code can put into: an array, a `Map`, a `Set`, a record, or a tuple holding one. */
export function isContainerType(mod: ModuleAnalysis, type: Sync.Type, depth = 0): boolean {
  const { TypeFlags, SignatureKind } = mod.host.backend.sync;
  const base = withoutNullishType(mod, type);
  if (base.flags & TypeFlags.Union) return (base as Sync.UnionOrIntersectionType).getTypes().some((member) => isContainerType(mod, member, depth));
  if (!(base.flags & TypeFlags.Object)) return false;
  if (mod.facts.isArray(base)) return true;
  if (mod.checker.isTupleType(base)) return depth < 3 && mod.facts.typeArguments(base).some((arg) => isContainerType(mod, arg, depth + 1));
  if (/^(Readonly)?(Weak)?(Map|Set)$/.test(base.getSymbol()?.name ?? '')) return true;
  if (mod.facts.direct(base).length || mod.checker.getSignaturesOfType(base, SignatureKind.Call).length) return false;
  return mod.checker.getIndexInfosOfType(base).length > 0;
}

/** Whether values of a type are records keyed by strings or numbers (`Record<string, Todo[]>`), not lists, collections or schema objects. */
export function isRecordType(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const base = withoutNullishType(mod, type);
  return !!(base.flags & TypeFlags.Object) && !mod.facts.isArray(base) && !mod.checker.isTupleType(base) &&
    !/^(Readonly)?(Weak)?(Map|Set)$/.test(base.getSymbol()?.name ?? '') && isContainerType(mod, base);
}

/** Whether a list, collection, record or iterator holds lists or collections (see `isContainerType`). */
export function holdsContainers(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const { TypeFlags, IndexKind } = mod.host.backend.sync;
  const base = withoutNullishType(mod, type);
  if (base.flags & TypeFlags.Union) return (base as Sync.UnionOrIntersectionType).getTypes().some((member) => holdsContainers(mod, member));
  if (!(base.flags & TypeFlags.Object)) return false;
  if (mod.facts.isArray(base) || mod.checker.isTupleType(base) || /^(Readonly)?(Weak)?(Map|Set)$|Iterator|Iterable|Generator/.test(base.getSymbol()?.name ?? '')) {
    return mod.facts.typeArguments(base).some((arg) => isContainerType(mod, arg));
  }
  const index = mod.checker.getIndexTypeOfType(base, IndexKind.String) ?? mod.checker.getIndexTypeOfType(base, IndexKind.Number);
  return !!index && isContainerType(mod, index);
}

/**
 * The calls of the module that hand on a value of a name, something in it or a `const` that names it again (`add(rows,
 * todo)`, `add(byKind.open, todo)`, `const more = rows; add(more, todo)`). By the syntax alone.
 */
export function handedTo(mod: ModuleAnalysis, name: string): readonly HandedCall[] {
  if (!mod.callsHanding) {
    const k = mod.kind;
    const found = mod.callsHanding = new Map<string, HandedCall[]>();
    const names: { name: string; of: string }[] = [];
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.CallExpression) {
        const callee = skipOuter(mod, (node as Ast.CallExpression).expression);
        const builtin = callee.kind === k.PropertyAccessExpression && /^(Object|Array|JSON|Math|Promise|console)$/.test(textOf(mod, (callee as Ast.PropertyAccessExpression).expression));
        if (!builtin) for (const [index, argument] of (node as Ast.CallExpression).arguments.entries()) {
          const given = rootName(mod, argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument);
          if (given !== undefined) found.set(given, [...found.get(given) ?? [], { call: node as Ast.CallExpression, index }]);
        }
      } else if (node.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).name.kind === k.Identifier && (node as Ast.VariableDeclaration).initializer) {
        const of = rootName(mod, (node as Ast.VariableDeclaration).initializer!);
        if (of !== undefined) names.push({ name: ((node as Ast.VariableDeclaration).name as Ast.Identifier).text, of });
      }
      node.forEachChild(visit);
    };
    visit(mod.sourceFile);
    for (let pass = 0, grew = true; grew && pass < 4; pass++) {
      grew = false;
      for (const { name: again, of } of names) for (const each of found.get(again) ?? []) {
        if (again === of || found.get(of)?.includes(each)) continue;
        found.set(of, [...found.get(of) ?? [], each]);
        grew = true;
      }
    }
  }
  return mod.callsHanding.get(name) ?? [];
}

/** The name a value is read from (`rows`, `byKind.open!`, `m.get(key)`), by the syntax. */
function rootName(mod: ModuleAnalysis, value: Ast.Node): string | undefined {
  const k = mod.kind;
  let at = skipOuter(mod, value);
  for (;;) {
    if (at.kind === k.Identifier) return (at as Ast.Identifier).text;
    if (at.kind === k.PropertyAccessExpression || at.kind === k.ElementAccessExpression) at = skipOuter(mod, (at as Ast.PropertyAccessExpression).expression);
    else if (at.kind === k.CallExpression && calleeMember(mod, (at as Ast.CallExpression).expression)?.name === 'get') at = skipOuter(mod, (at as Ast.CallExpression).expression);
    else return undefined;
  }
}

/** Whether a function is handed a value of this name, or its member, and puts something into it (see `putsOf`). */
export function filledElsewhere(mod: ModuleAnalysis, name: string, member: string | undefined): boolean {
  const key = name + '\0' + (member ?? '');
  let answer = mod.filledByOthers.get(key);
  if (answer === undefined) {
    mod.filledByOthers.set(key, false);
    answer = handedTo(mod, name).some(({ call, index }) => calleeBodies(mod, call).some((fn) => fn.body && !fn.typeParameters?.length &&
      // (The container itself, whose member the function fills, or the member.)
      putsOf(mod, fn, index, member !== undefined && skipOuter(mod, call.arguments[index]!).kind === mod.kind.Identifier ? member : undefined).length > 0));
    mod.filledByOthers.set(key, answer);
  }
  return answer;
}

/** Something a function puts into a container it is given: the parameters it is or is made of, undefined when it is something else, and where. */
interface Put {
  readonly from: readonly number[] | undefined;
  readonly at: Ast.Node;
}

/** What one function does with a container it is given: what it puts in itself, and the calls it hands the container to. */
interface Filler {
  readonly puts: Put[];
  readonly handed: readonly { readonly call: Ast.CallExpression; readonly fn: FnNode; readonly index: number; readonly member: string | undefined }[];
  /** The parameters a value put in is (see `Put`). */
  readonly from: (value: Ast.Node) => number[] | undefined;
}

/**
 * What a function puts into the container it is given as its parameter `index`, or into its `member` (`rows.push(extra)`,
 * `rows[0] = extra`), also through the functions it hands it to, however many, and those that call each other. Its nodes
 * may be of another module: only its syntax and types are asked, nothing in it is resolved.
 */
export function putsOf(mod: ModuleAnalysis, fn: FnNode, index: number, member?: string): readonly Put[] {
  const fillers = new Map<string, Filler & { readonly at: number }>();
  const idOf = (each: FnNode, at: number, of: string | undefined) => `${keyOf(each)}:${at}:${of ?? ''}`;
  const known = new Set<string>();
  const add = (id: string, into: Put[], puts: readonly Put[], at: number): boolean => {
    let grew = false;
    for (const put of puts) {
      const key = `${id}|${put.from?.join() ?? '?'}|${keyOf(put.at)}`;
      if (known.has(key) || put.from?.every((each) => each === at)) continue;
      known.add(key);
      into.push(put);
      grew = true;
    }
    return grew;
  };
  const work = [{ fn, index, member }];
  for (let next = work.pop(); next; next = work.pop()) {
    const id = idOf(next.fn, next.index, next.member);
    if (fillers.has(id)) continue;
    const own = fillerOf(mod, next.fn, next.index, next.member);
    const filler = { ...own, at: next.index, puts: [] };
    fillers.set(id, filler);
    add(id, filler.puts, own.puts, next.index);
    work.push(...own.handed);
  }
  // What a function put in is put in by those that hand it the container: again until no call adds one.
  for (let grew = true; grew;) {
    grew = false;
    for (const [id, { puts, handed, from, at }] of fillers) {
      for (const { call, ...to } of handed) {
        for (const put of [...fillers.get(idOf(to.fn, to.index, to.member))!.puts]) {
          const passed = put.from?.map((each) => call.arguments[each]);
          const here = !passed || passed.some((each) => !each || each.kind === mod.kind.SpreadElement) ? [{ from: undefined, at: put.at }]
            : passed.map((each) => ({ from: from(each!), at: each! as Ast.Node }));
          if (add(id, puts, here, at)) grew = true;
        }
      }
    }
  }
  return fillers.get(idOf(fn, index, member))!.puts;
}

/** `putsOf` of one function alone. */
function fillerOf(mod: ModuleAnalysis, fn: FnNode, index: number, member: string | undefined): Filler {
  const k = mod.kind;
  // (One of a rest parameter's too: `fill(todo, ...lists)`.)
  const last = fn.parameters.at(-1);
  const parameter = fn.parameters[index] ?? (last?.dotDotDotToken ? last : undefined);
  if (!fn.body || !parameter || parameter.name.kind !== k.Identifier) return { puts: [], handed: [], from: () => undefined };
  // (`extra = other; rows.push(extra)`: not what the call gives.)
  const assigned = new Set<string>();
  const assignments = (node: Ast.Node): void => {
    for (const place of placesWritten(mod, node)) if (place.kind === k.Identifier) assigned.add((place as Ast.Identifier).text);
    node.forEachChild(assignments);
  };
  assignments(fn.body);
  // The parameters a value put in is (`extra`, `[extra]`, an item of `extras`), undefined for anything else that may be data.
  const from = (value: Ast.Node, deep = 0): number[] | undefined => {
    const inner = skipOuter(mod, value.kind === k.SpreadElement ? (value as Ast.SpreadElement).expression : value);
    const all = (values: readonly Ast.Node[]) => {
      const each = values.map((one) => from(one, deep + 1));
      return each.every((one) => one) ? each.flatMap((one) => one!) : undefined;
    };
    if (deep > 6) return undefined;
    if (inner.kind === k.ArrayLiteralExpression) return all((inner as Ast.ArrayLiteralExpression).elements);
    if (inner.kind === k.ConditionalExpression) return all([(inner as Ast.ConditionalExpression).whenTrue, (inner as Ast.ConditionalExpression).whenFalse]);
    if (inner.kind !== k.Identifier) return holdsSchema(mod, inner) ? undefined : [];
    if (assigned.has((inner as Ast.Identifier).text)) return undefined;
    const declaration = declarationOf(mod, inner);
    const at = fn.parameters.findIndex((each) => same(each, declaration));
    if (at >= 0) return fn.parameters[at]!.dotDotDotToken ? undefined : [at];
    const list = declaration?.parent;
    if (declaration?.kind === k.VariableDeclaration && list?.parent?.kind === k.ForOfStatement) return from((list.parent as Ast.ForOfStatement).expression, deep + 1);
    if (declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer) return from((declaration as Ast.VariableDeclaration).initializer!, deep + 1);
    if (declaration?.kind === k.Parameter && list && isFunctionLiteral(mod, list) && same(list.parameters[0], declaration) && list.parent?.kind === k.CallExpression) {
      const member = calleeMember(mod, (list.parent as Ast.CallExpression).expression);
      if (member?.name === 'forEach') return from(member.receiver, deep + 1);
    }
    return holdsSchema(mod, inner) ? undefined : [];
  };
  const wide: { names?: (node: Ast.Node) => boolean } = {};
  const puts = syntacticPuts(mod, parameter.name as Ast.Identifier, member, wide).map((at) => ({ from: from(at), at }));
  const handed: Filler['handed'][number][] = [];
  const name = (parameter.name as Ast.Identifier).text;
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      const callee = skipOuter(mod, call.expression);
      for (const [position, argument] of call.arguments.entries()) {
        // The container (also whole where its member is what is filled), or a list taken out of it.
        const given = skipOuter(mod, argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument);
        const whole = given.kind === k.Identifier && (given as Ast.Identifier).text === name && same(declarationOf(mod, given), parameter);
        if (!whole && !wide.names?.(given)) continue;
        // `Array.prototype.push.call(rows, extra)`
        const run = position === 0 ? calleeMember(mod, callee) : undefined;
        if ((run?.name === 'call' || run?.name === 'apply') && FILLERS.has(calleeMember(mod, run.receiver)?.name ?? '')) {
          puts.push(...call.arguments.slice(1).map((at) => ({ from: from(at), at: at as Ast.Node })));
          continue;
        }
        for (const inner of calleeBodies(mod, call)) handed.push({ call, fn: inner, index: position, member: whole ? member : undefined });
      }
    }
    node.forEachChild(visit);
  };
  visit(fn.body);
  return { puts, handed, from };
}

/** Whether a value carries schema data, or is an object the code makes that holds some (`{ todo, open: false }`). */
export function holdsSchema(mod: ModuleAnalysis, value: Ast.Node): boolean {
  return carriedAt(mod, value).length > 0 || heldTypenames(mod, typeAt(mod, value)).length > 0;
}

/** `helperFills` of a function of another module: the arguments it puts in, or why not. */
function foreignFills(mod: ModuleAnalysis, call: Ast.CallExpression, fn: FnNode, index: number, label: string, member: string | undefined): Ast.Node[] | string | undefined {
  if (fn.typeParameters?.length) return undefined;
  const out: Ast.Node[] = [];
  for (const { from, at } of putsOf(mod, fn, index, member)) {
    const given = from?.filter((each) => each !== index).map((each) => call.arguments[each]);
    if (!given || given.some((each) => !each || each.kind === mod.kind.SpreadElement)) {
      const name = functionName(mod, fn) ?? textOf(mod, call.expression);
      return `"${label}" is filled by "${name}" at ${mod.host.position(at)} with "${shortText(mod, at)}", which "${name}" is not given as an argument, ` +
        `so the compiler cannot tell what it is. Give "${name}" what it puts in (${name}(${label}, todo), putting in todo as it is), or fill "${label}" where it is read`;
    }
    out.push(...given as Ast.Node[]);
  }
  return out;
}

/**
 * What a function of this module puts into the container a call hands it (`addTo(groups,
 * key, todo)`), as this call passes it: the arguments it puts in. Why not, when it puts
 * in what it does not get through its parameters or hands the container on. Undefined
 * when the function is not one whose fills are followed.
 */
export function helperFills(mod: ModuleAnalysis, call: Ast.CallExpression, fn: FnNode, node: Ast.Node, label: string, typedBy?: readonly Sync.Type[], member?: string): Ast.Node[] | string | undefined {
  const k = mod.kind;
  const index = call.arguments.findIndex((arg) => same(arg, node));
  const parameter = index >= 0 ? fn.parameters[index] : undefined;
  if (!parameter || parameter.dotDotDotToken || parameter.name.kind !== k.Identifier || !fn.body || mod.helpersFilling.has(fn)) return undefined;
  if (fn.getSourceFile().fileName !== mod.file) return typedBy ? undefined : foreignFills(mod, call, fn, index, label, member);
  // A package's object (`typedBy`): what the function's parameter takes is what its type's arguments are there
  // (`addTo<T>(box: Box<T>, row: T)`); a parameter typed without them hides what goes in.
  const inner = typedBy ? mod.facts.typeArguments(withoutNullish(mod, typeAt(mod, parameter.name))) : undefined;
  if (inner && !inner.length) return `"${label}" is handed to "${functionName(mod, fn) ?? textOf(mod, call.expression)}" at line ${lineOf(mod, call)} as a "${textOf(mod, parameter.type ?? parameter.name)}", whose methods may put other data into it that the compiler does not follow. Type the parameter with what it holds (Box<Todo>), or fill "${label}" where it is read`;
  mod.helpersFilling.add(fn);
  let puts: Ast.Node[] | string | undefined;
  try {
    puts = fillsOf(mod, parameter.name as Ast.Identifier, label, member, true, inner);
  } finally {
    mod.helpersFilling.delete(fn);
  }
  if (puts === undefined) return [];
  if (typeof puts === 'string') return puts;
  const name = functionName(mod, fn) ?? textOf(mod, call.expression);
  const out: Ast.Node[] = [];
  for (const put of puts) {
    const value = resolve(mod, put.kind === k.SpreadElement ? (put as Ast.SpreadElement).expression : put);
    if (value === CYCLE) continue;
    const indexes = new Set<number>();
    let lost = !!value.why || !!value.members || !!value.lazy;
    for (const target of value.targets) {
      const root = target.root;
      const slot = root.kind === 'fragment' && mod.fragmentFns.get(root) === fn ? entryOf(mod, fn)?.slots.find((candidate) => candidate.fragment === root.name) : undefined;
      if (slot && !slot.path.length && target.set === root.set) indexes.add(slot.index);
      else lost = true;
    }
    if (value.param) {
      if (same(value.param.fn, fn) && !value.param.path.length) indexes.add(value.param.index);
      else lost = true;
    }
    for (const at of indexes) {
      const arg = call.arguments[at];
      if (at === index) continue;
      if (!arg || arg.kind === k.SpreadElement) lost = true;
      else out.push(arg);
    }
    if (lost) {
      return `"${label}" is filled by "${name}" at line ${lineOf(mod, put)} with "${shortText(mod, put)}", which "${name}" is not given as an argument, ` +
        `so the compiler cannot tell what it is. Give "${name}" what it puts in (${name}(${label}, todo), putting in todo as it is), or fill "${label}" where it is read`;
    }
  }
  return out;
}

/** Whether a value is made of a container's own lists: they are taken out of it, or held in a list or object written there (see `syntacticPuts`). */
function partOf(mod: ModuleAnalysis, inner: Ast.Node, named: (node: Ast.Node) => boolean, whole: (node: Ast.Node) => boolean): boolean {
  const k = mod.kind;
  if (inner.kind === k.ArrayLiteralExpression) return (inner as Ast.ArrayLiteralExpression).elements.some((each) => (each.kind === k.SpreadElement
    ? named((each as Ast.SpreadElement).expression) && holdsContainers(mod, typeAt(mod, (each as Ast.SpreadElement).expression)) : named(each)));
  if (inner.kind === k.ObjectLiteralExpression) return (inner as Ast.ObjectLiteralExpression).properties.some((each) =>
    (each.kind === k.PropertyAssignment && named((each as Ast.PropertyAssignment).initializer)) || (each.kind === k.ShorthandPropertyAssignment && named((each as Ast.ShorthandPropertyAssignment).name)));
  if (inner.kind === k.BinaryExpression) return named((inner as Ast.BinaryExpression).right) && !isComparison(mod, (inner as Ast.BinaryExpression).operatorToken.kind);
  if (inner.kind !== k.CallExpression) return false;
  const { expression, arguments: given } = inner as Ast.CallExpression;
  const member = calleeMember(mod, expression);
  // The same list (`rows.sort()`), or what holds its lists: `groups.values()`, `lists.filter(...)`, `Object.values(rec)`.
  if (member && named(member.receiver)) return RETURNS_RECEIVER.has(member.name ?? '') || isContainerType(mod, typeAt(mod, inner)) && holdsContainers(mod, typeAt(mod, member.receiver)) || holdsContainers(mod, typeAt(mod, inner));
  // (By the identifier: `textOf` reads this module's source, and the code may be another's.)
  const global = member && skipOuter(mod, member.receiver);
  return global?.kind === k.Identifier && /^(Object|Array)$/.test((global as Ast.Identifier).text) && given.some((each) => (named(each) || whole(each)) && holdsContainers(mod, typeAt(mod, each)));
}

function isComparison(mod: ModuleAnalysis, operator: number): boolean {
  const k = mod.kind;
  return ([k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken, k.InKeyword, k.InstanceOfKeyword] as number[]).includes(operator);
}

/** The names a node binds to lists taken out of a container (`for (const list of groups.values())`, `lists.forEach((list) => ...)`, a pattern, `at = groups.get(key)`). */
function takenFrom(mod: ModuleAnalysis, node: Ast.Node, named: (node: Ast.Node) => boolean): string[] {
  const k = mod.kind;
  const out: string[] = [];
  const bind = (name: Ast.Node | undefined, value?: Ast.Node): void => {
    if (name?.kind === k.Identifier) {
      const type = typeAt(mod, value ?? name);
      if (isContainerType(mod, type) || holdsContainers(mod, type)) out.push((name as Ast.Identifier).text);
    } else if (name?.kind === k.ArrayBindingPattern || name?.kind === k.ObjectBindingPattern) {
      for (const each of (name as Ast.ArrayBindingPattern).elements) if (each.kind === k.BindingElement) bind((each as Ast.BindingElement).name);
    }
  };
  if (node.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).initializer && named((node as Ast.VariableDeclaration).initializer!)) bind((node as Ast.VariableDeclaration).name);
  else if (node.kind === k.ForOfStatement && named((node as Ast.ForOfStatement).expression)) {
    const { initializer } = node as Ast.ForOfStatement;
    if (initializer.kind === k.VariableDeclarationList) for (const each of (initializer as Ast.VariableDeclarationList).declarations) bind(each.name);
  } else if (isAssignment(mod, node) && node.left.kind === k.Identifier && named(node.right)) bind(node.left, node.right);
  else if (node.kind === k.CallExpression) {
    const member = calleeMember(mod, (node as Ast.CallExpression).expression);
    const fn = (node as Ast.CallExpression).arguments[0] && skipOuter(mod, (node as Ast.CallExpression).arguments[0]!);
    if (fn && isFunctionLiteral(mod, fn) && member && (named(member.receiver) || (node as Ast.CallExpression).arguments.some((each) => named(each)))) {
      for (const parameter of fn.parameters) bind(parameter.name);
    }
  }
  return out;
}

/**
 * What the code in a container's scope puts into it, read from the syntax alone: the
 * arguments of `push`/`set`/... called on its name, on a `const` that names it again
 * or on either branch of a conditional, and what is assigned to an element of it. With
 * `member`, through that property of it (`acc.open.push(todo)`). A superset of what
 * `fillsOf` finds through the checker's references. `wide`: for a function whose code only
 * the syntax is asked of, also the lists taken out of it any way (`for (const list of
 * groups.values())`); it is given what tells whether a value is one of them.
 */
export function syntacticPuts(mod: ModuleAnalysis, name: Ast.Identifier, member: string | undefined, wide?: { names?: (node: Ast.Node) => boolean }): Ast.Node[] {
  const k = mod.kind;
  let scope: Ast.Node = name;
  while (scope.parent && !isFunctionBoundary(mod, scope) && scope.kind !== k.SourceFile) scope = scope.parent;
  const names = new Set([name.text]);
  /** Names of lists taken out of it (`wide`). */
  const lists = new Set<string>();
  const whole = (node: Ast.Node) => {
    const inner = skipOuter(mod, node);
    return inner.kind === k.Identifier && names.has((inner as Ast.Identifier).text);
  };
  const named = (node: Ast.Node): boolean => {
    const inner = skipOuter(mod, node);
    if (inner.kind === k.ConditionalExpression) {
      return named((inner as Ast.ConditionalExpression).whenTrue) || named((inner as Ast.ConditionalExpression).whenFalse);
    }
    // `rows ?? []`, `into = rows`, `rec[key] ??= []`, `rec[key] ?? (rec[key] = [])`.
    const values = inner.kind === k.BinaryExpression ? valuesOf(mod, inner) : undefined;
    if (values && values[0] !== inner) return values.some(named);
    if (wide && (inner.kind === k.Identifier ? lists.has((inner as Ast.Identifier).text) : partOf(mod, inner, named, whole))) return true;
    if (member) {
      // `groups[todo.done ? 'a' : 'b']`: the member, when the key may name it.
      if (inner.kind === k.ElementAccessExpression) {
        const base = skipOuter(mod, (inner as Ast.ElementAccessExpression).expression);
        return base.kind === k.Identifier && names.has((base as Ast.Identifier).text) && mayBeKey(mod, (inner as Ast.ElementAccessExpression).argumentExpression, member);
      }
      return inner.kind === k.PropertyAccessExpression && (inner as Ast.PropertyAccessExpression).name.text === member &&
        skipOuter(mod, (inner as Ast.PropertyAccessExpression).expression).kind === k.Identifier &&
        names.has((skipOuter(mod, (inner as Ast.PropertyAccessExpression).expression) as Ast.Identifier).text);
    }
    if (inner.kind === k.Identifier) return names.has((inner as Ast.Identifier).text);
    // A list kept in it (`m.get(key)!`, `rec[key] ??= []`, `rec[key] ?? (rec[key] = [])`).
    if (inner.kind === k.ElementAccessExpression || inner.kind === k.PropertyAccessExpression) return named((inner as Ast.ElementAccessExpression).expression);
    if (inner.kind === k.CallExpression) {
      const get = calleeMember(mod, (inner as Ast.CallExpression).expression);
      return get?.name === 'get' && named(get.receiver);
    }
    return false;
  };
  if (wide) wide.names = named;
  const puts: Ast.Node[] = [];
  const visit = (node: Ast.Node) => {
    if (node.kind === k.CallExpression) {
      const member = calleeMember(mod, (node as Ast.CallExpression).expression);
      if (member && FILLERS.has(member.name ?? '') && named(member.receiver)) puts.push(...(node as Ast.CallExpression).arguments);
    } else if (!member && node.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).name.kind === k.Identifier &&
        (node as Ast.VariableDeclaration).initializer && named((node as Ast.VariableDeclaration).initializer!)) {
      // `const out = list`: what is put in through `out` counts too (a later declaration is found on the next pass).
      names.add(((node as Ast.VariableDeclaration).name as Ast.Identifier).text);
    } else if (!member && isAssignment(mod, node) && named(node.right)) {
      const again = skipOuter(mod, node.left);
      if (again.kind === k.Identifier) names.add((again as Ast.Identifier).text);
    }
    // `list[0] = todo`, `[list[0]] = [todo]`, `rec.own = todo` of a record.
    for (const place of placesWritten(mod, node)) {
      if (place.kind !== k.ElementAccessExpression && place.kind !== k.PropertyAccessExpression) continue;
      const { expression } = place as Ast.PropertyAccessExpression;
      if (named(expression) && (place.kind === k.ElementAccessExpression || isRecordType(mod, typeAt(mod, expression)))) puts.push(...valuesPut(mod, place) ?? [place]);
    }
    if (wide) for (const taken of takenFrom(mod, node, named)) lists.add(taken);
    node.forEachChild(visit);
  };
  for (let pass = 0, size = 0; pass < 4 && size !== names.size + lists.size; pass++) {
    size = names.size + lists.size;
    puts.length = 0;
    visit(scope);
  }
  return puts;
}

/** The node a parenthesized or asserted expression is in, past the wrappers. */
export function skipOuterUp(mod: ModuleAnalysis, node: Ast.Node | undefined): Ast.Node {
  let up = node;
  while (up && isWrapper(mod, up)) up = up.parent;
  return up ?? mod.sourceFile;
}

/** `[]`, `{}`, `new Map()`: a container the code makes empty. */
export function isEmptyContainer(mod: ModuleAnalysis, inner: Ast.Node): boolean {
  if (inner.kind === mod.kind.NewExpression) return !(inner as Ast.NewExpression).arguments?.length && isContainer(mod, inner);
  return isEmptyLiteral(mod, inner);
}

/**
 * `[]`, `[a, b]`, `new Map(...)`, `new Set(...)`, `new Array()`, and the new list a built-in gives back (`todos.filter(...)`,
 * `Array.from(todos)`, `[...todos].sort(...)`): a list or collection the code makes.
 */
export function isContainer(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  const inner = skipOuter(mod, node);
  if (inner.kind === k.ArrayLiteralExpression) return true;
  if (inner.kind === k.CallExpression) return makesList(mod, inner as Ast.CallExpression);
  if (inner.kind === k.ConditionalExpression) {
    return isContainer(mod, (inner as Ast.ConditionalExpression).whenTrue) && isContainer(mod, (inner as Ast.ConditionalExpression).whenFalse);
  }
  // `const byId: Record<string, Todo> = {}`, filled with `byId[todo.id] = todo`.
  if (inner.kind === k.ObjectLiteralExpression) return !(inner as Ast.ObjectLiteralExpression).properties.length;
  // `m.get(key) ?? []`: the list in a container, or a new one.
  if (inner.kind === k.BinaryExpression) {
    const binary = inner as Ast.BinaryExpression;
    return (binary.operatorToken.kind === k.QuestionQuestionToken || binary.operatorToken.kind === k.BarBarToken) && isContainer(mod, binary.right);
  }
  if (inner.kind !== k.NewExpression) return false;
  const callee = skipOuter(mod, (inner as Ast.NewExpression).expression);
  if (callee.kind !== k.Identifier || !['Map', 'Set', 'WeakMap', 'WeakSet', 'Array'].includes((callee as Ast.Identifier).text)) return false;
  const declaration = declarationOf(mod, callee);
  return !declaration || isExternalPath(declaration.getSourceFile().fileName);
}

/** What a `reduce` callback puts into the lists of the object it starts from (`acc.open.push(todo)` from `{ open: [], done: [] }`). */
export function accumulatorFills(mod: ModuleAnalysis, parameter: Ast.ParameterDeclaration): Ast.Node[] | string | undefined {
  const k = mod.kind;
  const name = parameter.name;
  const call = skipOuterUp(mod, parameter.parent!.parent) as Ast.CallExpression;
  const start = skipOuter(mod, call.arguments[1]!);
  if (name.kind !== k.Identifier || start.kind !== k.ObjectLiteralExpression) return undefined;
  const out: Ast.Node[] = [];
  for (const property of (start as Ast.ObjectLiteralExpression).properties) {
    const member = property.kind === k.PropertyAssignment && isContainer(mod, (property as Ast.PropertyAssignment).initializer) ? nameOfProperty(mod, property.name) : undefined;
    const fills = member && fillsOf(mod, name as Ast.Identifier, `${(name as Ast.Identifier).text}.${member}`, member);
    if (typeof fills === 'string') return fills || undefined;
    if (fills) out.push(...fills);
  }
  return out.length ? out : undefined;
}

/** For `isContainer`: a call of a built-in that returns a list nothing else holds. */
function makesList(mod: ModuleAnalysis, call: Ast.CallExpression): boolean {
  const member = calleeMember(mod, call.expression);
  const name = member?.name;
  if (!member || !name) {
    const callee = textOf(mod, skipOuter(mod, call.expression));
    return callee === 'Array' || (callee === 'structuredClone' && !!call.arguments[0] && isContainerType(mod, typeAt(mod, call.arguments[0])));
  }
  // (Asked by name first, before the checker is.)
  if (RETURNS_RECEIVER.has(name) && name !== 'set' && name !== 'add') return isContainer(mod, member.receiver);
  const owner = textOf(mod, member.receiver);
  if (owner === 'Array') return name === 'from' || name === 'of';
  if (owner === 'Object') {
    return ['values', 'entries', 'fromEntries', 'groupBy'].includes(name) || (name === 'assign' && !!call.arguments[0] && isContainer(mod, call.arguments[0]));
  }
  if (owner === 'Map') return name === 'groupBy';
  return NEW_LISTS.has(name) && mod.facts.isArray(withoutNullishType(mod, typeAt(mod, member.receiver)));
}

