/**
 * Data a generic function of the project takes inside a structure of its own (`connection: { edges?: ({ node?: T | null }
 * | null)[] | null }`, Relay's `extractNodes`): where in the structure each of its type parameters stands, what the body
 * does with the data it takes out of there, and the data a call puts there.
 *
 * The structure's own fields are named by the parameter's type, which selects them where the call is. What is read of the
 * data in it goes by the type parameter, which names nothing: the walk of `checkBody` starts at each place the body
 * takes the data out. A structure used other than by reading what its type names hides such a place, so it is said.
 */
import type { FnNode, Target, Value } from '../analysis-types.ts';
import { ELEMENT } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { checkBody, type Called, type EffectRead, type Effects, type Flow, type Relations, type Unresolved } from '../generic-effects.ts';
import { FILLERS, INSERTS } from '../generic-values.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { declarationOf, prefetchTypes, primitiveOnly, typeAt } from '../checker-access.ts';
import { isCallLike, isFnNode, isFunctionLiteral, isWrapper, literalKey, skipOuter } from '../syntax-helpers.ts';
import { dedupeTargets, within } from '../analyze-functions.ts';
import { isExternalCallLike } from '../owners/callbacks-given.ts';
import { mentionsTypeParameter } from '../resolution/loose-values.ts';
import { memberOf } from '../resolution/member-types.ts';
import { resolve, union } from '../resolution/traced-values.ts';
import { compatible, returnsOf } from '../resolution/lost-reads.ts';
import { usesOf } from '../argument-sites.ts';
import { looseRelations } from './loose-uses.ts';
import { onlyFunctionCalled } from './keyed-callbacks.ts';
import { listItemTypes, typeMentions, unionMembers } from './row-types.ts';

/** Where a type parameter of a function stands in the type of what it takes: the members on the way, `[*]` for a list's items. */
export interface Place {
  readonly parameter: Sync.Type;
  readonly path: readonly string[];
}

/** What a value of the body is, by its type: one item of the data, a list of them, a structure around them, or a type no walk takes apart. */
type Part = 'item' | 'list' | 'inside' | 'other';

/** The data a call puts at the places of one type parameter: its selections, its schema types, and the type of one item. */
export interface Placed {
  readonly targets: readonly Target[];
  readonly typenames: readonly string[];
  readonly type: Sync.Type;
  /** At one of the places, data the compiler cannot trace. */
  readonly untraced: boolean;
}

const DEPTH = 6;
/** Methods of a list that hand its items to the function written there and read nothing of them. */
const LIST_METHODS = new Set(['map', 'flatMap', 'filter', 'forEach', 'find', 'findLast', 'findIndex', 'findLastIndex', 'some', 'every', 'reduce', 'reduceRight',
  'sort', 'toSorted', 'slice', 'at', 'concat', 'reverse', 'toReversed', 'values', 'entries', 'includes', 'indexOf', 'pop', 'shift', 'push', 'unshift', 'splice', 'flat']);

/** Whether a type is one item of the data: the type parameter, or it narrowed by a check (`T & {}`, `T & object`). */
function isOne(mod: ModuleAnalysis, type: Sync.Type, item: Sync.Type): boolean {
  return type.id === item.id || (!!(type.flags & mod.host.backend.sync.TypeFlags.Intersection) &&
    (type as Sync.UnionOrIntersectionType).getTypes().some((part) => part.id === item.id));
}

/** Whether a value holds nothing of its own: null, a string, `[]`, an object or a list of such values. */
export function holdsNoData(mod: ModuleAnalysis, value: Ast.Node): boolean {
  const k = mod.kind;
  const node = skipOuter(mod, value);
  if (node.kind === k.ArrayLiteralExpression) return (node as Ast.ArrayLiteralExpression).elements.every((each) => each.kind !== k.SpreadElement && holdsNoData(mod, each));
  if (node.kind === k.ObjectLiteralExpression) {
    return (node as Ast.ObjectLiteralExpression).properties.every((property) => property.kind === k.PropertyAssignment && holdsNoData(mod, (property as Ast.PropertyAssignment).initializer));
  }
  const { TypeFlags } = mod.host.backend.sync;
  const plain = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void;
  return primitiveOnly(mod, node) || unionMembers(mod, [typeAt(mod, node)]).every((each) => !!(each.flags & plain));
}

