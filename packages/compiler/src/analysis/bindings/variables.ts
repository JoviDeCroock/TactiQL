/**
 * What a variable or a name of a pattern holds, all its writes counted.
 */
import type { FnNode, Value, Write } from '../analysis-types.ts';
import { dedupeTargets } from '../analyze-functions.ts';
import { CYCLE, EMPTY, REPORTED } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { ITEM_CALLBACKS } from '../builtins.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { lineOf } from '../resolution/lost-reads.ts';
import { isEmptyLiteral, mergeLost, resolve, saysNothingYet, union } from '../resolution/traced-values.ts';
import { resolveMember } from '../resolution/object-members.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { inGeneric, isLooseWhy, looseWhy } from '../resolution/loose-values.ts';
import { calleeMember, skipOuter, textOf } from '../syntax-helpers.ts';
import { saysNothing } from '../packages/filled-containers.ts';
import { withoutNullish } from '../callbacks/expected-types.ts';
import { primitiveOnly, typeAt } from '../checker-access.ts';
import { shortText } from '../provenance.ts';
import { heldState } from './held-state.ts';
import { heldReducer } from './reducers.ts';
import { acrossRenders, hookName } from '../returns/settled-bindings.ts';
import { isExternalCall } from '../spreads/actions.ts';
import { typeHolds } from '../returns/summaries.ts';
import { bindingMember, resolveParameter } from './parameters.ts';
import { memberOf } from '../resolution/member-types.ts';
import { keysRead, unionValues } from '../resolution/read-keys.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { isNullish } from '../contexts/context-readers.ts';

/** A binding's value together with every value it is assigned later. */
export function withWrites(mod: ModuleAnalysis, value: Value, name: Ast.Identifier, writes: readonly Write[]): Value {
  const label = name.text;
  if (value.param) {
    return { targets: EMPTY.targets, why: name.parent?.kind === mod.kind.Parameter ? `"${label}" is a parameter that is assigned to, so it does not hold what callers pass`
      : `"${label}" is set again (line ${lineOf(mod, writes[0]!.kind === 'element' ? writes[0]!.source : writes[0]!.kind === 'member' ? writes[0]!.at : writes[0]!.node)}), so it may not hold what callers pass. Give each value a const of its own` };
  }
  const targets = [...value.targets];
  // Assigned what it held before and more (`list = list.concat(todos)`): resolved again from inside that.
  let cyclic = false;
  for (const write of writes) {
    let written: Value;
    let node: Ast.Node;
    const { unknownYet } = mod;
    switch (write.kind) {
      case 'other':
        continue;
      case 'opaque':
        return {
          targets: EMPTY.targets,
          why: `"${label}" is assigned at line ${lineOf(mod, write.node)} in a way the compiler cannot follow; assign it with "${label} = value" instead`,
        };
      case 'value':
        node = write.node;
        written = resolve(mod, write.node);
        break;
      case 'element':
        node = write.source;
        written = { targets: resolve(mod, write.source).targets };
        break;
      case 'member':
        node = write.at;
        written = resolveMember(mod, write.at, write.source, write.name);
        break;
    }
    // Made of a binding nothing is known of yet (`rows = rows.map((row) => ({ ...row, text }))`): known in the next round.
    if (mod.unknownYet !== unknownYet && !written.targets.length) written = CYCLE;
    if (written !== CYCLE && !written.targets.length && (carriedAt(mod, node).length || isLooseWhy(mod, written.why))) {
      return {
        targets: EMPTY.targets,
        why: written.why ?? `"${label}" is assigned at line ${lineOf(mod, node)} a value that cannot be traced`,
      };
    }
    if (written === CYCLE) cyclic = true;
    targets.push(...written.targets);
  }
  return targets.length ? { targets: dedupeTargets(targets) } : cyclic && !value.why ? CYCLE : EMPTY;
}

export function resolveVariable(mod: ModuleAnalysis, declaration: Ast.VariableDeclaration): Value {
  if (declaration.initializer) return resolve(mod, declaration.initializer);
  // `for (const todo of todos)`
  const statement = declaration.parent?.parent;
  if (statement && statement.kind === mod.kind.ForOfStatement) {
    const list = resolve(mod, (statement as Ast.ForOfStatement).expression);
    // The pages of a feed: each page keeps the members the page function returns.
    if (list !== CYCLE && list.page) return list;
    // What is iterated is reported already (a definition passed without its name): its elements say nothing more.
    if (list !== CYCLE && list.why === REPORTED && !list.targets.length) return list;
    // Data a container gives back typed loosely (`for (const key of m.keys())` of a `Map<object, number>`): why.
    if (list !== CYCLE && !list.targets.length && isLooseWhy(mod, list.why)) return { targets: EMPTY.targets, why: list.why };
    // An item of a list a generic function is given: what its caller passes.
    if (list.param && !list.targets.length && !list.members && !list.lazy) return { targets: EMPTY.targets, param: list.param };
    return { targets: list.targets };
  }
  return EMPTY;
}

