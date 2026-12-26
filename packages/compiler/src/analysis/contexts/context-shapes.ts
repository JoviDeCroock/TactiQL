/**
 * Contexts that hold schema data: the context a name is, the shape of its value, and the functions that read it.
 */
import type { DataContext, Passed, Returned } from '../analysis-results.ts';
import type { FnNode, Value } from '../analysis-types.ts';
import { lazyValue } from '../analyze-functions.ts';
import { EMPTY, RENDER_HOOKS, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { graphqlName } from '../../project/module-names.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { Lazy } from '../../checker/text-reads.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isFnNode, isFunctionLiteral, qualifiedName, skipOuter, textOf } from '../syntax-helpers.ts';
import { declarationOf, typeAt, withoutNullishType } from '../checker-access.ts';
import { isConstName } from '../bindings/assignments.ts';
import { isModuleLevel } from '../operations/definition-operations.ts';
import { contextBinding, contextHook, isContextCreation } from '../ambient-values.ts';
import { isObjectish } from '../packages/any-places.ts';
import { branchName } from '../returns/consumers.ts';
import { functionName, nameOfProperty } from '../module-syntax.ts';
import { prepare } from '../module/drive.ts';
import { jsxAttributes } from '../spreads/held-values.ts';
import { hookName } from '../returns/settled-bindings.ts';
import { returnsOf } from '../resolution/lost-reads.ts';
import { functionsAlong } from '../callbacks/parameter-paths.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { typeHolds } from '../returns/summaries.ts';
import { contextFactoryWhy } from '../resolution/untraced-reasons.ts';
import { mergeLost } from '../resolution/traced-values.ts';
import { contextFragment } from './context-readers.ts';

// ---------------------------------------------------------------------------
// Schema data through context
// ---------------------------------------------------------------------------

/** The context an expression names, when it carries schema data (see `dataContextOf`). */
export function dataContext(mod: ModuleAnalysis, node: Ast.Node): DataContext | undefined {
  const name = skipOuter(mod, node);
  if (name.kind !== mod.kind.Identifier) return undefined;
  const declaration = declarationOf(mod, name);
  return declaration?.kind === mod.kind.VariableDeclaration ? dataContextOf(mod, declaration as Ast.VariableDeclaration) : undefined;
}

/**
 * A module-level `const` of the project made with `createContext()` whose value type
 * holds schema types, directly or as members of an object (`{ viewer, signOut }`).
 */