/** The places of `own` type parameters in a type, or undefined where one stands in a type no walk takes apart (a Map, a tuple, a function, `keyof T`). */
function placesIn(mod: ModuleAnalysis, type: Sync.Type, own: readonly Sync.Type[], path: readonly string[]): Place[] | undefined {
  const { TypeFlags } = mod.host.backend.sync;
  const out: Place[] = [];
  for (const member of unionMembers(mod, [type])) {
    const parameter = own.find((each) => isOne(mod, member, each));
    if (parameter) {
      out.push({ parameter, path });
      continue;
    }
    if (member.isTypeParameter()) continue;
    if (!mentionsTypeParameter(mod, member, 0)) {
      // (Made of it all the same, `T['author']`, `Pick<T, K>`; a key of it, `keyof T`, holds no data.)
      if (!(member.flags & TypeFlags.Index) && own.some((each) => typeMentions(mod, member, each.id, 0))) return undefined;
      continue;
    }
    if (path.length >= DEPTH || !(member.flags & (TypeFlags.Object | TypeFlags.Intersection)) || mod.facts.callSignaturesOf(member).length) return undefined;
    if (mod.facts.isList(member)) {
      if (mod.checker.isTupleType(member)) return undefined;
      for (const item of listItemTypes(mod, member)) {
        const found = placesIn(mod, item, own, [...path, ELEMENT]);
        if (!found) return undefined;
        out.push(...found);
      }
      continue;
    }
    if (member.getSymbol()?.declarations.some((declaration) => isExternalPath(declaration.path) || declaration.kind === mod.kind.ClassDeclaration)) return undefined;
    const properties = mod.checker.getPropertiesOfType(member);
    // (A record of the data, `Record<string, T>`: its own walk, see `valuesFlow`.)
    if (!properties.length) return undefined;
    mod.facts.prefetchPropertyTypes(properties, member);
    for (const property of properties) {
      const held = mod.facts.propertyType(member, property.name);
      const found = held ? placesIn(mod, held, own, [...path, property.name]) : [];
      if (!found) return undefined;
      out.push(...found);
    }
  }
  return out;
}

/**
 * The places a function of the project takes data at inside a structure, for its parameter at `index` (see the top of the
 * file). None where it takes the data itself or a list of it (`genericFlow`), where one stands in a type no walk takes
 * apart, and for a parameter of a function out of sight.
 */
export function structurePlaces(mod: ModuleAnalysis, fn: FnNode, index: number): readonly Place[] {
  let byIndex = mod.structurePlaces.get(fn);
  if (!byIndex) mod.structurePlaces.set(fn, (byIndex = new Map()));
  const known = byIndex.get(index);
  if (known) return known;
  const parameter = fn.parameters[index];
  let found: readonly Place[] = [];
  if (fn.body && parameter && !parameter.dotDotDotToken && fn.typeParameters?.length && !isExternalPath(fn.getSourceFile().fileName)) {
    const own = fn.typeParameters.map((declared) => typeAt(mod, declared.name));
    const all = placesIn(mod, typeAt(mod, parameter), own, []) ?? [];
    if (all.every((place) => place.path.some((step) => step !== ELEMENT))) found = all;
  }
  byIndex.set(index, found);
  return found;
}

/** The type parameters of a function that stand inside the structure it takes at `index`, as the walk of each is asked for (see `Called`). */
export function structuredFlows(mod: ModuleAnalysis, fn: FnNode, index: number): readonly { index: number; items: false; called: Called }[] {
  const places = structurePlaces(mod, fn, index);
  return (fn.typeParameters ?? []).filter((declared) => places.some((place) => place.parameter.id === typeAt(mod, declared.name).id))
    .map((declared) => ({ index, items: false, called: `inside.${declared.name.text}` }));
}

