/**
 * Contexts that hold schema data: the context a name is, the shape of its value, and the functions that read it.
 */
import type { DataContext, Passed, Returned } from '../analysis-results.ts';
import type { FnNode, Value } from '../analysis-types.ts';
import { lazyValue } from '../analyze-functions.ts';
import { EMPTY, RENDER_HOOKS, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { type FragmentIR } from '../../ir.ts';
import { graphqlName } from '../../project/module-names.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { Lazy } from '../../checker/text-reads.ts';
import { ErasedTypes } from '../positions/erased-types.ts';

export abstract class ContextShapes extends ErasedTypes {
  /** Contexts that carry schema data, by the key of their declaration (`null`: not one). */
  private dataContexts = new Map<string, DataContext | null>();
  private contextBaseNames: Map<string, string> | undefined;
  private hookNames: ReadonlySet<string> | undefined;

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** The functions an expression holds at a path below it (`[ELEMENT, 'cell']` of a list of columns): those `callbacksIn` finds in each value `propertyValues` follows there, an element for an index of a list (`const [first] = columns`), and the values of the pairs `Object.entries(object)` makes (`[key, value]`) (in `ParameterPaths`). */
  protected abstract functionsAlong(start: Ast.Node, path: readonly string[]): Passed;
  protected abstract contextFactoryWhy(expression: Ast.Node): string | undefined;
  /** An object type, or a union or intersection with one: what may hold schema data under a structural type (in `AnyPlaces`). */
  protected abstract isObjectish(type: Sync.Type): boolean;
  /** The fragment a read of a context reads its schema data at a member path through, merged into the selection of every provider of the context, the way what a hook's caller reads is merged into the hook's query (in `ContextReaders`). */
  protected abstract contextFragment(node: Ast.Node, context: DataContext, path: readonly string[], on: string): FragmentIR | undefined;

  // ---------------------------------------------------------------------------
  // Schema data through context
  // ---------------------------------------------------------------------------

  /** The context an expression names, when it carries schema data (see `dataContextOf`). */
  dataContext(node: Ast.Node): DataContext | undefined {
    const name = this.skipOuter(node);
    if (name.kind !== this.kind.Identifier) return undefined;
    const declaration = this.declarationOf(name);
    return declaration?.kind === this.kind.VariableDeclaration ? this.dataContextOf(declaration as Ast.VariableDeclaration) : undefined;
  }

  /**
   * A module-level `const` of the project made with `createContext()` whose value type
   * holds schema types, directly or as members of an object (`{ viewer, signOut }`).
   */
  dataContextOf(variable: Ast.VariableDeclaration): DataContext | undefined {
    const key = keyOf(variable);
    const known = this.dataContexts.get(key);
    if (known !== undefined) return known ?? undefined;
    let found: DataContext | undefined;
    const initializer = variable.initializer && this.skipOuter(variable.initializer);
    if (
      variable.name.kind === this.kind.Identifier && this.isConstName(variable.name) && !isExternalPath(variable.getSourceFile().fileName) &&
      this.isModuleLevel(variable) && initializer?.kind === this.kind.CallExpression && this.isContextCreation(initializer)
    ) {
      const type = this.typeAt(variable.name);
      const { ObjectFlags, TypeFlags } = this.host.backend.sync;
      const reference = type.flags & TypeFlags.Object && (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference;
      const [value] = reference ? this.facts.typeArguments(type) : [];
      const shape = value ? this.contextShape(value, 0) : [];
      if (shape.length) found = { declaration: variable, name: (variable.name as Ast.Identifier).text, shape };
    }
    this.dataContexts.set(key, found ?? null);
    return found;
  }

  /**
   * How a context's value holds schema data where `contextShape` does not follow it: `a
   * Map`, `a Set`, `a record keyed by strings` (`Record<string, Todo>`), a few levels down.
   */
  private schemaCollection(type: Sync.Type, depth = 0): string | undefined {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    const base = this.checker.getNonNullableType(type);
    if (base.flags & TypeFlags.Union) {
      for (const member of (base as Sync.UnionOrIntersectionType).getTypes()) {
        const found = this.schemaCollection(member, depth);
        if (found) return found;
      }
      return undefined;
    }
    if (depth > 2 || !(base.flags & TypeFlags.Object) || this.facts.direct(base).length || this.facts.isList(base)) return undefined;
    const holds = (inner: Sync.Type) => {
      const value = this.checker.getNonNullableType(inner);
      return this.facts.direct(value).length > 0 || (this.facts.isList(value) && this.facts.carried(value).length > 0);
    };
    const name = base.getSymbol()?.name;
    if (name && /^(Readonly)?(Weak)?(Map|Set)$/.test(name)) {
      const args = this.facts.typeArguments(base);
      if (args.some(holds)) return `a ${name.replace(/^(Readonly)?(Weak)?/, '')}`;
      return undefined;
    }
    const index = this.checker.getIndexTypeOfType(base, IndexKind.String) ?? this.checker.getIndexTypeOfType(base, IndexKind.Number);
    if (index && holds(index)) return 'a record keyed by strings';
    for (const property of this.facts.mayHold(this.checker.getPropertiesOfType(base))) {
      const member = this.facts.propertyType(base, property.name);
      const found = member && this.schemaCollection(member, depth + 1);
      if (found) return found;
    }
    return undefined;
  }

  /** Whether a type holds schema data anywhere a few levels down: in itself, a list, a union member or a property. */
  protected holdsDeep(type: Sync.Type, depth: number): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const base = this.checker.getNonNullableType(type);
    if (this.facts.direct(base).length || this.facts.carried(base).length) return true;
    if (depth >= 6) return false;
    if (base.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      return (base as Sync.UnionOrIntersectionType).getTypes().some((member) => this.holdsDeep(member, depth + 1));
    }
    if (!(base.flags & TypeFlags.Object) || !this.isObjectish(base)) return false;
    const properties = this.facts.mayHold(this.checker.getPropertiesOfType(base));
    if (!properties.length) return false;
    return this.facts.typesOfSymbols(properties).some((member) => this.holdsDeep(member, depth + 1));
  }

  /** The members object types share, each where it holds schema data in any of them (see `contextShape`). */
  private sharedShape(types: readonly Sync.Type[], depth: number): Returned[] {
    const names = this.facts.mayHold(this.checker.getPropertiesOfType(types[0]!)).map((property) => property.name)
      .filter((name) => types.every((type) => this.checker.getPropertiesOfType(type).some((property) => property.name === name)));
    if (!names.length) return [];
    const members = new Map<string, readonly Returned[]>();
    for (const name of names) {
      const shape: Returned[] = [];
      for (const type of types) {
        const member = this.facts.propertyType(type, name);
        for (const item of member ? this.contextShape(member, depth + 1) : []) {
          if (!shape.some((other) => JSON.stringify(other, (_, value) => (value instanceof Map ? [...value] : value)) === JSON.stringify(item, (_, value) => (value instanceof Map ? [...value] : value)))) shape.push(item);
        }
      }
      if (shape.length) members.set(name, shape);
    }
    return members.size ? [{ kind: 'object', members }] : [];
  }

  /** Where a context's value holds schema data: the value itself, or members of an object, a few levels down. */
  private contextShape(type: Sync.Type, depth: number): Returned[] {
    const base = this.checker.getNonNullableType(type);
    const direct = this.facts.direct(base);
    const typenames = direct.length ? direct : this.facts.isList(base) ? this.facts.carried(base) : [];
    if (typenames.length) {
      const on = this.schema.typeConditionFor(typenames);
      return on ? [{ kind: 'query', on }] : [];
    }
    const { TypeFlags } = this.host.backend.sync;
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
        if (rest.length > 1) return depth < 3 && rest.every(objects) ? this.sharedShape(rest, depth) : [];
        object = rest[0]!;
      }
    }
    if (depth >= 3 || !objects(object) || this.facts.isList(object) || !this.isObjectish(object)) return [];
    const properties = this.facts.mayHold(this.checker.getPropertiesOfType(object));
    if (!properties.length) return [];
    // Some of a schema type's own fields (`Pick<Todo, 'text' | 'author'>`, `Omit<>`, `Partial<Pick<>>`, an interface that
    // extends one, with members of the app's beside them): that type's data, as `Todo` is. Taken as an object of members,
    // `text` held no data and the readers' `row.text` was followed nowhere.
    const projected = this.projectedFrom(properties);
    if (projected) {
      const on = this.schema.typeConditionFor([projected]);
      return on ? [{ kind: 'query', on }] : [];
    }
    const types = this.facts.typesOfSymbols(properties);
    const members = new Map<string, readonly Returned[]>();
    properties.forEach((property, index) => {
      const shape = this.contextShape(types[index]!, depth + 1);
      if (shape.length) members.set(property.name, shape);
    });
    return members.size ? [{ kind: 'object', members }] : [];
  }

  /**
   * The schema object type whose fields some of these properties are, declared in the generated module (a `Pick<>` or
   * `Omit<>` keeps the field's declaration), when they are all one type's; the others are the app's own (`extra`).
   */
  protected projectedFrom(properties: readonly Sync.Symbol[]): string | undefined {
    const k = this.kind;
    let found: string | undefined;
    for (const property of properties) {
      const handle = property.declarations[0];
      if (!handle || handle.path !== this.host.generatedPath) continue;
      const declaration = handle.resolve();
      if (!declaration) return undefined;
      // `interface Todo { text: string }`, or `type Todo = { text: string }`.
      let owner: Ast.Node | undefined = declaration.parent;
      if (owner?.kind === k.TypeLiteral) owner = owner.parent;
      if (owner?.kind !== k.InterfaceDeclaration && owner?.kind !== k.TypeAliasDeclaration) return undefined;
      const name = (owner as Ast.InterfaceDeclaration | Ast.TypeAliasDeclaration).name.text;
      if (!this.schema.isComposite(name) || (found !== undefined && found !== name)) return undefined;
      found = name;
    }
    return found;
  }

  /**
   * The expression naming the context a node reads, by syntax: `useContext(Ctx)`,
   * `use(Ctx)` or `<Ctx.Consumer>`. Calls through other names are not readers.
   */
  protected contextNamed(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      if (call.arguments.length !== 1 || this.skipOuter(call.arguments[0]!).kind !== k.Identifier) return undefined;
      const callee = this.branchName(call.expression);
      return callee !== undefined && this.contextHookNames().has(callee) ? call.arguments[0] : undefined;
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
  private contextHookNames(): ReadonlySet<string> {
    if (this.hookNames) return this.hookNames;
    const k = this.kind;
    const names = new Set(['useContext', 'use']);
    for (const statement of this.sourceFile.statements) {
      if (statement.kind !== k.ImportDeclaration) continue;
      const bindings = (statement as Ast.ImportDeclaration).importClause?.namedBindings;
      if (bindings?.kind !== k.NamedImports) continue;
      for (const element of (bindings as Ast.NamedImports).elements) {
        const imported = element.propertyName && this.nameOfProperty(element.propertyName);
        if (imported === 'useContext' || imported === 'use') names.add(element.name.text);
      }
    }
    return (this.hookNames = names);
  }

  /** The data context a node reads (see `contextNamed`), checked: a library context hook, or a Consumer element. */
  protected contextReadAt(node: Ast.Node): { named: Ast.Node; context: DataContext | undefined } | undefined {
    const named = this.contextNamed(node);
    if (!named) return undefined;
    if (node.kind === this.kind.CallExpression && !this.contextHook(node as Ast.CallExpression)) return undefined;
    return { named, context: this.dataContext(named) };
  }

  /**
   * Base names of the reader fragments of this module's context reads:
   * `<Module>_<function>_<Context>`, with an ordinal when a function reads the same
   * context more than once. Only syntax goes into it, as for consumer fragments.
   */
  protected contextBases(): ReadonlyMap<string, string> {
    if (this.contextBaseNames) return this.contextBaseNames;
    const bases = new Map<string, string>();
    const ordinals = new Map<string, number>();
    for (const node of this.prepare().calls) {
      const named = this.contextNamed(node);
      if (!named) continue;
      let owner: FnNode | undefined;
      for (let parent = node.parent; parent && !owner; parent = parent.parent) if (this.isFnNode(parent) && this.functionName(parent)) owner = parent;
      const text = (named as Ast.Identifier).text;
      const counter = `${owner ? keyOf(owner) : ''}:${text}`;
      const ordinal = (ordinals.get(counter) ?? 0) + 1;
      ordinals.set(counter, ordinal);
      const base = `${this.qualifiedName(owner && this.functionName(owner))}_${graphqlName(text)}`;
      bases.set(keyOf(node), ordinal > 1 ? `${base}_${ordinal}` : base);
    }
    return (this.contextBaseNames = bases);
  }

  /** The reads of a context in this module, with the base names of their reader fragments, in source order. */
  contextReadersOf(declaration: Ast.VariableDeclaration): { base: string; start: number }[] {
    const out: { base: string; start: number }[] = [];
    for (const node of this.prepare().calls) {
      const named = this.contextNamed(node);
      if (!named || !same(this.declarationOf(named), declaration)) continue;
      if (node.kind === this.kind.CallExpression && !this.contextHook(node as Ast.CallExpression)) continue;
      const base = this.contextBases().get(keyOf(node));
      if (base) out.push({ base, start: node.pos });
    }
    return out;
  }

  /** Whether this module provides a context: `<Ctx.Provider value={...}>` or `<Ctx value={...}>`. */
  providesContext(declaration: Ast.VariableDeclaration): boolean {
    return this.prepare().calls.some((node) => {
      const named = this.providerNamed(node);
      return !!named && same(this.declarationOf(named), declaration);
    });
  }

  /**
   * The functions this module's providers of a context put in its value at `path` (`<Remove
   * value={remove}>`, `<Actions value={{ remove, archive }}>`, also made with `useMemo(() =>
   * ({ remove }), deps)` or held in a `const`): for a reader that calls what it reads of
   * the context with schema data. A `run` of `useAction(fn)` is `fn`.
   */
  contextFunctions(declaration: Ast.VariableDeclaration, path: readonly string[]): Passed {
    const k = this.kind;
    const out: Passed = { fns: [], params: [] };
    for (const node of this.prepare().calls) {
      const named = this.providerNamed(node);
      if (!named || !same(this.declarationOf(named), declaration)) continue;
      const value = this.jsxAttributes(node as Ast.JsxOpeningElement | Ast.JsxSelfClosingElement).get('value');
      if (!value) {
        out.unknown ??= node;
        continue;
      }
      // `useMemo(() => ({ remove }), deps)`, through a `const` that holds it: what the function returns.
      const unwrap = (expression: Ast.Node, depth: number): Ast.Node[] => {
        const inner = this.skipOuter(expression);
        if (depth < 4 && inner.kind === k.Identifier) {
          const held = this.declarationOf(inner);
          const initializer = held?.kind === k.VariableDeclaration && this.isConstName((held as Ast.VariableDeclaration).name)
            ? (held as Ast.VariableDeclaration).initializer : undefined;
          if (initializer && this.skipOuter(initializer).kind === k.CallExpression) return unwrap(initializer, depth + 1);
        }
        if (inner.kind === k.CallExpression && RENDER_HOOKS.has(this.hookName((inner as Ast.CallExpression).expression) ?? '')) {
          const made = (inner as Ast.CallExpression).arguments[0] && this.skipOuter((inner as Ast.CallExpression).arguments[0]!);
          const hook = this.hookName((inner as Ast.CallExpression).expression);
          if (made && this.isFunctionLiteral(made)) return hook === 'useCallback' ? [made] : this.returnsOf(made).flatMap((returned) => unwrap(returned, depth + 1));
        }
        return [expression];
      };
      for (const expression of unwrap(value, 0)) {
        const found = this.functionsAlong(expression, path);
        out.fns.push(...found.fns.filter((fn) => !out.fns.some((other) => same(other, fn))));
        out.params.push(...found.params);
        out.unknown ??= found.unknown;
      }
    }
    return out;
  }

  /** The expression naming the context a JSX element provides, by syntax. */
  protected providerNamed(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (node.kind !== k.JsxOpeningElement && node.kind !== k.JsxSelfClosingElement) return undefined;
    const tag = (node as Ast.JsxOpeningElement).tagName;
    if (tag.kind === k.Identifier) return tag;
    if (tag.kind !== k.PropertyAccessExpression || (tag as Ast.PropertyAccessExpression).name.text !== 'Provider') return undefined;
    const object = (tag as Ast.PropertyAccessExpression).expression;
    return object.kind === k.Identifier ? object : undefined;
  }

  /** What a read of a context returns: its schema data read through reader fragments. */
  protected contextRead(node: Ast.Node): Value | undefined {
    const read = this.contextReadAt(node);
    if (!read) {
      // `useContext(ns.Ctx)`: a context read through anything but its name is not found by its providers.
      const call = node.kind === this.kind.CallExpression ? node as Ast.CallExpression : undefined;
      if (!call || call.arguments.length !== 1 || !this.contextHook(call)) return undefined;
      if (!this.carriedAt(call).length && !this.typeHolds(this.typeAt(call))) return undefined;
      return {
        targets: EMPTY.targets,
        // (A member of what a function made, `useContext(RowCtx.Ctx)`: that the context is made in a function is the cause.)
        why: this.contextFactoryWhy(call.arguments[0]!) ??
          `"${this.text(call.arguments[0]!)}" is not the name of a context, so the compiler cannot find where it is provided. ` +
          'Context is followed when it is read by its name: import it, useContext(Ctx)',
      };
    }
    if (read.context) return this.fromContextShape(read.context.shape, node, read.context, []);
    if (node.kind !== this.kind.CallExpression) return undefined;
    // A context the compiler finds, whose value holds schema data in a shape it does not follow.
    const collection = this.contextBinding(read.named) && this.schemaCollection(this.typeAt(node));
    if (collection) {
      const name = this.text(read.named);
      return {
        targets: EMPTY.targets,
        why: `the value of ${name} holds schema data in ${collection}, which the compiler does not follow from a context's providers ` +
          `to its readers. Provide the data as the query returns it (a list or an object, or an object literal with named members: ` +
          `{ todos }) and look it up in the reader (todos.find((todo) => todo.id === id)), or pass it as a prop`,
      };
    }
    // A module-level context whose value type holds schema data in a shape `contextShape` does not take apart.
    const declared = this.contextBinding(read.named) && this.declarationOf(read.named);
    if (declared && !isExternalPath(declared.getSourceFile().fileName) && this.holdsDeep(this.typeAt(node), 0)) {
      const name = this.text(read.named);
      return {
        targets: EMPTY.targets,
        why: `the value of ${name} is typed ${this.checker.typeToString(this.typeAt(node))}, which the compiler does not follow from ` +
          `${name}'s providers to its readers. It follows schema data provided as the value itself, a list of it, or members of an ` +
          `object type up to three levels down (also an intersection, a union of object types, one with a primitive, Partial<>, Readonly<> or Pick<>). ` +
          `Change the type of ${name} to one of those, createContext<{ viewer: User | null } | null>(null), or pass the data as a prop`,
      };
    }
    if (!this.carriedAt(node).length && !this.typeHolds(this.typeAt(node))) return undefined;
    return {
      targets: EMPTY.targets,
      why: `"${this.text(read.named)}" is not a module-level const made with createContext(), so the compiler cannot find where it is ` +
        'provided. Context is followed when it is one: declare it at the top level of a module, const Ctx = createContext<T | null>(null)',
    };
  }

  private fromContextShape(items: readonly Returned[], node: Ast.Node, context: DataContext, path: readonly string[]): Value {
    return this.mergeLost(items.map((item): Value => {
      if (item.kind === 'query') {
        const fragment = this.contextFragment(node, context, path, item.on);
        return fragment ? { targets: [{ set: fragment.set, root: fragment }] } : { targets: EMPTY.targets, why: REPORTED };
      }
      if (item.kind !== 'object') return EMPTY;
      const lazy = new Map<string, Lazy<Value>>();
      for (const [name, nested] of item.members) lazy.set(name, lazyValue(() => this.fromContextShape(nested, node, context, [...path, name])));
      return { targets: EMPTY.targets, lazy };
    }));
  }
}