/**
 * An item (or a Map's key) an item callback of a list, Map or Set is handed (`m.forEach((value, key) => ...)`), typed so
 * that it says nothing of it (`object`, `unknown`), where the code put schema data in: what is read of it by a field's
 * name says why (see `heldLoosely`). Undefined for any other parameter.
 */
export function itemTypedLoosely(mod: ModuleAnalysis, fn: FnNode, parameter: Ast.ParameterDeclaration): Value | undefined {
  const k = mod.kind;
  let at: Ast.Node = fn;
  while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
  const call = at.parent;
  if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], at)) return undefined;
  const member = calleeMember(mod, (call as Ast.CallExpression).expression);
  if (!member?.name) return undefined;
  const reduces = member.name === 'reduce' || member.name === 'reduceRight';
  const pairs = reduces || member.name === 'sort' || member.name === 'toSorted';
  if (!pairs && !ITEM_CALLBACKS.has(member.name)) return undefined;
  const index = fn.parameters.indexOf(parameter);
  if (index !== 0 && index !== 1) return undefined;
  if (!saysNothing(mod, withoutNullish(mod, typeAt(mod, parameter)))) return undefined;
  // `reduce((last, item) => ...)`: the first is an item too where no other value is given to start with.
  if (reduces && index === 0 && (call as Ast.CallExpression).arguments.length > 1) return undefined;
  if (index === 1 && !pairs && !/^(Readonly)?(Map|Set)$/.test(withoutNullish(mod, typeAt(mod, member.receiver)).getSymbol()?.name ?? '')) return undefined;
  const held = resolve(mod, member.receiver);
  if (held === CYCLE) return undefined;
  if (!held.targets.length) return isLooseWhy(mod, held.why) ? { targets: EMPTY.targets, why: held.why } : undefined;
  const typenames = [...new Set(held.targets.map((target) => target.set.type))].join(' | ');
  return { targets: EMPTY.targets, why: looseWhy(mod, `"${shortText(mod, (call as Ast.CallExpression).expression)}" hands "${textOf(mod, parameter.name)}" ` +
    `the ${typenames} data put into "${shortText(mod, member.receiver)}" typed ${mod.checker.typeToString(typeAt(mod, parameter))}, which says nothing of ` +
    `what is read of it (type what it holds as ${typenames})`, shortText(mod, member.receiver)) };
}

export function resolveBindingElement(mod: ModuleAnalysis, element: Ast.BindingElement): Value {
  const key = `binding:${keyOf(element)}`;
  const known = mod.values.get(key);
  if (known) return known;
  const cycles = mod.cycles;
  const value = resolveBindingElementUncached(mod, element);
  // (Not while a state or a binding it depends on is worked out: what it found is incomplete, see `resolve`.)
  if (mod.cycles === cycles || (!mod.statesResolving.size && !mod.inRounds)) mod.values.set(key, value);
  return value;
}

function resolveBindingElementUncached(mod: ModuleAnalysis, element: Ast.BindingElement): Value {
  const { unknownYet } = mod;
  const value = takenApart(mod, element);
  return element.initializer && !ownParameter(mod, element, value) ? orDefault(mod, element, value, mod.unknownYet !== unknownYet) : value;
}

/** Whether a name of a parameter's pattern is one of its function's own fragments: its callers give the default (see `slotDefaults`). */
function ownParameter(mod: ModuleAnalysis, element: Ast.BindingElement, value: Value): boolean {
  let owner: Ast.Node = element;
  while (owner.kind === mod.kind.BindingElement) owner = owner.parent.parent;
  return owner.kind === mod.kind.Parameter && (!!value.param || value.targets.some(({ root }) => root.kind === 'fragment' && same(mod.fragmentFns.get(root), owner.parent)));
}

/** What a name of a pattern is given, or its default (`const { first = other } = props`): either, as `props.first ?? other`. */
function orDefault(mod: ModuleAnalysis, element: Ast.BindingElement, value: Value, pending: boolean): Value {
  const other = element.initializer!;
  if (isEmptyLiteral(mod, other) || isNullish(mod, other) || primitiveOnly(mod, other)) return value;
  const given = union(mod, [other], true);
  if (saysNothingYet(mod, given) && given !== CYCLE) return value;
  // Data that cannot be traced stays so, whatever the default is.
  const lost = value !== CYCLE && !pending && !value.targets.length && !value.members && !value.lazy && !value.param && !value.feed && !value.sealed;
  const name = element.name ?? element;
  if (lost && (value.why || carriedAt(mod, name).length || typeHolds(mod, typeAt(mod, name)))) return value;
  return mergeLost(mod, [value, given]);
}