/**
 * The data `argument` puts where the function takes it inside a structure, at the places of the type parameter `name` (all,
 * when undefined); undefined where it holds none by its type.
 */
export function placedData(mod: ModuleAnalysis, fn: FnNode, index: number, argument: Ast.Node, name?: string): Placed | undefined {
  const declared = name === undefined ? undefined : fn.typeParameters?.find((each) => each.name.text === name);
  const wanted = declared && typeAt(mod, declared.name).id;
  const targets: Target[] = [];
  const typenames = new Set<string>();
  let type: Sync.Type | undefined;
  let untraced = false;
  for (const place of structurePlaces(mod, fn, index)) {
    if (wanted !== undefined && place.parameter.id !== wanted) continue;
    let value: Value = resolve(mod, argument);
    let types = unionMembers(mod, [typeAt(mod, argument)]);
    for (const step of place.path) {
      types = unionMembers(mod, types.flatMap((each) => {
        const at = step === ELEMENT ? listItemTypes(mod, each) : [mod.facts.propertyType(each, step)];
        return at.filter((found): found is Sync.Type => !!found);
      }));
      if (!types.length) break;
      if (step !== ELEMENT) value = memberOf(mod, value, step, argument, undefined);
    }
    const names = types.flatMap((each) => mod.facts.carried(each));
    if (!names.length) continue;
    type ??= types.find((each) => mod.facts.carried(each).length);
    for (const each of names) typenames.add(each);
    const found = compatible(mod, value.targets, names);
    untraced ||= !found.length;
    targets.push(...found);
  }
  return type && { untraced, targets: dedupeTargets(targets), typenames: [...typenames].sort(), type };
}

/**
 * The data a function written or named beside a structure is called with (`row` of `group(connection, (node) => ...)`
 * with `row: (node: T) => R`), for each of `sources` that is the structure in a call of a generic function of the project.
 */
export function placedAlongside(mod: ModuleAnalysis, sources: readonly Ast.Node[]): readonly Target[] {
  const out: Target[] = [];
  for (const source of sources) {
    let argument = source;
    while (argument.parent && isWrapper(mod, argument.parent)) argument = argument.parent;
    const call = argument.parent;
    if (!call || !isCallLike(mod, call) || isExternalCallLike(mod, call)) continue;
    const index = (call.arguments ?? []).findIndex((each) => same(each, argument));
    // (A callee that may be one of several, `(flag ? group : list)(...)`, names no one structure: nothing is taken from it.)
    const fn = index < 0 || call.kind !== mod.kind.CallExpression ? undefined : onlyFunctionCalled(mod, call as Ast.CallExpression);
    if (fn) out.push(...placedData(mod, fn, index, argument)?.targets ?? []);
  }
  return out;
}

/** What the values of a body are to one of its function's type parameters, by their types. */
class StructureUses {
  readonly starts: { node: Ast.Node; role: 'item' | 'list' | 'box' }[] = [];
  readonly unfollowed: Unresolved[] = [];
  readonly nested: { call: Ast.CallExpression; fn: FnNode; index: number }[] = [];
  private readonly parts = new Map<number, ReadonlySet<Part>>();
  private readonly mod: ModuleAnalysis;
  private readonly fn: FnNode;
  private readonly item: Sync.Type;
  private readonly relations: Relations;

  constructor(mod: ModuleAnalysis, fn: FnNode, item: Sync.Type, relations: Relations) {
    this.mod = mod;
    this.fn = fn;
    this.item = item;
    this.relations = relations;
    const nodes: Ast.Node[] = [];
    for (const parameter of fn.parameters) this.collect(parameter, nodes);
    if (fn.body) this.collect(fn.body, nodes);
    prefetchTypes(mod, nodes);
    for (const node of nodes) this.look(node);
  }