export function dataContextOf(mod: ModuleAnalysis, variable: Ast.VariableDeclaration): DataContext | undefined {
  const key = keyOf(variable);
  const known = mod.dataContexts.get(key);
  if (known !== undefined) return known ?? undefined;
  let found: DataContext | undefined;
  const initializer = variable.initializer && skipOuter(mod, variable.initializer);
  if (
    variable.name.kind === mod.kind.Identifier && isConstName(mod, variable.name) && !isExternalPath(variable.getSourceFile().fileName) &&
    isModuleLevel(mod, variable) && initializer?.kind === mod.kind.CallExpression && isContextCreation(mod, initializer)
  ) {
    const type = typeAt(mod, variable.name);
    const { ObjectFlags, TypeFlags } = mod.host.backend.sync;
    const reference = type.flags & TypeFlags.Object && (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference;
    const [value] = reference ? mod.facts.typeArguments(type) : [];
    const shape = value ? contextShape(mod, value, 0) : [];
    if (shape.length) found = { declaration: variable, name: (variable.name as Ast.Identifier).text, shape };
  }
  mod.dataContexts.set(key, found ?? null);
  return found;
}

/**
 * How a context's value holds schema data where `contextShape` does not follow it: `a
 * Map`, `a Set`, `a record keyed by strings` (`Record<string, Todo>`), a few levels down.
 */
function schemaCollection(mod: ModuleAnalysis, type: Sync.Type, depth = 0): string | undefined {
  const { TypeFlags, IndexKind } = mod.host.backend.sync;
  const base = mod.checker.getNonNullableType(type);
  if (base.flags & TypeFlags.Union) {
    for (const member of (base as Sync.UnionOrIntersectionType).getTypes()) {
      const found = schemaCollection(mod, member, depth);
      if (found) return found;
    }
    return undefined;
  }
  if (depth > 2 || !(base.flags & TypeFlags.Object) || mod.facts.direct(base).length || mod.facts.isList(base)) return undefined;
  const holds = (inner: Sync.Type) => {
    const value = mod.checker.getNonNullableType(inner);
    return mod.facts.direct(value).length > 0 || (mod.facts.isList(value) && mod.facts.carried(value).length > 0);
  };
  const name = base.getSymbol()?.name;
  if (name && /^(Readonly)?(Weak)?(Map|Set)$/.test(name)) {
    const args = mod.facts.typeArguments(base);
    if (args.some(holds)) return `a ${name.replace(/^(Readonly)?(Weak)?/, '')}`;
    return undefined;
  }
  const index = mod.checker.getIndexTypeOfType(base, IndexKind.String) ?? mod.checker.getIndexTypeOfType(base, IndexKind.Number);
  if (index && holds(index)) return 'a record keyed by strings';
  for (const property of mod.facts.mayHold(mod.checker.getPropertiesOfType(base))) {
    const member = mod.facts.propertyType(base, property.name);
    const found = member && schemaCollection(mod, member, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** Whether a type holds schema data anywhere a few levels down: in itself, a list, a union member or a property. */
export function holdsDeep(mod: ModuleAnalysis, type: Sync.Type, depth: number): boolean {
  const { TypeFlags } = mod.host.backend.sync;
  const base = withoutNullishType(mod, type);
  if (mod.facts.direct(base).length || mod.facts.carried(base).length) return true;
  if (depth >= 6) return false;
  if (base.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
    return (base as Sync.UnionOrIntersectionType).getTypes().some((member) => holdsDeep(mod, member, depth + 1));
  }
  if (!(base.flags & TypeFlags.Object) || !isObjectish(mod, base)) return false;
  const properties = mod.facts.mayHold(mod.checker.getPropertiesOfType(base));
  if (!properties.length) return false;
  return mod.facts.typesOfSymbols(properties).some((member) => holdsDeep(mod, member, depth + 1));
}

/** The members object types share, each where it holds schema data in any of them (see `contextShape`). */
function sharedShape(mod: ModuleAnalysis, types: readonly Sync.Type[], depth: number): Returned[] {
  const names = mod.facts.mayHold(mod.checker.getPropertiesOfType(types[0]!)).map((property) => property.name)
    .filter((name) => types.every((type) => mod.checker.getPropertiesOfType(type).some((property) => property.name === name)));
  if (!names.length) return [];
  const members = new Map<string, readonly Returned[]>();
  for (const name of names) {
    const shape: Returned[] = [];
    for (const type of types) {
      const member = mod.facts.propertyType(type, name);
      for (const item of member ? contextShape(mod, member, depth + 1) : []) {
        if (!shape.some((other) => JSON.stringify(other, (_, value) => (value instanceof Map ? [...value] : value)) === JSON.stringify(item, (_, value) => (value instanceof Map ? [...value] : value)))) shape.push(item);
      }
    }
    if (shape.length) members.set(name, shape);
  }
  return members.size ? [{ kind: 'object', members }] : [];
}

/** Where a context's value holds schema data: the value itself, or members of an object, a few levels down. */
function contextShape(mod: ModuleAnalysis, type: Sync.Type, depth: number): Returned[] {
  const base = mod.checker.getNonNullableType(type);
  const direct = mod.facts.direct(base);
  const typenames = direct.length ? direct : mod.facts.isList(base) ? mod.facts.carried(base) : [];
  if (typenames.length) {
    const on = mod.schema.typeConditionFor(typenames);
    return on ? [{ kind: 'query', on }] : [];
  }
  const { TypeFlags } = mod.host.backend.sync;
  // An object type, also written as an intersection (`Session & { depth: number }`) or a union of object
  // types (the members every one has), through aliases and mapped types (`Partial<>`, `Readonly<>`, `Pick<>`).
  const objects = (candidate: Sync.Type): boolean => candidate.flags & TypeFlags.Object ? true
    : candidate.flags & TypeFlags.Intersection ? (candidate as Sync.UnionOrIntersectionType).getTypes().some(objects)
    : candidate.flags & TypeFlags.Union ? (candidate as Sync.UnionOrIntersectionType).getTypes().every(objects)
    : false;
  // An object or a primitive (`{ viewer } | string`): readers narrow it before they read a member (the checker
  // sees to that), so the members are the object's; a provider of a primitive gives them nothing to read.
  const primitive = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike;
  let object = base;
  if (base.flags & TypeFlags.Union) {
    const members = (base as Sync.UnionOrIntersectionType).getTypes();
    const rest = members.filter((member) => !(member.flags & primitive));
    if (rest.length && rest.length < members.length) {
      if (rest.length > 1) return depth < 3 && rest.every(objects) ? sharedShape(mod, rest, depth) : [];
      object = rest[0]!;
    }
  }
  if (depth >= 3 || !objects(object) || mod.facts.isList(object) || !isObjectish(mod, object)) return [];
  const properties = mod.facts.mayHold(mod.checker.getPropertiesOfType(object));
  if (!properties.length) return [];
  // Some of a schema type's own fields (`Pick<Todo, 'text' | 'author'>`, `Omit<>`, `Partial<Pick<>>`, an interface that
  // extends one, with members of the app's beside them): that type's data, as `Todo` is. Taken as an object of members,
  // `text` held no data and the readers' `row.text` was followed nowhere.
  const projected = projectedFrom(mod, properties);
  if (projected) {
    const on = mod.schema.typeConditionFor([projected]);
    return on ? [{ kind: 'query', on }] : [];
  }
  const types = mod.facts.typesOfSymbols(properties);
  const members = new Map<string, readonly Returned[]>();
  properties.forEach((property, index) => {
    const shape = contextShape(mod, types[index]!, depth + 1);
    if (shape.length) members.set(property.name, shape);
  });
  return members.size ? [{ kind: 'object', members }] : [];
}

/**
 * The schema object type whose fields some of these properties are, declared in the generated module (a `Pick<>` or
 * `Omit<>` keeps the field's declaration), when they are all one type's; the others are the app's own (`extra`).
 */
export function projectedFrom(mod: ModuleAnalysis, properties: readonly Sync.Symbol[]): string | undefined {
  const k = mod.kind;
  let found: string | undefined;
  for (const property of properties) {
    const handle = property.declarations[0];
    if (!handle || handle.path !== mod.host.generatedPath) continue;
    const declaration = handle.resolve();
    if (!declaration) return undefined;
    // `interface Todo { text: string }`, or `type Todo = { text: string }`.
    let owner: Ast.Node | undefined = declaration.parent;
    if (owner?.kind === k.TypeLiteral) owner = owner.parent;
    if (owner?.kind !== k.InterfaceDeclaration && owner?.kind !== k.TypeAliasDeclaration) return undefined;
    const name = (owner as Ast.InterfaceDeclaration | Ast.TypeAliasDeclaration).name.text;
    if (!mod.schema.isComposite(name) || (found !== undefined && found !== name)) return undefined;
    found = name;
  }
  return found;
}

/**
 * The expression naming the context a node reads, by syntax: `useContext(Ctx)`,
 * `use(Ctx)` or `<Ctx.Consumer>`. Calls through other names are not readers.
 */
export function contextNamed(mod: ModuleAnalysis, node: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  if (node.kind === k.CallExpression) {
    const call = node as Ast.CallExpression;
    if (call.arguments.length !== 1 || skipOuter(mod, call.arguments[0]!).kind !== k.Identifier) return undefined;
    const callee = branchName(mod, call.expression);
    return callee !== undefined && contextHookNames(mod).has(callee) ? call.arguments[0] : undefined;
  }
  if (node.kind !== k.JsxOpeningElement && node.kind !== k.JsxSelfClosingElement) return undefined;
  const tag = (node as Ast.JsxOpeningElement).tagName;
  if (tag.kind !== k.PropertyAccessExpression || (tag as Ast.PropertyAccessExpression).name.text !== 'Consumer') return undefined;
  const object = (tag as Ast.PropertyAccessExpression).expression;
  return object.kind === k.Identifier ? object : undefined;
}

/**
 * The names a context hook is called by in this module: `useContext` and `use`, and the
 * names imports give them (`import { useContext as uc }`). By syntax, like `contextNamed`;
 * `contextHook` checks the call is of the library's hook.
 */
function contextHookNames(mod: ModuleAnalysis): ReadonlySet<string> {
  if (mod.hookNames) return mod.hookNames;
  const k = mod.kind;
  const names = new Set(['useContext', 'use']);
  for (const statement of mod.sourceFile.statements) {
    if (statement.kind !== k.ImportDeclaration) continue;
    const bindings = (statement as Ast.ImportDeclaration).importClause?.namedBindings;
    if (bindings?.kind !== k.NamedImports) continue;
    for (const element of (bindings as Ast.NamedImports).elements) {
      const imported = element.propertyName && nameOfProperty(mod, element.propertyName);
      if (imported === 'useContext' || imported === 'use') names.add(element.name.text);
    }
  }
  return (mod.hookNames = names);
}

/** The data context a node reads (see `contextNamed`), checked: a library context hook, or a Consumer element. */
export function contextReadAt(mod: ModuleAnalysis, node: Ast.Node): { named: Ast.Node; context: DataContext | undefined } | undefined {
  const named = contextNamed(mod, node);
  if (!named) return undefined;
  if (node.kind === mod.kind.CallExpression && !contextHook(mod, node as Ast.CallExpression)) return undefined;
  return { named, context: dataContext(mod, named) };
}

/**
 * Base names of the reader fragments of this module's context reads:
 * `<Module>_<function>_<Context>`, with an ordinal when a function reads the same
 * context more than once. Only syntax goes into it, as for consumer fragments.
 */
export function contextBases(mod: ModuleAnalysis): ReadonlyMap<string, string> {
  if (mod.contextBaseNames) return mod.contextBaseNames;
  const bases = new Map<string, string>();
  const ordinals = new Map<string, number>();
  for (const node of prepare(mod).calls) {
    const named = contextNamed(mod, node);
    if (!named) continue;
    let owner: FnNode | undefined;
    for (let parent = node.parent; parent && !owner; parent = parent.parent) if (isFnNode(mod, parent) && functionName(mod, parent)) owner = parent;
    const text = (named as Ast.Identifier).text;
    const counter = `${owner ? keyOf(owner) : ''}:${text}`;
    const ordinal = (ordinals.get(counter) ?? 0) + 1;
    ordinals.set(counter, ordinal);
    const base = `${qualifiedName(mod, owner && functionName(mod, owner))}_${graphqlName(text)}`;
    bases.set(keyOf(node), ordinal > 1 ? `${base}_${ordinal}` : base);
  }
  return (mod.contextBaseNames = bases);
}

/** The reads of a context in this module, with the base names of their reader fragments, in source order. */
export function contextReadersOf(mod: ModuleAnalysis, declaration: Ast.VariableDeclaration): { base: string; start: number }[] {
  const out: { base: string; start: number }[] = [];
  for (const node of prepare(mod).calls) {
    const named = contextNamed(mod, node);
    if (!named || !same(declarationOf(mod, named), declaration)) continue;
    if (node.kind === mod.kind.CallExpression && !contextHook(mod, node as Ast.CallExpression)) continue;
    const base = contextBases(mod).get(keyOf(node));
    if (base) out.push({ base, start: node.pos });
  }
  return out;
}

/** Whether this module provides a context: `<Ctx.Provider value={...}>` or `<Ctx value={...}>`. */
export function providesContext(mod: ModuleAnalysis, declaration: Ast.VariableDeclaration): boolean {
  return prepare(mod).calls.some((node) => {
    const named = providerNamed(mod, node);
    return !!named && same(declarationOf(mod, named), declaration);
  });
}

/**
 * The functions this module's providers of a context put in its value at `path` (`<Remove
 * value={remove}>`, `<Actions value={{ remove, archive }}>`, also made with `useMemo(() =>
 * ({ remove }), deps)` or held in a `const`): for a reader that calls what it reads of
 * the context with schema data. A `run` of `useAction(fn)` is `fn`.
 */
export function contextFunctions(mod: ModuleAnalysis, declaration: Ast.VariableDeclaration, path: readonly string[]): Passed {
  const k = mod.kind;
  const out: Passed = { fns: [], params: [] };
  for (const node of prepare(mod).calls) {
    const named = providerNamed(mod, node);
    if (!named || !same(declarationOf(mod, named), declaration)) continue;
    const value = jsxAttributes(mod, node as Ast.JsxOpeningElement | Ast.JsxSelfClosingElement).get('value');
    if (!value) {
      out.unknown ??= node;
      continue;
    }
    // `useMemo(() => ({ remove }), deps)`, through a `const` that holds it: what the function returns.
    const unwrap = (expression: Ast.Node, depth: number): Ast.Node[] => {
      const inner = skipOuter(mod, expression);
      if (depth < 4 && inner.kind === k.Identifier) {
        const held = declarationOf(mod, inner);
        const initializer = held?.kind === k.VariableDeclaration && isConstName(mod, (held as Ast.VariableDeclaration).name)
          ? (held as Ast.VariableDeclaration).initializer : undefined;
        if (initializer && skipOuter(mod, initializer).kind === k.CallExpression) return unwrap(initializer, depth + 1);
      }
      if (inner.kind === k.CallExpression && RENDER_HOOKS.has(hookName(mod, (inner as Ast.CallExpression).expression) ?? '')) {
        const made = (inner as Ast.CallExpression).arguments[0] && skipOuter(mod, (inner as Ast.CallExpression).arguments[0]!);
        const hook = hookName(mod, (inner as Ast.CallExpression).expression);
        if (made && isFunctionLiteral(mod, made)) return hook === 'useCallback' ? [made] : returnsOf(mod, made).flatMap((returned) => unwrap(returned, depth + 1));
      }
      return [expression];
    };
    for (const expression of unwrap(value, 0)) {
      const found = functionsAlong(mod, expression, path);
      out.fns.push(...found.fns.filter((fn) => !out.fns.some((other) => same(other, fn))));
      out.params.push(...found.params);
      out.unknown ??= found.unknown;
    }
  }
  return out;
}

/** The expression naming the context a JSX element provides, by syntax. */
export function providerNamed(mod: ModuleAnalysis, node: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  if (node.kind !== k.JsxOpeningElement && node.kind !== k.JsxSelfClosingElement) return undefined;
  const tag = (node as Ast.JsxOpeningElement).tagName;
  if (tag.kind === k.Identifier) return tag;
  if (tag.kind !== k.PropertyAccessExpression || (tag as Ast.PropertyAccessExpression).name.text !== 'Provider') return undefined;
  const object = (tag as Ast.PropertyAccessExpression).expression;
  return object.kind === k.Identifier ? object : undefined;
}

/** What a read of a context returns: its schema data read through reader fragments. */
export function contextRead(mod: ModuleAnalysis, node: Ast.Node): Value | undefined {
  const read = contextReadAt(mod, node);
  if (!read) {
    // `useContext(ns.Ctx)`: a context read through anything but its name is not found by its providers.
    const call = node.kind === mod.kind.CallExpression ? node as Ast.CallExpression : undefined;
    if (!call || call.arguments.length !== 1 || !contextHook(mod, call)) return undefined;
    if (!carriedAt(mod, call).length && !typeHolds(mod, typeAt(mod, call))) return undefined;
    return {
      targets: EMPTY.targets,
      // (A member of what a function made, `useContext(RowCtx.Ctx)`: that the context is made in a function is the cause.)
      why: contextFactoryWhy(mod, call.arguments[0]!) ??
        `"${textOf(mod, call.arguments[0]!)}" is not the name of a context, so the compiler cannot find where it is provided. ` +
        'Context is followed when it is read by its name: import it, useContext(Ctx)',
    };
  }
  if (read.context) return fromContextShape(mod, read.context.shape, node, read.context, []);
  if (node.kind !== mod.kind.CallExpression) return undefined;
  // A context the compiler finds, whose value holds schema data in a shape it does not follow.
  const collection = contextBinding(mod, read.named) && schemaCollection(mod, typeAt(mod, node));
  if (collection) {
    const name = textOf(mod, read.named);
    return {
      targets: EMPTY.targets,
      why: `the value of ${name} holds schema data in ${collection}, which the compiler does not follow from a context's providers ` +
        `to its readers. Provide the data as the query returns it (a list or an object, or an object literal with named members: ` +
        `{ todos }) and look it up in the reader (todos.find((todo) => todo.id === id)), or pass it as a prop`,
    };
  }
  // A module-level context whose value type holds schema data in a shape `contextShape` does not take apart.
  const declared = contextBinding(mod, read.named) && declarationOf(mod, read.named);
  if (declared && !isExternalPath(declared.getSourceFile().fileName) && holdsDeep(mod, typeAt(mod, node), 0)) {
    const name = textOf(mod, read.named);
    return {
      targets: EMPTY.targets,
      why: `the value of ${name} is typed ${mod.checker.typeToString(typeAt(mod, node))}, which the compiler does not follow from ` +
        `${name}'s providers to its readers. It follows schema data provided as the value itself, a list of it, or members of an ` +
        `object type up to three levels down (also an intersection, a union of object types, one with a primitive, Partial<>, Readonly<> or Pick<>). ` +
        `Change the type of ${name} to one of those, createContext<{ viewer: User | null } | null>(null), or pass the data as a prop`,
    };
  }
  if (!carriedAt(mod, node).length && !typeHolds(mod, typeAt(mod, node))) return undefined;
  return {
    targets: EMPTY.targets,
    why: `"${textOf(mod, read.named)}" is not a module-level const made with createContext(), so the compiler cannot find where it is ` +
      'provided. Context is followed when it is one: declare it at the top level of a module, const Ctx = createContext<T | null>(null)',
  };
}

function fromContextShape(mod: ModuleAnalysis, items: readonly Returned[], node: Ast.Node, context: DataContext, path: readonly string[]): Value {
  return mergeLost(mod, items.map((item): Value => {
    if (item.kind === 'query') {
      const fragment = contextFragment(mod, node, context, path, item.on);
      return fragment ? { targets: [{ set: fragment.set, root: fragment }] } : { targets: EMPTY.targets, why: REPORTED };
    }
    if (item.kind !== 'object') return EMPTY;
    const lazy = new Map<string, Lazy<Value>>();
    for (const [name, nested] of item.members) lazy.set(name, lazyValue(() => fromContextShape(mod, nested, node, context, [...path, name])));
    return { targets: EMPTY.targets, lazy };
  }));
}