function takenApart(mod: ModuleAnalysis, element: Ast.BindingElement): Value {
  const k = mod.kind;
  const pattern = element.parent;
  const owner = pattern.parent;
  // `const [selected, setSelected] = useState<Todo | null>(null)`: one more name for what it is given.
  // `const [state, dispatch] = useReducer(reducer, initial)`: what the first state and the reducer's returns hold.
  const held = pattern.kind === k.ArrayBindingPattern && owner.kind === k.VariableDeclaration ? heldState(mod, element) ?? heldReducer(mod, element) : undefined;
  if (held) return held;
  // The state of a `useReducer` it does not follow, holding data: what the reducer returns may be any query's, whatever
  // the first state holds (which is all the library's result would say, see `libraryResult`).
  if (pattern.kind === k.ArrayBindingPattern && owner.kind === k.VariableDeclaration && same((pattern as Ast.ArrayBindingPattern).elements[0], element) &&
      element.name?.kind === k.Identifier) {
    const made = (owner as Ast.VariableDeclaration).initializer && skipOuter(mod, (owner as Ast.VariableDeclaration).initializer!);
    if (made?.kind === k.CallExpression && hookName(mod, (made as Ast.CallExpression).expression) === 'useReducer' && isExternalCall(mod, made as Ast.CallExpression) &&
        (carriedAt(mod, element.name).length || typeHolds(mod, typeAt(mod, element.name)))) {
      return { targets: EMPTY.targets, why: acrossRenders(mod, '"useReducer"') };
    }
  }
  let source: Value;
  if (owner.kind === k.VariableDeclaration) source = resolveVariable(mod, owner as Ast.VariableDeclaration);
  else if (owner.kind === k.Parameter) source = resolveParameter(mod, owner as Ast.ParameterDeclaration);
  else if (owner.kind === k.BindingElement) source = resolveBindingElement(mod, owner as Ast.BindingElement);
  else return EMPTY;

  // Array patterns and rest elements keep reading from the same selection; the rest
  // of an object is the same object as far as reads go.
  if (pattern.kind === k.ArrayBindingPattern) {
    // A tuple kept by position (see the array literal in `resolveUncached`): the element at this one.
    const position = element.dotDotDotToken ? undefined : String((pattern as Ast.ArrayBindingPattern).elements.indexOf(element));
    if (position && !source.targets.length && (source.members?.has(position) || source.lazy?.has(position))) {
      return memberOf(mod, source, position, element.name ?? element, undefined);
    }
    // A feed in a tuple (`const [feed, remove] = useFeed(user)`), or a list of pages: each element may be it.
    if (source.page || source.feed || source.lazy?.has('pages')) return source;
    // The first items of a list a generic function is given: what its caller passes. (Not `const [held] = useState(items)`: a state.)
    const from = owner.kind === k.VariableDeclaration && (owner as Ast.VariableDeclaration).initializer;
    if (source.param && !source.targets.length && !source.members && !source.lazy && !element.initializer &&
        from && skipOuter(mod, from).kind !== k.CallExpression) return { targets: EMPTY.targets, param: source.param };
    return source.targets.length || !source.why ? { targets: source.targets } : { targets: EMPTY.targets, why: source.why };
  }
  if (element.dotDotDotToken) return source;

  const typenames = mod.facts.direct(typeAt(mod, pattern));
  const property = element.propertyName;
  if (property && property.kind === k.ComputedPropertyName && typenames.length) {
    const keys = keysRead(mod, (property as Ast.ComputedPropertyName).expression, element);
    return keys ? unionValues(mod, keys.map((key) => bindingMember(mod, element, source, typenames, key))) : EMPTY;
  }
  const name = nameOfProperty(mod, property ?? element.name);
  if (name === undefined) return EMPTY;
  if (typenames.length) return bindingMember(mod, element, source, typenames, name);
  // The pattern stands for the object it takes apart: a box a library made of schema data is read through it.
  const member = memberOf(mod, source, name, element.name ?? element, source.targets.length && !source.members && !source.lazy ? pattern : undefined);
  // `{ edges = cached }: { edges?: readonly T[] }` in a generic function: what its caller passes, or a default nothing follows.
  const other = member.param && !member.targets.length && inGeneric(mod, element) ? element.initializer : undefined;
  if (other && !isEmptyLiteral(mod, other) && !isNullish(mod, other) && !primitiveOnly(mod, other)) {
    return { targets: EMPTY.targets, why: `"${name}" may be its default, "${shortText(mod, other)}", and the compiler follows only what the caller passes. Take the default out, and pass that value where it is needed` };
  }
  return member;
}