  /** The values written below a node: what it evaluates, and the names its patterns bind. No types, no names of members. */
  private collect(node: Ast.Node, into: Ast.Node[]): void {
    const k = this.mod.kind;
    if (node.kind >= k.FirstTypeNode && node.kind <= k.LastTypeNode) return;
    const parent = node.parent;
    if (node.kind === k.Identifier) {
      const member = (parent?.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).name === node) ||
        ((parent?.kind === k.PropertyAssignment || parent?.kind === k.MethodDeclaration || parent?.kind === k.JsxAttribute) && (parent as Ast.PropertyAssignment).name === node) ||
        (parent?.kind === k.BindingElement && (parent as Ast.BindingElement).propertyName === node) || parent?.kind === k.TypeParameter;
      if (!member) into.push(node);
      return;
    }
    if (VALUES.some((kind) => node.kind === k[kind])) into.push(node);
    node.forEachChild((child) => this.collect(child, into));
  }

  partsOf(type: Sync.Type): ReadonlySet<Part> {
    const known = this.parts.get(type.id);
    if (known) return known;
    const { mod, item } = this;
    const out = new Set<Part>();
    this.parts.set(type.id, out);
    for (const member of unionMembers(mod, [type])) {
      if (isOne(mod, member, item)) out.add('item');
      else if (mod.facts.isList(member) && !mod.checker.isTupleType(member)) {
        const items = new Set(listItemTypes(mod, member).flatMap((each) => [...this.partsOf(each)]));
        if (items.has('item')) out.add('list');
        if (items.has('inside') || items.has('list')) out.add('inside');
        if (items.has('other')) out.add('other');
      } else if (mentionsTypeParameter(mod, member, 0)) {
        const places = placesIn(mod, member, [item], []);
        if (!places) out.add('other');
        else if (places.length) out.add('inside');
      }
    }
    return out;
  }

  private holds(node: Ast.Node, ...parts: Part[]): boolean {
    const found = this.partsOf(typeAt(this.mod, node));
    return parts.some((part) => found.has(part));
  }

  private look(node: Ast.Node): void {
    const { mod } = this;
    const k = mod.kind;
    const parts = this.partsOf(typeAt(mod, node));
    this.origin(node, parts.size > 0);
    if (parts.has('inside')) this.structure(node);
    const role = parts.has('item') ? 'item' : parts.has('list') ? 'list' : undefined;
    const parent = node.parent;
    // (A type the walk tells nothing of, where the structure is read: never passed over.)
    if (!role && parts.has('other') && (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) &&
      this.holds((node as Ast.PropertyAccessExpression).expression, 'inside') && !mod.facts.callSignaturesOf(typeAt(mod, node)).length) this.fail(node, 'it reads the data as a type the compiler does not follow');
    if (!role) return;
    if (node.kind === k.Identifier) {
      // A name a pattern takes out of the structure (`({ node }) => ...`), or a callback's own (the accumulator of `reduce`).
      const element = parent?.kind === k.BindingElement && (parent as Ast.BindingElement).name === node;
      const parameter = parent?.kind === k.Parameter && (parent as Ast.ParameterDeclaration).name === node && parent.parent !== this.fn;
      if (!element && !parameter) return;
      for (const use of usesOf(mod, node as Ast.Identifier)) this.starts.push({ node: use, role: role === 'list' && (parameter || this.filled(use)) ? 'box' : role });
      return;
    }
    if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      if (this.filled(node) || (parent?.kind === k.BinaryExpression && (parent as Ast.BinaryExpression).left === node && (parent as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken)) return;
      if (this.holds((node as Ast.PropertyAccessExpression).expression, 'inside')) this.starts.push({ node, role });
      return;
    }
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      // What another function of the project takes out of the structure (`nodesOf(connection)`), and what a method of a list of them gives (`rows.at(0)`).
      if (call.arguments.some((argument) => this.holds(argument, 'inside')) && !this.relations.builtin(call)) this.starts.push({ node, role });
    }
  }

  /**
   * A value typed as the data, or a structure around it, that does not come from what the function is given
   * (`kept.get('a') as Edge<T>[]`, `edges = JSON.parse(text)`): it stands beside the data in what the function returns.
   */
  private origin(node: Ast.Node, held: boolean): void {
    const { mod } = this;
    const k = mod.kind;
    const parent = node.parent;
    const from = (value: Ast.Node | undefined) => {
      if (value && !this.holds(value, 'inside', 'item', 'list', 'other') && !holdsNoData(mod, value)) this.unfollowed.push({ at: value, why: 'it puts a value the compiler does not follow beside the data', kind: 'beside' });
    };
    if (held && (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression)) return from((node as Ast.AsExpression).expression);
    // (A default of the parameter itself is in the data only where the call passes nothing, see `besideResult`.)
    if (held && node.kind === k.Identifier && (parent?.kind === k.VariableDeclaration || parent?.kind === k.Parameter || parent?.kind === k.BindingElement) &&
      (parent as Ast.VariableDeclaration).name === node) return from((parent as Ast.VariableDeclaration).initializer);
    if (held && node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      const callee = skipOuter(mod, call.expression);
      const returns = (value: Ast.Node) => mod.facts.callSignaturesOf(typeAt(mod, value)).some((signature) => this.partsOf(mod.checker.getReturnTypeOfSignature(signature)).size > 0);
      const given = [...call.arguments, ...(callee.kind === k.PropertyAccessExpression ? [(callee as Ast.PropertyAccessExpression).expression] : [])]
        .some((value) => this.holds(value.kind === k.SpreadElement ? (value as Ast.SpreadElement).expression : value, 'inside', 'item', 'list', 'other') || returns(value));
      const declared = callee.kind === k.Identifier ? declarationOf(mod, callee) : undefined;
      if (!given && !(declared && within(declared, this.fn))) this.unfollowed.push({ at: node, why: 'it puts a value the compiler does not follow beside the data', kind: 'beside' });
      return;
    }
    if (held && node.kind === k.BinaryExpression) {
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if (operator === k.QuestionQuestionToken || operator === k.BarBarToken) for (const side of [binary.left, binary.right]) from(side);
      return;
    }
    if (parent?.kind === k.BinaryExpression && (parent as Ast.BinaryExpression).right === node && (parent as Ast.BinaryExpression).operatorToken.kind === k.EqualsToken) {
      return this.holds((parent as Ast.BinaryExpression).left, 'inside', 'item', 'list') ? from(node) : undefined;
    }
    // (What a function written in it returns by its declared type, `(): Edge<T>[] => JSON.parse(text)`.)
    const owner = parent?.kind === k.ArrowFunction && (parent as Ast.ArrowFunction).body === node ? parent as FnNode : parent?.kind === k.ReturnStatement ? this.owner(node) : undefined;
    if (owner?.type && !held && this.partsOf(mod.checker.getReturnTypeOfSignature(mod.facts.declaredSignature(owner))).size) from(node);
  }

  /** Whether a value is a container something is put into right there (`acc.rows.push(node)`). */
  private filled(node: Ast.Node): boolean {
    const k = this.mod.kind;
    const access = node.parent?.kind === k.NonNullExpression ? node.parent.parent : node.parent;
    return access?.kind === k.PropertyAccessExpression && access.parent?.kind === k.CallExpression && (access.parent as Ast.CallExpression).expression === access &&
      FILLERS.has((access as Ast.PropertyAccessExpression).name.text);
  }

  private fail(at: Ast.Node, why: string): void {
    this.unfollowed.push({ at, why, kind: 'unfollowed' });
  }

  /** The function around a node. */
  private owner(node: Ast.Node): FnNode | undefined {
    for (let up = node.parent; up; up = up.parent) if (isFnNode(this.mod, up)) return up as FnNode;
    return undefined;
  }

  /** Whether what a value reaches is something this function made (a `const` of it), not what it is given or finds outside. */
  private own(node: Ast.Node): boolean {
    const { mod, fn } = this;
    const k = mod.kind;
    let root = skipOuter(mod, node);
    while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression) root = skipOuter(mod, (root as Ast.PropertyAccessExpression).expression);
    const declared = root.kind === k.Identifier ? declarationOf(mod, root) : undefined;
    return !!declared && within(declared, fn) && !fn.parameters.some((parameter) => within(declared, parameter));
  }

  /** One use of a structure: reading what its type names is nothing to say, and anything that hides where the data goes is. */
  private structure(node: Ast.Node): void {
    const { mod } = this;
    const k = mod.kind;
    let use = node;
    while (use.parent && isWrapper(mod, use.parent)) {
      use = use.parent;
      if (!this.holds(use, 'inside')) return this.reachesData(node, use) ? this.fail(use, 'it casts the structure around the data to another type') : undefined;
    }
    const parent = use.parent;
    const kept = (at: Ast.Node | undefined) => {
      if (!at || !this.holds(at, 'inside', 'item', 'list')) this.fail(use, 'it hands the structure around the data to a place typed as something else');
    };
    if (!parent) return;
    switch (parent.kind) {
      case k.PropertyAccessExpression: {
        const call = parent.parent;
        if (call?.kind !== k.CallExpression || (call as Ast.CallExpression).expression !== parent) return;
        return this.method(call as Ast.CallExpression, (parent as Ast.PropertyAccessExpression).name.text);
      }
      case k.ElementAccessExpression: {
        const access = parent as Ast.ElementAccessExpression;
        if (access.expression !== use || literalKey(mod, access.argumentExpression) !== undefined || unionMembers(mod, [typeAt(mod, use)]).every((each) => mod.facts.isList(each))) return;
        return this.fail(access, 'it reads the structure around the data by a key');
      }
      case k.VariableDeclaration:
      case k.Parameter:
      case k.BindingElement: {
        const declared = parent as Ast.VariableDeclaration;
        if (declared.initializer !== use) return;
        return declared.name.kind === k.Identifier ? kept(declared.name) : undefined;
      }
      case k.ForOfStatement: {
        const declared = ((parent as Ast.ForOfStatement).initializer as Ast.VariableDeclarationList).declarations?.[0];
        if (!declared) return this.fail(use, 'it assigns the structure around the data to a variable declared elsewhere');
        return declared.name.kind === k.Identifier ? kept(declared.name) : undefined;
      }
      case k.ReturnStatement:
      case k.ArrowFunction: {
        const owner = parent.kind === k.ArrowFunction ? parent as FnNode : this.owner(use);
        const type = owner && !this.untyped(owner);
        return type ? undefined : this.fail(use, 'it returns the structure around the data as another type');
      }
      case k.BinaryExpression: {
        const binary = parent as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        const left = binary.left === use;
        if (operator === k.EqualsToken && !left) {
          kept(binary.left);
          if (!this.own(binary.left)) this.fail(use, 'it keeps the structure around the data in something it does not make');
          return;
        }
        if (operator === k.InKeyword && literalKey(mod, binary.left) === undefined) return this.fail(use, 'it looks for a key in the structure around the data');
        if (operator === k.BarBarToken || operator === k.QuestionQuestionToken || (operator === k.AmpersandAmpersandToken && !left) || (operator === k.CommaToken && !left)) return kept(binary);
        return;
      }
      case k.ConditionalExpression:
        return (parent as Ast.ConditionalExpression).condition === use ? undefined : kept(parent);
      case k.SpreadElement:
        return parent.parent?.kind === k.ArrayLiteralExpression ? kept(parent.parent) : this.argument(parent.parent as Ast.CallExpression, parent);
      case k.SpreadAssignment:
      case k.PropertyAssignment:
      case k.ShorthandPropertyAssignment:
        return kept(parent.parent);
      case k.ArrayLiteralExpression:
      case k.AwaitExpression:
        return kept(parent);
      case k.PrefixUnaryExpression:
      case k.TypeOfExpression:
      case k.VoidExpression:
      case k.ExpressionStatement:
      case k.IfStatement:
      case k.WhileStatement:
      case k.DoStatement:
      case k.TemplateSpan:
        return;
      case k.CallExpression:
      case k.NewExpression:
        return this.argument(parent as Ast.CallExpression, use);
    }
    this.fail(use, 'it uses the structure around the data other than by reading what its type names');
  }

  /**
   * Whether a structure cast to another type may be read there down to the data: not where the cast type, or the member read
   * of it right there (`(connection as any).totalCount`), names none of the members the data is below.
   */
  private reachesData(node: Ast.Node, cast: Ast.Node): boolean {
    const { mod, item } = this;
    const { TypeFlags } = mod.host.backend.sync;
    const type = typeAt(mod, node);
    const steps = new Set((placesIn(mod, type, [item], []) ?? []).map((place) => place.path[0]!));
    if (!steps.size || steps.has(ELEMENT)) return true;
    let outer = cast;
    while (outer.parent?.kind === mod.kind.ParenthesizedExpression || outer.parent?.kind === mod.kind.NonNullExpression) outer = outer.parent;
    const access = outer.parent;
    if (access?.kind === mod.kind.PropertyAccessExpression) return steps.has((access as Ast.PropertyAccessExpression).name.text);
    const named = unionMembers(mod, [typeAt(mod, cast)]);
    return named.some((each) => !(each.flags & TypeFlags.Object) || mod.facts.isList(each) || !mod.checker.getPropertiesOfType(each).length || [...steps].some((step) => !!mod.facts.propertySymbol(each, step)));
  }

  /** Whether a function says it returns a type that does not show the data (`: unknown`). */
  private untyped(owner: FnNode): boolean {
    const { mod } = this;
    const { TypeFlags } = mod.host.backend.sync;
    if (!owner.type) return false;
    const returned = mod.checker.getReturnTypeOfSignature(mod.facts.declaredSignature(owner));
    return !!(returned.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive)) || (returned.flags & TypeFlags.Object) !== 0 && !mentionsTypeParameter(mod, returned, 0);
  }

  /** A method of a list of structures: what its callback, written there, takes is a structure again. */
  private method(call: Ast.CallExpression, name: string): void {
    const { mod } = this;
    const k = mod.kind;
    if (!LIST_METHODS.has(name) || !this.relations.builtin(call)?.receiver) return this.fail(call, `it calls "${name}" of the structure around the data`);
    for (const argument of call.arguments) {
      const value = skipOuter(mod, argument);
      if (isFunctionLiteral(mod, value)) {
        // (A parameter the code types otherwise, `(edge: any) =>`, hides what is read of it.)
        const hidden = (value as Ast.ArrowFunction).parameters.find((parameter) => parameter.type && parameter.name.kind === k.Identifier && !this.told(parameter.name));
        if (hidden) return this.fail(hidden, 'it types the structure around the data as something else');
      } else if (value.kind === k.Identifier && !this.relations.builtinValue(value, 'Boolean') && mod.facts.callSignaturesOf(typeAt(mod, value)).length) {
        return this.fail(argument, `it hands the structure around the data to "${(value as Ast.Identifier).text}"`);
      }
    }
  }

  /** Whether a name is typed so that what it is shows: a structure or the data, or a value that holds no object (an index). */
  private told(name: Ast.Node): boolean {
    return this.holds(name, 'inside', 'item', 'list') || this.relations.holdsNothing(name);
  }

  /** A structure handed to a call. */
  private argument(call: Ast.CallExpression, use: Ast.Node): void {
    const { mod, relations } = this;
    if (!isCallLike(mod, call)) return this.fail(use, 'it uses the structure around the data other than by reading what its type names');
    const at = (call.arguments ?? []).indexOf(use as Ast.Expression);
    const builtin = relations.builtin(call);
    if (builtin) {
      if (builtin.receiver && (FILLERS.has(builtin.name) || INSERTS[builtin.name] || builtin.name === 'concat')) {
        if (this.holds(builtin.receiver, 'inside') && (builtin.name === 'concat' || this.own(builtin.receiver))) return;
      } else if (builtin.name === 'Array.isArray' || builtin.name === 'Boolean' || (builtin.receiver && (builtin.name === 'includes' || builtin.name === 'indexOf'))) return;
      else if (builtin.name === 'Array.from' && at === 0) {
        const mapper = call.arguments[1] && skipOuter(mod, call.arguments[1]);
        if (!mapper || (isFunctionLiteral(mod, mapper) && (mapper as Ast.ArrowFunction).parameters.every((parameter) => !parameter.type || parameter.name.kind !== mod.kind.Identifier || this.told(parameter.name)))) return;
      } else if (builtin.receiver && builtin.name.startsWith('reduce') && at === 1) return;
      if (looseRelations(mod, 0).handed(call) === 'quiet') return;
      return this.fail(use, `it hands the structure around the data to "${builtin.name}"`);
    }
    const fn = call.kind === mod.kind.CallExpression && at >= 0 && !call.arguments.some((argument) => argument.kind === mod.kind.SpreadElement) ? onlyFunctionCalled(mod, call) : undefined;
    if (fn && structurePlaces(mod, fn, at).length) {
      this.nested.push({ call, fn, index: at });
      return;
    }
    this.fail(use, 'it hands the structure around the data to a function the compiler does not follow');
  }
}

