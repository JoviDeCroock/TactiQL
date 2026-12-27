/**
 * The function an entry is made of and its name, unique in the module, and the screens a component is part of.
 */
import type { Entry, Slot } from '../analysis-results.ts';
import type { BoundSite, FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { DEFINE_PAGES, DEFINE_QUERY } from '../../schema/codegen.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { type OperationIR } from '../../ir.ts';
import { graphqlName } from '../../project/module-names.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { type CallbackFn, callbackOf, callbackSite } from './callbacks-given.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { memoComparator, outermost, projectedSlots, projectionHeld } from './comparators.ts';
import { pagesOf, watchOf } from '../operations/definition-operations.ts';
import { refetchFromOf } from '../operations/pages-operations.ts';
import { reducerOf } from '../operations/reducer-calls.ts';
import { actionName } from '../spreads/actions.ts';
import { defaultName, elementName, functionName, nameOfProperty, returnedName } from '../module-syntax.ts';
import { isFnNode, isFunctionLiteral, isWrapper, qualifiedName, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { calleeText, recordSlots, unionPropWhy } from './record-slots.ts';
import { carriedAt, parameterDataType } from './parameter-types.ts';
import { prepare } from '../module/drive.ts';
import { typeHolds } from '../returns/summaries.ts';
import { declarationOf, typeAt } from '../checker-access.ts';

/** The names of types this module declares or imports from a module of the project (a relative path), by the syntax. */
export function ownTypeNames(mod: ModuleAnalysis): ReadonlySet<string> {
  if (mod.ownTypes) return mod.ownTypes;
  const k = mod.kind;
  const names = new Set<string>();
  for (const statement of mod.sourceFile.statements) {
    if (statement.kind === k.InterfaceDeclaration || statement.kind === k.TypeAliasDeclaration || statement.kind === k.ClassDeclaration) {
      const name = (statement as Ast.InterfaceDeclaration).name;
      if (name) names.add(name.text);
    }
    if (statement.kind !== k.ImportDeclaration) continue;
    const declaration = statement as Ast.ImportDeclaration;
    const from = declaration.moduleSpecifier.kind === k.StringLiteral ? (declaration.moduleSpecifier as Ast.StringLiteral).text : '';
    const bindings = declaration.importClause?.namedBindings;
    if (!from.startsWith('.') || bindings?.kind !== k.NamedImports) continue;
    for (const element of (bindings as Ast.NamedImports).elements) names.add(element.name.text);
  }
  return mod.ownTypes = names;
}

/** The fragments a function owns, one per parameter slot that receives schema data. */
export function entryOf(mod: ModuleAnalysis, fn: FnNode): Entry | undefined {
  const key = keyOf(fn);
  let entry = mod.entries.get(key);
  if (entry !== undefined) return entry ?? undefined;
  entry = null;
  mod.entries.set(key, entry);

  // An inline comparator would take the component's name and create a second fragment for the same prop.
  const argument = outermost(mod, fn);
  if (argument.parent?.kind === mod.kind.CallExpression && same((argument.parent as Ast.CallExpression).arguments[1], argument) &&
      memoComparator(mod, argument.parent as Ast.CallExpression)) return undefined;
  const callback = fn.body ? callbackOf(mod, fn) : undefined;
  if (!fn.body || pagesOf(mod, fn) || watchOf(mod, fn) || refetchFromOf(mod, fn) || (callback && !callback.bound) || reducerOf(mod, fn)) return undefined;
  const { TypeFlags } = mod.host.backend.sync;
  const slots: Slot[] = [];
  let name: string | undefined;
  let prefix: string | undefined;
  const add = (index: number, path: readonly string[], label: string, carried: readonly string[], node: Ast.Node, props?: Sync.Type) => {
    if (prefix === undefined) {
      name ??= callback?.bound ? boundName(mod, fn as CallbackFn, callback.bound) : actionName(mod, fn) ?? propertyOrdinal(mod, fn) ?? nestedOrdinal(mod, fn) ?? functionName(mod, fn) ?? returnedName(mod, fn) ?? elementName(mod, fn) ?? defaultName(mod, fn);
      if (!name) return;
      prefix = callback?.bound ? name : qualifiedName(mod, name);
    }
    const on = mod.schema.typeConditionFor(carried);
    if (!on) {
      // A prop of a union of props objects that is a schema type in one member and another in the next: what works instead.
      const members = props && unionPropWhy(mod, props, label);
      const mixed = members ? undefined : mixedParameter(mod, node);
      reportAt(mod, 'error', codes.typeCondition, node, members ? `${members}.`
        : `No GraphQL type covers ${mixed?.written ?? carried.join(' | ')}, so "${label}" cannot become a fragment.` +
          (mixed ? ` A value of ${mixed.union} is one or the other: tell which where it is read, and hand on that one.` : ''), { recipe: mixed ? 'narrow-by-type' : 'split-parameter' });
      return;
    }
    slots.push({ index, path, on, fragment: `${prefix}_${graphqlName(label)}` });
  };

  fn.parameters.forEach((parameter, index) => {
    if (parameter.dotDotDotToken) return;
    const paramName = parameter.name.kind === mod.kind.Identifier ? (parameter.name as Ast.Identifier).text : undefined;
    if (paramName === 'this') return;
    const type = parameterDataType(mod, fn, parameter);
    const relevant = TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection | TypeFlags.TypeParameter;
    if (!(type.flags & relevant)) return;
    const carried = mod.facts.carried(type);
    if (carried.length) {
      add(index, [], paramName ?? `arg${index}`, carried, parameter);
      return;
    }
    for (const slot of recordSlots(mod, type)) add(index, [slot.name], slot.name, slot.carried, parameter, type);
    const projected = projectedSlots(mod, type);
    const held = new Map<string, boolean>();
    for (const slot of projected) {
      const member = slot.path[0]!;
      if (!held.has(member)) held.set(member, projectionHeld(mod, fn, parameter, member));
      if (held.get(member)) add(index, slot.path, slot.path.join('_'), slot.carried, parameter);
    }
  });

  if (!slots.length) return undefined;
  entry = { file: mod.file, name: name!, slots };
  mod.entries.set(key, entry);
  return entry;
}

/**
 * How a parameter typed by several schema types is written (`Order | ErrorResult`), and the union or interface whose
 * values are of each of them (a mutation's result): the caller has one of those, and can tell which it is.
 */
function mixedParameter(mod: ModuleAnalysis, node: Ast.Node): { written: string; union: string } | undefined {
  let written = node.kind === mod.kind.Parameter ? (node as Ast.ParameterDeclaration).type : undefined;
  while (written?.kind === mod.kind.ParenthesizedType) written = (written as Ast.ParenthesizedTypeNode).type;
  if (written?.kind !== mod.kind.UnionType) return undefined;
  const members = (written as Ast.UnionTypeNode).types.map((member) => carriedAt(mod, member)).filter((member) => member.length);
  const union = mod.schema.mixing(members);
  return union === undefined ? undefined : { written: textOf(mod, written), union };
}

/**
 * Name of a function literal handed to a project function that calls it:
 * `<Module>_<function>_<prop or callee>`, with an ordinal when the function hands over
 * more than one under that name. Only syntax goes into it.
 */
function boundName(mod: ModuleAnalysis, fn: CallbackFn, bound: BoundSite): string {
  const bases = boundBases(mod);
  return bases.get(keyOf(fn)) ?? `${qualifiedName(mod, ownerName(mod, fn))}_${graphqlName(bound.path[0] ?? calleeText(mod, bound.node))}`;
}

/**
 * The name of a function literal or method written as a property (`{ cell: (todo) =>
 * ... }`, `{ cell(todo) { ... } }`, `cells.cell = (todo) => ...`) when another one before it in this module goes by the
 * same name: with an ordinal, `cell_2`, so the items of a list of them (`[{ cell: ... },
 * { cell: ... }]`) each own a fragment. Only syntax goes into it.
 */
function propertyOrdinal(mod: ModuleAnalysis, fn: FnNode): string | undefined {
  const k = mod.kind;
  const named = (candidate: FnNode): string | undefined => {
    if (candidate.kind === k.MethodDeclaration && candidate.parameters.length && candidate.parent?.kind === k.ObjectLiteralExpression) return functionName(mod, candidate);
    if (!isFunctionLiteral(mod, candidate) || !candidate.parameters.length) return undefined;
    let node: Ast.Node = candidate;
    while (node.parent && isWrapper(mod, node.parent)) node = node.parent;
    return node.parent?.kind === k.PropertyAssignment || node.parent?.kind === k.BinaryExpression ? functionName(mod, candidate) : undefined;
  };
  const name = named(fn);
  if (name === undefined) return undefined;
  if (!mod.propertyOrdinals) {
    mod.propertyOrdinals = new Map();
    const counts = new Map<string, number>();
    prepare(mod);
    for (const other of [...mod.functions].sort((a, b) => a.pos - b.pos)) {
      const base = named(other);
      if (base === undefined) continue;
      const ordinal = (counts.get(base) ?? 0) + 1;
      counts.set(base, ordinal);
      if (ordinal > 1) mod.propertyOrdinals.set(keyOf(other), `${base}_${ordinal}`);
    }
  }
  return mod.propertyOrdinals.get(keyOf(fn));
}

/**
 * The name of a function written inside another one (`const show = (t: Todo) => ...` of a component) where one before it in
 * this module, or one of the module itself, has the same name and gets data in a parameter written the same: with an
 * ordinal, `show_2`, so that two components may each have their `show`, and one call be given two functions in place. One a
 * factory gives back (`const show = useMemo(() => (t: Todo) => ..., [])`) goes by the factory's name (see `returnedName`).
 */
function nestedOrdinal(mod: ModuleAnalysis, fn: FnNode): string | undefined {
  if (!mod.nestedOrdinals) {
    mod.nestedOrdinals = new Map();
    const groups = new Map<string, FnNode[]>();
    const inside = (each: FnNode) => {
      for (let node = each.parent; node; node = node.parent) if (isFnNode(mod, node)) return true;
      return false;
    };
    prepare(mod);
    for (const other of [...mod.functions].sort((a, b) => Number(inside(a)) - Number(inside(b)) || a.pos - b.pos)) {
      const name = other.body && other.parameters.length && other.kind !== mod.kind.MethodDeclaration ? functionName(mod, other) ?? returnedName(mod, other) : undefined;
      if (name !== undefined) groups.set(name, [...groups.get(name) ?? [], other]);
    }
    const holds = (type: Sync.Type) => mod.facts.carried(type).length > 0 || typeHolds(mod, type);
    // The names its slots may have: a parameter's, or those of the properties of one that is no data itself (props).
    const labels = (each: FnNode) => each.parameters.flatMap((parameter) => {
      const type = parameterDataType(mod, each, parameter);
      return !holds(type) ? [] : mod.facts.carried(type).length ? [textOf(mod, parameter.name)] : mod.checker.getPropertiesOfType(type).map((property) => property.name);
    });
    for (const [name, group] of groups) {
      if (group.length < 2 || !inside(group.at(-1)!)) continue;
      const before: { labels: readonly string[]; ordinal: number }[] = [];
      for (const each of group) {
        const own = propertyOrdinal(mod, each) ? [] : labels(each);
        if (!own.length) continue;
        const ordinal = 1 + Math.max(0, ...before.filter((other) => other.labels.some((label) => own.includes(label))).map((other) => other.ordinal));
        before.push({ labels: own, ordinal });
        if (ordinal > 1 && inside(each)) mod.nestedOrdinals.set(keyOf(each), `${name}_${ordinal}`);
      }
    }
  }
  return mod.nestedOrdinals.get(keyOf(fn));
}

/** The named function a node is in, or the module. */
export function ownerName(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (!isFnNode(mod, parent)) continue;
    const name = functionName(mod, parent);
    if (name) return name;
  }
  return undefined;
}

/** `boundName` of every function literal and method of an object literal handed to a call or JSX element, in source order. */
function boundBases(mod: ModuleAnalysis): ReadonlyMap<string, string> {
  if (mod.boundNames) return mod.boundNames;
  const names = new Map<string, string>();
  const ordinals = new Map<string, number>();
  prepare(mod);
  // The methods last: a function literal keeps the name it has without them.
  const methods = mod.functions.filter((fn): fn is Ast.MethodDeclaration => fn.kind === mod.kind.MethodDeclaration);
  for (const fn of [...mod.functions.filter((fn) => isFunctionLiteral(mod, fn)), ...methods]) {
    const site = callbackSite(mod, fn);
    if (!site) continue;
    const base = `${qualifiedName(mod, ownerName(mod, fn))}_${graphqlName(site.name ?? calleeText(mod, site.node))}`;
    const ordinal = (ordinals.get(base) ?? 0) + 1;
    ordinals.set(base, ordinal);
    names.set(keyOf(fn), ordinal > 1 ? `${base}_${ordinal}` : base);
  }
  return (mod.boundNames = names);
}

/**
 * For `print --fixture` of a screen: the props the first function of this module named
 * `name` must be given (its first parameter's properties that are not optional), each with
 * its type as written and a value of that type to start from (`''`-like strings, `0`,
 * `false`, a literal's first member, `[]`, `{}` for an object of optional properties,
 * `() => {}`), undefined where there is none to write.
 */
export function propsOf(mod: ModuleAnalysis, name: string): { name: string; type: string; value?: string }[] {
  const { SymbolFlags } = mod.host.backend.sync;
  let fn: FnNode | undefined;
  const visit = (node: Ast.Node): void => {
    if (!fn && isFnNode(mod, node) && functionName(mod, node) === name) fn = node;
    if (!fn) node.forEachChild(visit);
  };
  visit(mod.sourceFile);
  const parameter = fn?.parameters[0];
  if (!parameter) return [];
  const type = mod.checker.getNonNullableType(typeAt(mod, parameter));
  const properties = mod.checker.getPropertiesOfType(type).filter((property) => !(property.flags & SymbolFlags.Optional) && property.name !== 'children' && property.name !== 'key');
  if (!properties.length || properties.length > 32) return [];
  const types = mod.facts.typesOfSymbols(properties);
  return properties.map((property, index) => {
    const value = valueOfType(mod, types[index]!, property.name);
    return { name: property.name, type: mod.checker.typeToString(types[index]!), ...(value !== undefined ? { value } : {}) };
  });
}

/** A text as a single-quoted string of TypeScript: `'Bob\'s "own"'`. */
const quoted = (text: string) => `'${JSON.stringify(text).slice(1, -1).replace(/\\"/g, '"').replace(/'/g, "\\'")}'`;

/** A value of a type, to start a test from (see `propsOf`). */
function valueOfType(mod: ModuleAnalysis, type: Sync.Type, name: string, depth = 0): string | undefined {
  const { TypeFlags, SignatureKind, SymbolFlags } = mod.host.backend.sync;
  if (depth > 4) return undefined;
  if (type.flags & TypeFlags.StringLiteral) return quoted((type as Sync.StringLiteralType).value);
  if (type.flags & TypeFlags.NumberLiteral) return String((type as Sync.NumberLiteralType).value);
  if (type.flags & TypeFlags.BooleanLiteral) return mod.checker.typeToString(type);
  if (type.flags & TypeFlags.String) return `'${name}'`;
  if (type.flags & TypeFlags.Number) return '0';
  if (type.flags & TypeFlags.Boolean) return 'false';
  if (type.flags & (TypeFlags.Null | TypeFlags.Undefined)) return mod.checker.typeToString(type);
  if (type.flags & TypeFlags.Union) {
    const members = (type as Sync.UnionOrIntersectionType).getTypes();
    const present = members.filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined)));
    for (const member of present.length ? present : members) {
      const value = valueOfType(mod, member, name, depth + 1);
      if (value !== undefined) return value;
    }
    return undefined;
  }
  if (!(type.flags & TypeFlags.Object)) return undefined;
  if (mod.checker.getSignaturesOfType(type, SignatureKind.Call).length) return '() => {}';
  if (mod.facts.isArray(type) || mod.checker.isTupleType(type)) return '[]';
  const properties = mod.checker.getPropertiesOfType(type);
  return properties.every((property) => property.flags & SymbolFlags.Optional) ? '{}' : undefined;
}