/** The kinds of node `StructureUses` asks the type of, besides names. */
const VALUES = ['PropertyAccessExpression', 'ElementAccessExpression', 'CallExpression', 'ConditionalExpression', 'BinaryExpression', 'ArrayLiteralExpression',
  'ObjectLiteralExpression', 'AwaitExpression', 'ParenthesizedExpression', 'NonNullExpression', 'AsExpression', 'TypeAssertionExpression', 'SatisfiesExpression'] as const;

/**
 * What a function does with the data of its type parameter `name` it takes inside a structure at `index`: `checkBody` from
 * each place it takes the data out, with what a function it hands the structure on to does with it. Any use of the
 * structure that hides such a place is `unfollowed`.
 */
export function structuredEffects(mod: ModuleAnalysis, fn: FnNode, index: number, name: string, depth: number,
  relations: (isItem: (node: Ast.Node) => boolean) => Relations, grew: (height: number) => void): Effects {
  const declared = fn.typeParameters!.find((each) => each.name.text === name)!;
  const item = typeAt(mod, declared.name);
  const asked = relations((node) => unionMembers(mod, [typeAt(mod, node)]).some((each) => isOne(mod, each, item)));
  const uses = new StructureUses(mod, fn, item, asked);
  const flow: Flow = { index, items: false, starts: uses.starts };
  const walked = checkBody(fn, asked, flow);
  const reads: EffectRead[] = [...walked.reads];
  const unresolved: Unresolved[] = [...walked.unresolved, ...uses.unfollowed];
  for (const { call, fn: inner, index: at } of uses.nested) {
    for (const each of structuredFlows(mod, inner, at)) {
      const effects = inner.getSourceFile().fileName === mod.file ? mod.genericEffects(inner, at, false, depth + 1, each.called) : mod.host.genericEffectsFor(inner, at, false, depth + 1, each.called);
      if (!effects || effects.reads.some((read) => read.path.some((step) => !('names' in step))) || effects.unresolved.some((other) => other.parameter !== undefined)) {
        unresolved.push({ at: call, why: 'it hands the structure around the data to a function the compiler does not follow', kind: 'unfollowed' });
        continue;
      }
      grew((effects.height ?? 0) + 1);
      reads.push(...effects.reads);
      unresolved.push(...effects.unresolved);
    }
  }
  // What it returns is followed where the call's result is read, by its type: one that does not show the data hides it.
  const { TypeFlags } = mod.host.backend.sync;
  const returned = walked.transfers.length ? mod.checker.getReturnTypeOfSignature(mod.facts.declaredSignature(fn)) : undefined;
  if (returned && (returned.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.NonPrimitive)) && returnsOf(mod, fn).length) {
    unresolved.push({ at: walked.transfers[0]!, why: 'it returns the data as a type that does not show it', kind: 'unfollowed' });
  }
  return { ...walked, reads, unresolved };
}

/** What a function handed beside values (`sources`) of a call may be given of them: what they hold, and the data in the structures among them. */
export function rowsOf(mod: ModuleAnalysis, sources: readonly Ast.Node[], others: readonly Ast.Node[] = []): Value {
  const value = union(mod, [...sources, ...others]);
  const placed = placedAlongside(mod, sources);
  return placed.length ? { ...value, targets: dedupeTargets([...value.targets, ...placed]) } : value;
}