/**
 * For `print --fixture` of a screen: the operations started in the functions of this
 * module named `name`, and the functions and definitions they render or call (JSX tags,
 * callees, and what calls and elements are given: `startQuery(todo, id)`, `<Shell use={useProfile} />`), by the module and name
 * that declares them, to follow in turn. Undefined when no function has that name.
 */
export function screenOf(mod: ModuleAnalysis, name: string): { operations: OperationIR[]; references: { file: string; name: string; definition: boolean }[] } | undefined {
  const k = mod.kind;
  const fns: FnNode[] = [];
  const visit = (node: Ast.Node): void => {
    if (isFnNode(mod, node) && functionName(mod, node) === name) fns.push(node);
    node.forEachChild(visit);
  };
  visit(mod.sourceFile);
  if (!fns.length) return undefined;
  const operations = mod.operations.filter((operation) => fns.some((fn) => operation.start >= fn.pos && operation.end <= fn.end));
  const references = new Map<string, { file: string; name: string; definition: boolean }>();
  // `useMe`, or the `useMe` of `hooks.useMe` (a namespace import, an object of functions).
  const nameNode = (node: Ast.Node): Ast.Node | undefined =>
    node.kind === k.Identifier ? node : node.kind === k.PropertyAccessExpression ? (node as Ast.PropertyAccessExpression).name : undefined;
  const follow = (identifier: Ast.Node, through: readonly Ast.Node[] = []): void => {
    const declaration = declarationOf(mod, identifier);
    if (!declaration || through.includes(declaration)) return;
    // Another name of a function: `const useData = useProfile`, `{ useMe: useProfile }` read as `hooks.useMe`.
    const aliased = (value: Ast.Node): void => {
      const named = nameNode(skipOuter(mod, value));
      if (named) follow(named, [...through, declaration]);
    };
    if (declaration.kind === k.PropertyAssignment) return aliased((declaration as Ast.PropertyAssignment).initializer);
    if (declaration.kind === k.ShorthandPropertyAssignment) return aliased((declaration as Ast.ShorthandPropertyAssignment).name);
    const file = declaration.getSourceFile().fileName;
    let target: Ast.Node | undefined = declaration;
    if (declaration.kind === k.VariableDeclaration) {
      let init = (declaration as Ast.VariableDeclaration).initializer;
      while (init && isWrapper(mod, init)) init = (init as Ast.ParenthesizedExpression).expression;
      const variable = nameOfProperty(mod, (declaration as Ast.VariableDeclaration).name);
      if (!init || !variable) return;
      if (init.kind === k.CallExpression) {
        const callee = skipOuter(mod, (init as Ast.CallExpression).expression);
        const calleeName = callee.kind === k.Identifier ? (callee as Ast.Identifier).text : callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : '';
        // A definition: its operation. A wrapper (`memo(() => ...)`): the component it wraps.
        if (calleeName === DEFINE_QUERY || calleeName === DEFINE_PAGES) return void references.set(`${file}#${variable}#d`, { file, name: variable, definition: true });
        target = (init as Ast.CallExpression).arguments.find((argument) => isFnNode(mod, skipOuter(mod, argument)));
        if (target) return void references.set(`${file}#${variable}`, { file, name: variable, definition: false });
        return;
      }
      target = isFnNode(mod, init) ? init : undefined;
      if (!target) return aliased(init);
      references.set(`${file}#${variable}`, { file, name: variable, definition: false });
      return;
    }
    if (isFnNode(mod, declaration)) {
      const fnName = functionName(mod, declaration);
      if (fnName) references.set(`${file}#${fnName}`, { file, name: fnName, definition: false });
    }
  };
  /** What a call, an element or a default is given: a function by its name, also in a condition or an object written there. */
  const given = (value: Ast.Node | undefined): void => {
    const node = value && skipOuter(mod, value);
    if (!node) return;
    const named = nameNode(node);
    if (named) return follow(named);
    if (node.kind === k.ConditionalExpression) for (const arm of [(node as Ast.ConditionalExpression).whenTrue, (node as Ast.ConditionalExpression).whenFalse]) given(arm);
    else if (node.kind === k.BinaryExpression) for (const side of [(node as Ast.BinaryExpression).left, (node as Ast.BinaryExpression).right]) given(side);
    else if (node.kind === k.ObjectLiteralExpression) {
      for (const property of (node as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.PropertyAssignment) given((property as Ast.PropertyAssignment).initializer);
        else if (property.kind === k.ShorthandPropertyAssignment) given((property as Ast.ShorthandPropertyAssignment).name);
      }
    }
  };
  const walk = (node: Ast.Node): void => {
    if (node.kind === k.JsxSelfClosingElement || node.kind === k.JsxOpeningElement) {
      const tag = nameNode((node as Ast.JsxOpeningElement).tagName);
      if (tag && (tag !== (node as Ast.JsxOpeningElement).tagName || /^[A-Z]/.test((tag as Ast.Identifier).text))) follow(tag);
    } else if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      for (const each of [call.expression, ...call.arguments]) given(each);
    } else if (node.kind === k.JsxExpression || node.kind === k.JsxSpreadAttribute) {
      // `<Shell use={useProfile} />`: the element calls it, or renders it.
      given((node as Ast.JsxExpression).expression);
    } else if (node.kind === k.BindingElement || node.kind === k.Parameter) {
      // `function Shell({ use = useProfile })`
      given((node as Ast.BindingElement).initializer);
    }
    node.forEachChild(walk);
  };
  for (const fn of fns) {
    if (fn.body) walk(fn.body);
    fn.parameters.forEach(walk);
  }
  return { operations, references: [...references.values()] };
}

