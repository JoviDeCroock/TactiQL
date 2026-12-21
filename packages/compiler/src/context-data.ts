/**
 * Layer 17 of the chain listed at the top of analyze.ts, the section "Schema data through
 * context" of a module's analysis: schema data passed through a context: its shape, its
 * providers and readers, consumer elements and children, and the checks of context uses. What
 * it calls further up the chain is declared as abstract members in the layers below, or here
 * when no other layer calls it.
 */
import { getNamedType, getNullableType, isEnumType, isInputObjectType, isListType, type GraphQLField, type GraphQLInputType } from 'graphql';
import type { DataContext, Passed, Returned } from './analysis-results.ts';
import type { ArgumentSide, CallLike, FnNode, PagesMeta, Value } from './analysis-types.ts';
import { constant, consumerName, lazyValue, memo } from './analyze-functions.ts';
import { EMPTY, NOTHING_PASSED, RENDER_HOOKS, REPORTED } from './analyze-tables.ts';
import type { Ast, Sync } from './backend.ts';
import { isExternalPath } from './builtins.ts';
import { DEFINE_QUERY } from './codegen.ts';
import { codes, type Diagnostic } from './diagnostics.ts';
import { createSelectionSet, type Argument, type ArgValue, type FragmentIR, type OperationIR, type ProviderSite, type RootIR } from './ir.ts';
import { graphqlName } from './module-names.ts';
import { keyOf, same } from './node-keys.ts';
import { printArguments } from './print.ts';
import { isRequiredInput } from './schema-defaults.ts';
import type { Lazy } from './text-reads.ts';
import { TypedPositions } from './typed-positions.ts';

export abstract class ContextData extends TypedPositions {
  /** The member path of the context's value each reader fragment reads at, joined. */
  private contextReaderPaths = new Map<FragmentIR, string>();
  /** Contexts that carry schema data, by the key of their declaration (`null`: not one). */
  private dataContexts = new Map<string, DataContext | null>();
  private contextBaseNames: Map<string, string> | undefined;
  /** Functions of this module with no fragments of their own that are the child of `<Ctx.Consumer>` elements, by key. */
  private consumerFunctions: Map<string, Ast.Node[]> | undefined;
  private hookNames: ReadonlySet<string> | undefined;

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** The functions an expression holds at a path below it (`[ELEMENT, 'cell']` of a list of columns): those `callbacksIn` finds in each value `propertyValues` follows there, an element for an index of a list (`const [first] = columns`), and the values of the pairs `Object.entries(object)` makes (`[key, value]`) (in `Callbacks`). */
  protected abstract functionsAlong(start: Ast.Node, path: readonly string[]): Passed;
  /** `new Map()` or `new Set()` of the standard library, given nothing or an empty list (in `Resolution`). */
  protected abstract isEmptyCollection(node: Ast.Node): boolean;
  /** `[]` or `{}`, cast or not (`[] as Todo[]`, the seed of a `reduce`): typed to hold schema data, it holds none (in `Resolution`). */
  protected abstract isEmptyLiteral(node: Ast.Node): boolean;
  /** An object type, or a union or intersection with one: what may hold schema data under a structural type (in `PackageForms`). */
  protected abstract isObjectish(type: Sync.Type): boolean;
  /** Reading a property of a value that is not typed as schema data: a member of an object literal, a field of schema data typed structurally (`{ text: string }`, a rest element, a copy), or a deeper part of a plain props parameter (in `Resolution`). */
  protected abstract memberOf(base: Value, name: string, access: Ast.Node, receiver: Ast.Node | undefined): Value;
  /** The page function of a feed, the function of api.query() or the definition a node is in, if any (in `BindingWrites`). */
  protected abstract pagesAround(node: Ast.Node): PagesMeta | undefined;
  /** The node a parenthesized or asserted expression is in, past the wrappers (in `BindingWrites`). */
  protected abstract skipOuterUp(node: Ast.Node | undefined): Ast.Node;
  /** The members of each type, a union taken apart, without null and undefined (in `PackageForms`). */
  protected abstract unionMembers(types: readonly Sync.Type[]): Sync.Type[];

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
    for (const property of this.checker.getPropertiesOfType(base).slice(0, 64)) {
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
    const properties = this.checker.getPropertiesOfType(base);
    if (!properties.length || properties.length > 64) return false;
    return this.facts.typesOfSymbols(properties).some((member) => this.holdsDeep(member, depth + 1));
  }

  /** The members object types share, each where it holds schema data in any of them (see `contextShape`). */
  private sharedShape(types: readonly Sync.Type[], depth: number): Returned[] {
    const names = this.checker.getPropertiesOfType(types[0]!).map((property) => property.name)
      .filter((name) => types.every((type) => this.checker.getPropertiesOfType(type).some((property) => property.name === name)));
    if (!names.length || names.length > 64) return [];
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
    const properties = this.checker.getPropertiesOfType(object);
    if (!properties.length || properties.length > 64) return [];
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
  private contextNamed(node: Ast.Node): Ast.Node | undefined {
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
  private contextBases(): ReadonlyMap<string, string> {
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
        why: `"${this.text(call.arguments[0]!)}" is not the name of a context, so the compiler cannot find where it is provided. ` +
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

  /**
   * The fragment a read of a context reads its schema data at a member path through,
   * merged into the selection of every provider of the context, the way what a hook's
   * caller reads is merged into the hook's query.
   */
  private contextFragment(node: Ast.Node, context: DataContext, path: readonly string[], on: string): FragmentIR | undefined {
    const base = this.contextBases().get(keyOf(node));
    if (!base) return undefined;
    const name = consumerName(base, path);
    let fragment = this.fragments.get(name);
    if (fragment && this.contextReaders.get(fragment) !== context.name) {
      this.report('error', codes.duplicateName, node,
        `The fragment for what this reads from ${context.name} is named "${name}", like another fragment of this module. Rename the function.`);
      return undefined;
    }
    if (!fragment) {
      fragment = {
        kind: 'fragment',
        name,
        on,
        file: this.file,
        set: createSelectionSet(on),
        arguments: [],
        start: node.getStart(this.sourceFile),
        end: node.end,
        consumer: context.name,
      };
      this.fragments.set(name, fragment);
      this.consumers.set(fragment, context.name);
      this.contextReaders.set(fragment, context.name);
      this.readerStarts.set(fragment, { node, context: true });
      this.contextReaderPaths.set(fragment, path.join('.'));
      // Editing what this reads changes the queries of the providers.
      for (const file of this.host.contextProvidersOf(context.declaration)) if (file !== this.file) this.feeds.add(file);
    }
    return fragment;
  }

  /** Every read of a data context needs its reader fragments, read from or not: its providers spread them. */
  protected ensureContextReaders(calls: readonly CallLike[]): void {
    for (const node of calls) {
      const read = this.contextReadAt(node);
      if (!read?.context) continue;
      this.visitQueryReturns(read.context.shape, [], (path, on) => this.contextFragment(node, read.context!, path, on));
    }
  }

  /**
   * A context's readers see the type given to createContext. An `any` at a place holding query
   * data erases it before a reader can select fields, even if a sibling is a typed data context.
   * Match the two types at the same path. A scalar under `any` loses no fields.
   */
  private contextErasure(provided: Sync.Type, declared: Sync.Type, seen = new Set<string>(), outer: readonly number[] = []): string | undefined {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    if (provided.id === declared.id) return undefined;
    const source = this.constraintOf(this.withoutNullish(provided));
    const target = this.withoutNullish(declared);
    if (source.id === target.id || !(source.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union))) return undefined;
    const key = `${source.id}:${target.id}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    let enclosing = outer;
    const below = (from: Sync.Type, to: Sync.Type, step: string): string | undefined => {
      const lost = this.contextErasure(from, to, seen, enclosing);
      return lost === undefined ? undefined : step + lost;
    };
    if (source.flags & TypeFlags.Union || target.flags & TypeFlags.Union) {
      for (const from of this.unionMembers([source])) for (const to of this.unionMembers([target])) {
        const lost = below(from, to, '');
        if (lost !== undefined) return lost;
      }
      return undefined;
    }
    const erased = !!(target.flags & TypeFlags.Any);
    // A tuple's number index is the union of every position. In [Todo, any] it
    // would put a Todo in the untyped slot even when that slot holds a string.
    if (!erased && this.checker.isTupleType(source) && this.checker.isTupleType(target)) {
      const items = this.facts.typeArguments(source);
      const slots = this.facts.typeArguments(target);
      if (items.length === slots.length) {
        for (const [i, item] of items.entries()) {
          const lost = below(item, slots[i]!, `[${i}]`);
          if (lost !== undefined) return lost;
        }
        return undefined;
      }
    }
    if (this.facts.carried(source).length && (erased || this.anyStands(target, source))) return '';
    if (!erased && (!(target.flags & (TypeFlags.Object | TypeFlags.Intersection)) || this.facts.direct(target).length)) return undefined;
    if (this.facts.isList(source)) {
      const item = this.checker.getIndexTypeOfType(source, IndexKind.Number);
      const as = erased ? target : this.checker.getIndexTypeOfType(target, IndexKind.Number);
      return item && as ? below(item, as, '[]') : undefined;
    }
    // Promise<T> and Map<K, V> carry their arguments. Following every method of
    // the library instead walks the DOM and an infinite chain of then() results.
    // A recursive generic in the project can also grow a new type at every turn
    // (Tree<T> has a next: Tree<T[]>). On re-entry check its arguments.
    const alias = source.getAliasSymbol();
    const symbol = alias ?? source.getSymbol();
    const parameters = alias ? source.getAliasTypeArguments() : this.facts.typeArguments(source);
    if (symbol && (this.libraryType(symbol) || (parameters.length && outer.includes(symbol.id)))) {
      const into = target.getAliasSymbol() ? target.getAliasTypeArguments() : this.facts.typeArguments(target);
      for (const [i, parameter] of parameters.entries()) {
        const as = erased ? target : into[i];
        const lost = as && below(parameter, as, '');
        if (lost !== undefined) return lost;
      }
      return undefined;
    }
    if (symbol && parameters.length) enclosing = [...outer, symbol.id];
    // A provider can give a function that hands the data back when a reader calls it.
    for (const signature of this.facts.callSignaturesOf(source)) {
      const result = this.checker.getReturnTypeOfSignature(signature);
      const returns = erased ? [target] : this.facts.callSignaturesOf(target).map((s) => this.checker.getReturnTypeOfSignature(s));
      for (const to of returns) {
        const lost = below(result, to, '()');
        if (lost !== undefined) return lost;
      }
    }
    const [members, indexes] = this.facts.recordMembers(source);
    for (const index of indexes) {
      const into = erased ? [target] : this.checker.getIndexInfosOfType(target).map((info) => info.valueType);
      for (const to of into) {
        const lost = below(index.valueType, to, '[key]');
        if (lost !== undefined) return lost;
      }
    }
    if (!members.length) return undefined;
    const fields = this.facts.typesOfSymbols(members);
    for (const [i, member] of members.entries()) {
      const to = erased ? target : this.facts.propertyType(target, member.name) ?? this.checker.getIndexTypeOfType(target, IndexKind.String);
      if (!to) continue;
      const lost = below(fields[i]!, to, '.' + member.name);
      if (lost !== undefined) return lost;
    }
    return undefined;
  }

  private checkContextValue(element: CallLike): void {
    const k = this.kind;
    if (this.isCallLike(element)) {
      if (element.kind !== k.CallExpression || element.arguments.length < 2) return;
      const name = this.typeAt(element.expression).getSymbol()?.name;
      if (name !== 'createElement' && name !== 'h' && name !== 'jsx' && name !== 'jsxs' && name !== 'jsxDEV') return;
      const tag = element.arguments[0]!;
      const expected = this.facts.providerValue(this.typeAt(tag));
      if (expected && this.isExternalCall(element)) this.checkProviderValue(tag, expected, element.arguments[1]!, true);
      return;
    }
    const tag = element.tagName;
    if (tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return;
    const properties = element.attributes.properties;
    const value = properties.findLastIndex((p) => p.kind === k.JsxAttribute && this.nameOfProperty((p as Ast.JsxAttribute).name) === 'value');
    if (value === -1 && !properties.some((p) => p.kind === k.JsxSpreadAttribute)) return;
    const named = tag.kind === k.PropertyAccessExpression && (tag as Ast.PropertyAccessExpression).name.text === 'Provider'
      ? (tag as Ast.PropertyAccessExpression).expression : tag;
    // An alias or a namespace import still has the context's type.
    const expected = this.facts.providerValue(this.typeAt(named)) ?? (named !== tag ? this.facts.providerValue(this.typeAt(tag)) : undefined);
    if (!expected) return;
    // A later value attribute overrides any value an earlier spread provided.
    for (let i = Math.max(0, value); i < properties.length; i++) {
      const attribute = properties[i]!;
      const spread = attribute.kind === k.JsxSpreadAttribute;
      if (!spread && i !== value) continue;
      const syntax = spread ? (attribute as Ast.JsxSpreadAttribute).expression : (attribute as Ast.JsxAttribute).initializer;
      if (!syntax) continue;
      const expression = syntax.kind === k.JsxExpression ? (syntax as Ast.JsxExpression).expression : syntax;
      if (expression) this.checkProviderValue(named, expected, expression, spread);
    }
  }

  private checkProviderValue(named: Ast.Node, expected: Sync.Type, expression: Ast.Node, props: boolean): void {
    const source = this.typeAt(this.memoized(expression));
    const given = props ? this.facts.propertyType(source, 'value') : source;
    if (!given) return;
    const lost = this.contextErasure(given, expected);
    if (lost === undefined) return;
    if (this.diagnostics.some((d) => d.severity === 'error' && d.start >= expression.pos && d.end <= expression.end)) return;
    const action = lost.includes('()') ? 'Provide the query data itself and read it from a typed context' :
      `Keep the query type in createContext, for example \`createContext<${this.checker.typeToString(this.withoutNullish(given))} | null>(null)\``;
    this.report('error', codes.typedAny, expression,
      `The context ${this.text(named)} types value${lost} as any. Its readers can read fields the query does not fetch. ${action}, or pass the data as a typed prop.`,
      { recipe: 'type-context-value' });
  }

  /**
   * Spreads the reader fragments of a context, across the project, where each provider's
   * value comes from: query data, an object literal or `useMemo(() => ({ ... }), deps)`
   * holding it, a prop that is a fragment.
   */
  protected spreadContextReaders(calls: readonly CallLike[]): void {
    const k = this.kind;
    for (const node of calls) {
      this.checkContextValue(node);
      const named = this.providerNamed(node);
      const context = named && this.dataContext(named);
      if (!context) continue;
      const element = node as Ast.JsxOpeningElement;
      const properties = element.attributes.properties;
      const spread = properties.find((property) => property.kind === k.JsxSpreadAttribute);
      if (spread) {
        this.untracedProvider(spread, context, 'its props are spread, so the compiler cannot tell what its value is');
        continue;
      }
      const attribute = properties.find((property) =>
        property.kind === k.JsxAttribute && (property as Ast.JsxAttribute).name.kind === k.Identifier &&
        ((property as Ast.JsxAttribute).name as Ast.Identifier).text === 'value') as Ast.JsxAttribute | undefined;
      const initializer = attribute?.initializer;
      const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : initializer;
      // No value: the readers read `undefined`.
      if (!expression) continue;
      const source = this.memoized(expression);
      // A hook read of the context in the function that renders the provider sees the providers above it, never this one.
      const above = this.hookReadsAround(element, context);
      const readers = this.host.contextReadersOf(context.declaration).filter((reader) => reader.file !== this.file || !above.has(reader.base));
      const start = element.getStart(this.sourceFile);
      let inside: { provider: ProviderSite; fns: FnNode[] }[] | undefined;
      const walk = (items: readonly Returned[], value: Value, syntax: Ast.Node | undefined, path: readonly string[]) => {
        // `null`, `[]`, a string or a number (of a context typed `{ ... } | string`): nothing for the readers to read.
        if (syntax && (this.isNullish(syntax) || this.isEmptyArray(syntax) || this.primitiveOnly(this.skipOuter(syntax)))) return;
        for (const item of items) {
          if (item.kind === 'query') {
            if (!value.targets.length) {
              this.untracedProvider(syntax ?? source, context, value.why);
              continue;
            }
            for (const target of value.targets) {
              // What a reader read of this context, provided again at the same place (`<C value={{ ...c, extra }}>`):
              // the same data on the way down, which every provider above already selects all readers' fields on.
              if (target.set === target.root.set && target.root.kind === 'fragment' && this.contextReaders.get(target.root) === context.name &&
                  this.contextReaderPaths.get(target.root) === path.join('.')) continue;
              // On the way from the query's start to the readers: the providers and writes around this one,
              // and a provider inside it around the reader's own element.
              const around = readers.length ? this.renderedAround(element, target.root) : undefined;
              for (const reader of readers) {
                const name = consumerName(reader.base, path);
                const key = `${reader.file}#${name}`;
                if (!target.set.spreads.has(key)) {
                  const providers = [...(around?.providers ?? []), ...(inside ??= this.providersInside(element)).filter((each) => each.fns.some((fn) =>
                    fn.getSourceFile().fileName === reader.file && reader.start !== undefined && fn.pos <= reader.start && reader.start < fn.end)).map((each) => each.provider)];
                  target.set.spreads.set(key, {
                    name, file: reader.file, cond: null, passed: NOTHING_PASSED, start, end: element.end,
                    ...(providers.length ? { providers } : {}), ...(around?.writes.length ? { writes: around.writes } : {}),
                  });
                }
              }
            }
          } else if (item.kind === 'object') {
            for (const [member, nested] of item.members) {
              // A member an object literal leaves out (an optional one): the readers read `undefined`.
              if (syntax && this.omits(syntax, member)) continue;
              const literal = syntax && this.literalMember(syntax, member);
              walk(nested, literal ? this.resolve(literal) : this.memberOf(value, member, syntax ?? source, undefined), literal, [...path, member]);
            }
          }
        }
      };
      walk(context.shape, this.resolve(source), source, []);
    }
  }

  /**
   * The providers inside a provider's element (`<Data value={x}><Size value={2}><Reader />
   * </Size></Data>`), each with the components rendered under it: a reader of `Data`
   * rendered there reads `Size` from it, not from where the query starts. Followed down
   * what renders: components written inside, what they render themselves (in any module),
   * and the providers a component puts around its `children` or an element handed to it
   * as a prop (`<FrenchLocale><Reader /></FrenchLocale>`), a few components deep.
   */
  private providersInside(element: Ast.Node): { provider: ProviderSite; fns: FnNode[] }[] {
    const k = this.kind;
    type Entry = { provider: ProviderSite; fns: FnNode[] };
    const out: Entry[] = [];
    const seen = new Set<string>();
    let budget = 64;
    const enter = (provider: ProviderSite): Entry => {
      const known = out.find((each) => each.provider.start === provider.start && each.provider.file === provider.file);
      if (known) return known;
      const entry = { provider, fns: [] };
      out.push(entry);
      return entry;
    };
    const visit = (node: Ast.Node, open: readonly Entry[], depth: number): void => {
      if (node.kind === k.FunctionDeclaration || node.kind === k.ClassDeclaration) return;
      if (node.kind !== k.JsxElement && node.kind !== k.JsxSelfClosingElement) {
        node.forEachChild((child) => visit(child, open, depth));
        return;
      }
      const opening = node.kind === k.JsxElement ? (node as Ast.JsxElement).openingElement : node as Ast.JsxSelfClosingElement;
      const children = node.kind === k.JsxElement ? (node as Ast.JsxElement).children : [];
      const provider = this.providedBy(opening);
      if (provider) {
        for (const attribute of opening.attributes.properties) visit(attribute, open, depth);
        const inner = node.kind === k.JsxElement ? [...open, enter(provider)] : open;
        for (const child of children) visit(child, inner, depth);
        return;
      }
      const fn = this.componentOf(opening);
      if (!fn) {
        opening.forEachChild((child) => visit(child, open, depth));
        for (const child of children) visit(child, open, depth);
        return;
      }
      for (const each of open) if (!each.fns.some((other) => same(other, fn))) each.fns.push(fn);
      const deeper = depth < 4 && budget > 0;
      // What it renders itself, under the same providers and any of its own.
      const key = `${keyOf(fn)}@${open.map((each) => `${each.provider.file ?? ''}:${each.provider.start}`).join(',')}`;
      if (deeper && fn.body && !seen.has(key)) {
        seen.add(key);
        budget--;
        visit(fn.body, open, depth + 1);
      }
      // What it is handed to render: inside the providers it puts around that prop.
      const around = (prop: string) => (deeper ? this.providersOfParameter(fn, 0, prop, depth + 1, []).map(enter) : []);
      for (const attribute of opening.attributes.properties) {
        const name = attribute.kind === k.JsxAttribute && (attribute as Ast.JsxAttribute).name.kind === k.Identifier
          ? ((attribute as Ast.JsxAttribute).name as Ast.Identifier).text : undefined;
        visit(attribute, name === undefined || name === 'key' || name === 'ref' ? open : [...open, ...around(name)], depth);
      }
      if (children.length) {
        const inner = [...open, ...around('children')];
        for (const child of children) visit(child, inner, depth);
      }
    };
    const parent = element.parent;
    if (parent?.kind === k.JsxElement) for (const child of (parent as Ast.JsxElement).children) visit(child, [], 0);
    return out.filter((each) => each.fns.length);
  }

  /** Base names of the reader fragments of `useContext(Ctx)`/`use(Ctx)` calls in the function a provider element is in. */
  private hookReadsAround(element: Ast.Node, context: DataContext): Set<string> {
    const owner = (node: Ast.Node): Ast.Node | undefined => {
      for (let parent = node.parent; parent; parent = parent.parent) if (this.isFnNode(parent)) return parent;
      return undefined;
    };
    const fn = owner(element);
    const bases = new Set<string>();
    if (!fn) return bases;
    for (const node of this.prepare().calls) {
      if (node.kind !== this.kind.CallExpression || owner(node) !== fn || this.contextReadAt(node)?.context !== context) continue;
      const base = this.contextBases().get(keyOf(node));
      if (base) bases.add(base);
    }
    return bases;
  }

  /**
   * The `<Ctx.Consumer>` elements a function is the child of: written in place (also as
   * a branch of `?:`, `&&`, `||`, `??`, or as the `children` attribute), or, for a
   * function with no fragments of its own, named by the child (see `consumerChild`).
   */
  protected consumerElementsOf(fn: FnNode): readonly Ast.Node[] {
    const k = this.kind;
    let node: Ast.Node = fn;
    for (;;) {
      const parent: Ast.Node = node.parent;
      if (parent.kind === k.ParenthesizedExpression || parent.kind === k.AsExpression || parent.kind === k.SatisfiesExpression || parent.kind === k.NonNullExpression) {
        node = parent;
      } else if (parent.kind === k.ConditionalExpression && (parent as Ast.ConditionalExpression).condition !== node) {
        node = parent;
      } else if (parent.kind === k.BinaryExpression && this.isChoice(parent as Ast.BinaryExpression) && ((parent as Ast.BinaryExpression).right === node ||
        (parent as Ast.BinaryExpression).operatorToken.kind !== k.AmpersandAmpersandToken)) {
        node = parent;
      } else break;
    }
    const opening = node.parent.kind === k.JsxExpression ? this.consumerOfChild(node.parent as Ast.JsxExpression) : undefined;
    if (opening) return [opening];
    return this.consumerFunctionMap().get(keyOf(fn)) ?? [];
  }

  /** `&&`, `||` or `??`: an operator whose value may be its right operand. */
  private isChoice(binary: Ast.BinaryExpression): boolean {
    const k = this.kind;
    const operator = binary.operatorToken.kind;
    return operator === k.AmpersandAmpersandToken || operator === k.BarBarToken || operator === k.QuestionQuestionToken;
  }

  /** The `<Ctx.Consumer>` opening element a JSX expression is the child (or `children` attribute) of. */
  private consumerOfChild(expression: Ast.JsxExpression): Ast.Node | undefined {
    const k = this.kind;
    const parent = expression.parent;
    let opening: Ast.Node | undefined;
    if (parent.kind === k.JsxElement) opening = (parent as Ast.JsxElement).openingElement;
    else if (parent.kind === k.JsxAttribute && this.attributeName(parent as Ast.JsxAttribute) === 'children') opening = parent.parent.parent;
    return opening && this.isConsumerElement(opening) ? opening : undefined;
  }

  private attributeName(attribute: Ast.JsxAttribute): string | undefined {
    return attribute.name.kind === this.kind.Identifier ? (attribute.name as Ast.Identifier).text : undefined;
  }

  /** `<Ctx.Consumer>`, by syntax (see `contextNamed`). */
  protected isConsumerElement(node: Ast.Node): boolean {
    const k = this.kind;
    return (node.kind === k.JsxOpeningElement || node.kind === k.JsxSelfClosingElement) && !!this.contextNamed(node);
  }

  /** What a `<Ctx.Consumer>` element is given as its function: its expression children and its `children` attribute. */
  private consumerChildren(opening: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement): Ast.Node[] {
    const k = this.kind;
    const out = this.jsxChildren(opening);
    for (const attribute of opening.attributes.properties) {
      if (attribute.kind !== k.JsxAttribute || this.attributeName(attribute as Ast.JsxAttribute) !== 'children') continue;
      const initializer = (attribute as Ast.JsxAttribute).initializer;
      const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
      if (expression) out.push(expression);
    }
    return out;
  }

  /**
   * The functions the child of a `<Ctx.Consumer>` may be: a function declaration, a
   * `const` holding a function (also through `useCallback` and `useMemo`), an imported
   * one, through both branches of `?:`, `&&`, `||` and `??`. Function literals written
   * in place are read where they are (see `consumerElementsOf`). `unknown`: a part that
   * cannot be followed to the code of a function (a prop, what a call returns, an element
   * of an object picked at runtime).
   */
  private consumerChild(expression: Ast.Node, depth = 0): { fns: FnNode[]; unknown: Ast.Node | undefined } {
    const k = this.kind;
    const none = { fns: [] as FnNode[], unknown: undefined as Ast.Node | undefined };
    // `useMemo(() => (v) => ..., deps)`, also held in a `const`: the function it returns.
    const held = this.memoized(expression);
    const node = this.skipOuter(held);
    if (depth > 8) return { fns: [], unknown: node };
    if (this.isFunctionLiteral(node)) return held === expression ? none : { fns: [node], unknown: undefined };
    if (this.isNullish(node) || node.kind === k.FalseKeyword) return none;
    const both = (parts: readonly Ast.Node[]) => {
      const results = parts.map((part) => this.consumerChild(part, depth + 1));
      return { fns: results.flatMap((result) => result.fns), unknown: results.find((result) => result.unknown)?.unknown };
    };
    if (node.kind === k.ConditionalExpression) return both([(node as Ast.ConditionalExpression).whenTrue, (node as Ast.ConditionalExpression).whenFalse]);
    if (node.kind === k.BinaryExpression && this.isChoice(node as Ast.BinaryExpression)) {
      const binary = node as Ast.BinaryExpression;
      return binary.operatorToken.kind === k.AmpersandAmpersandToken ? both([binary.right]) : both([binary.left, binary.right]);
    }
    if (node.kind === k.Identifier && (node as Ast.Identifier).text === 'undefined') return none;
    const fn = node.kind === k.Identifier || node.kind === k.PropertyAccessExpression || node.kind === k.CallExpression ? this.functionFromExpression(node) : undefined;
    if (!fn) return { fns: [], unknown: node };
    return { fns: [fn], unknown: undefined };
  }

  /** Functions of this module with no fragments of their own that a `<Ctx.Consumer>` of it names as its child. */
  private consumerFunctionMap(): ReadonlyMap<string, Ast.Node[]> {
    if (this.consumerFunctions) return this.consumerFunctions;
    const map = new Map<string, Ast.Node[]>();
    this.consumerFunctions = map;
    for (const node of this.prepare().calls) {
      if (!this.isConsumerElement(node) || !this.contextReadAt(node)?.context) continue;
      for (const child of this.consumerChildren(node as Ast.JsxOpeningElement)) {
        for (const fn of this.consumerChild(child).fns) {
          if (fn.getSourceFile().fileName !== this.file || this.entryOf(fn)) continue;
          const key = keyOf(fn);
          map.set(key, [...(map.get(key) ?? []), node]);
        }
      }
    }
    return map;
  }

  /**
   * A `<Ctx.Consumer>` whose child names a function with fragments of its own: they are
   * spread on what the context holds, so its readers' fields reach every provider. A
   * child that cannot be followed to a function is TACTIQL1139: what it reads would be in
   * no query.
   */
  protected spreadConsumerChild(opening: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement, context: DataContext): void {
    const value = memo(() => this.contextRead(opening) ?? EMPTY);
    const consumer = this.text(opening.tagName);
    for (const child of this.consumerChildren(opening)) {
      const { fns, unknown } = this.consumerChild(child);
      if (unknown) {
        this.report('error', codes.contextData, unknown,
          `The child of <${consumer}> is "${this.text(unknown)}", which the compiler cannot follow to the code of a function, so what it ` +
          `reads from ${context.name} would be in no query. Write the function in place (<${consumer}>{(value) => ...}</${consumer}>), ` +
          `name one declared in the project, or read the context with useContext(${context.name}) in a component.`, { recipe: 'write-consumer-function' });
        continue;
      }
      for (const fn of fns) {
        const entry = this.host.entryFor(fn);
        if (!entry) continue; // Read where it is (see `consumerElementsOf`), or given no schema data.
        for (const slot of entry.slots) {
          if (slot.index !== 0) continue;
          let member = value();
          for (const name of slot.path) member = this.memberOf(member, name, child, undefined);
          if (member.targets.length) this.addSpread(member.targets, slot, entry, child, undefined);
        }
      }
    }
  }

  /** TACTIQL1139 at a provider whose value the compiler cannot follow. */
  private untracedProvider(node: Ast.Node, context: DataContext, why: string | undefined): void {
    if (why === REPORTED) return;
    this.report('error', codes.contextData, node,
      `This provider of ${context.name} gives its readers schema data the compiler cannot follow${why ? `: ${why}` : ''}. What every reader ` +
      `of ${context.name} reads is added to the query its provider's value comes from, so provide query data (value={query.viewer}), ` +
      'an object literal or useMemo(() => ({ ... }), deps) holding it, or a prop that is a fragment.', { recipe: 'provide-query-data' });
  }

  /**
   * `useMemo(() => value, deps)`: the value it computes (the provider re-provides it when
   * it changes), also through a `const` that holds it.
   */
  protected memoized(expression: Ast.Node): Ast.Node {
    const k = this.kind;
    let node = this.skipOuter(expression);
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      const variable = declaration?.kind === k.VariableDeclaration ? declaration as Ast.VariableDeclaration : undefined;
      if (variable?.initializer && variable.name.kind === k.Identifier && this.isConstName(variable.name) && variable.getSourceFile().fileName === this.file) {
        const held = this.memoized(variable.initializer);
        if (held !== variable.initializer) return held;
      }
      return expression;
    }
    if (node.kind !== k.CallExpression || this.hookName((node as Ast.CallExpression).expression) !== 'useMemo') return expression;
    const fn = (node as Ast.CallExpression).arguments[0];
    if (!fn || !this.isFunctionLiteral(this.skipOuter(fn))) return expression;
    const body = (this.skipOuter(fn) as FnNode).body;
    if (!body) return expression;
    if (body.kind !== k.Block) return body;
    const statements = (body as Ast.Block).statements;
    const last = statements.length === 1 && statements[0]!.kind === k.ReturnStatement ? (statements[0] as Ast.ReturnStatement).expression : undefined;
    return last ?? expression;
  }

  protected isNullish(node: Ast.Node): boolean {
    const k = this.kind;
    const value = this.skipOuter(node);
    return value.kind === k.NullKeyword || (value.kind === k.Identifier && (value as Ast.Identifier).text === 'undefined') ||
      value.kind === k.VoidExpression;
  }

  /** Whether an object literal, without spreads, has no member of a name. */
  private omits(node: Ast.Node, name: string): boolean {
    const k = this.kind;
    const literal = this.skipOuter(node);
    if (literal.kind !== k.ObjectLiteralExpression) return false;
    return (literal as Ast.ObjectLiteralExpression).properties.every((property) =>
      property.kind !== k.SpreadAssignment && property.name !== undefined && this.nameOfProperty(property.name) !== undefined &&
      this.nameOfProperty(property.name) !== name);
  }

  /** An array literal with no elements. */
  protected isEmptyArray(node: Ast.Node): boolean {
    const literal = this.skipOuter(node);
    return literal.kind === this.kind.ArrayLiteralExpression && !(literal as Ast.ArrayLiteralExpression).elements.length;
  }

  /** What a property of an object literal is written as, when it is written once and no spread can replace it. */
  private literalMember(node: Ast.Node, name: string): Ast.Node | undefined {
    const k = this.kind;
    const literal = this.skipOuter(node);
    if (literal.kind !== k.ObjectLiteralExpression) return undefined;
    let found: Ast.Node | undefined;
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) found = undefined;
      else if (this.nameOfProperty((property as Ast.PropertyAssignment).name) === name) {
        found = property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
          : property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : undefined;
      }
    }
    return found;
  }

  /**
   * TACTIQL1139 for the data contexts of this module: a default value holding schema data,
   * and a context used other than read with a hook or `<Ctx.Consumer>` or provided in JSX,
   * which may provide it out of sight.
   */
  protected checkContextUses(): void {
    const k = this.kind;
    const contexts = new Map<string, DataContext>();
    const maybeContext = (initializer: Ast.Node | undefined) => {
      const node = initializer && this.skipOuter(initializer);
      if (node?.kind !== k.CallExpression) return false;
      const callee = this.skipOuter((node as Ast.CallExpression).expression);
      const name = callee.kind === k.Identifier ? (callee as Ast.Identifier).text
        : callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text
        : undefined;
      return name === 'createContext';
    };
    const locals: Ast.Identifier[] = [];
    const namespaces = new Set<string>();
    for (const statement of this.sourceFile.statements) {
      if (statement.kind === k.VariableStatement) {
        for (const declaration of (statement as Ast.VariableStatement).declarationList.declarations) {
          if (!maybeContext(declaration.initializer)) continue;
          const context = this.dataContextOf(declaration);
          if (!context) continue;
          contexts.set(context.name, context);
          this.checkContextDefault(context);
        }
      } else if (statement.kind === k.ImportDeclaration) {
        const clause = (statement as Ast.ImportDeclaration).importClause;
        if (!clause) continue;
        if (clause.name) locals.push(clause.name);
        const bindings = clause.namedBindings;
        if (bindings?.kind === k.NamedImports) for (const element of (bindings as Ast.NamedImports).elements) if (!element.isTypeOnly) locals.push(element.name);
        if (bindings?.kind === k.NamespaceImport) namespaces.add((bindings as Ast.NamespaceImport).name.text);
      }
    }
    if (namespaces.size) this.checkContextsThroughNamespaces(namespaces, maybeContext);
    if (locals.length) {
      this.prefetchSymbols(locals);
      for (const local of locals) {
        const declaration = this.declarationOf(local);
        if (declaration?.kind !== k.VariableDeclaration || !maybeContext((declaration as Ast.VariableDeclaration).initializer)) continue;
        const context = this.dataContextOf(declaration as Ast.VariableDeclaration);
        if (context) contexts.set(local.text, context);
      }
    }
    if (!contexts.size) return;
    const visit = (node: Ast.Node) => {
      if (node.kind === k.Identifier && contexts.has((node as Ast.Identifier).text)) {
        const context = contexts.get((node as Ast.Identifier).text)!;
        if (!this.isContextUse(node) && same(this.declarationOf(node), context.declaration)) {
          const name = (node as Ast.Identifier).text;
          this.report('error', codes.contextData, node,
            `"${name}" is used here as a value, so ${context.name} may be provided where the compiler cannot see it, with data no query ` +
            `selected for its readers. Provide it in JSX (<${name}.Provider value={...}> or <${name} value={...}>) and read it with ` +
            `useContext(${name}), use(${name}) or <${name}.Consumer>.`, { recipe: 'provide-read-context' });
        }
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
  }

  /**
   * TACTIQL1139 for a data context reached through a namespace import (`<Ctx.Viewer.Provider>`,
   * `Ctx.Viewer` as a value): providers and readers are found by the context's name, so one
   * written this way would give its readers data no query selected for them.
   */
  private checkContextsThroughNamespaces(namespaces: ReadonlySet<string>, maybeContext: (initializer: Ast.Node | undefined) => boolean): void {
    const k = this.kind;
    const members: Ast.PropertyAccessExpression[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.PropertyAccessExpression) {
        const access = node as Ast.PropertyAccessExpression;
        if (access.expression.kind === k.Identifier && namespaces.has((access.expression as Ast.Identifier).text)) {
          // An element is reported once, at its opening tag.
          let tag: Ast.Node = access;
          while (tag.parent.kind === k.PropertyAccessExpression) tag = tag.parent;
          if (tag.parent.kind !== k.JsxClosingElement) members.push(access);
        }
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    if (!members.length) return;
    this.prefetchSymbols(members.map((access) => access.name));
    for (const access of members) {
      const declaration = this.declarationOf(access.name);
      if (declaration?.kind !== k.VariableDeclaration || !maybeContext((declaration as Ast.VariableDeclaration).initializer)) continue;
      const context = this.dataContextOf(declaration as Ast.VariableDeclaration);
      if (!context) continue;
      const name = access.name.text;
      this.report('error', codes.contextData, access,
        `"${this.text(access)}" reaches ${context.name} through a namespace import, where the compiler does not look for its providers and ` +
        `readers: what is provided this way holds data no query selected for the readers. Import the context by its name ` +
        `(import { ${name} } from ...) and write <${name}.Provider value={...}>, <${name} value={...}>, useContext(${name}).`, { recipe: 'import-by-name' });
    }
  }

  /** Whether a reference to a data context reads or provides it where the compiler sees it. */
  private isContextUse(node: Ast.Node): boolean {
    const k = this.kind;
    const parent = node.parent;
    switch (parent.kind) {
      case k.ImportSpecifier:
      case k.ImportClause:
      case k.ExportSpecifier:
      case k.NamespaceImport:
      case k.ExportAssignment:
      case k.TypeQuery:
      case k.QualifiedName:
        return true;
      case k.VariableDeclaration:
        return (parent as Ast.VariableDeclaration).name === node;
      case k.JsxOpeningElement:
      case k.JsxSelfClosingElement:
      case k.JsxClosingElement:
        return (parent as Ast.JsxOpeningElement).tagName === node;
      case k.PropertyAccessExpression: {
        const access = parent as Ast.PropertyAccessExpression;
        if (access.expression !== node) return true;
        const member = access.name.text;
        if (member === 'displayName') return true;
        const element = access.parent;
        return (member === 'Provider' || member === 'Consumer') &&
          (element.kind === k.JsxOpeningElement || element.kind === k.JsxSelfClosingElement || element.kind === k.JsxClosingElement) &&
          (element as Ast.JsxOpeningElement).tagName === access;
      }
      case k.CallExpression: {
        const call = parent as Ast.CallExpression;
        return call.arguments.length === 1 && call.arguments[0] === node && !!this.contextHook(call);
      }
      default:
        return false;
    }
  }

  /** TACTIQL1139 at a default value that holds schema data: no query selects anything for it. */
  private checkContextDefault(context: DataContext): void {
    const call = this.skipOuter(context.declaration.initializer!) as Ast.CallExpression;
    const value = call.arguments[0];
    if (!value) return;
    const offending = (items: readonly Returned[], node: Ast.Node, path: readonly string[]): { node: Ast.Node; path: readonly string[] } | undefined => {
      // Judged by what is written: `[]`, `{}`, `new Map()`, a string or a number hold nothing, whatever their type says.
      if (this.isNullish(node) || this.isEmptyLiteral(node) || this.isEmptyCollection(node) || this.primitiveOnly(this.skipOuter(node))) return undefined;
      for (const item of items) {
        if (item.kind === 'query') return { node, path };
        if (item.kind !== 'object') continue;
        const literal = this.skipOuter(node);
        if (literal.kind !== this.kind.ObjectLiteralExpression) return { node, path };
        if ((literal as Ast.ObjectLiteralExpression).properties.some((property) => property.kind === this.kind.SpreadAssignment)) return { node, path };
        for (const [member, nested] of item.members) {
          const written = this.literalMember(literal, member);
          const found = written && offending(nested, written, [...path, member]);
          if (found) return found;
        }
      }
      return undefined;
    };
    const found = offending(context.shape, value, []);
    if (!found) return;
    const where = found.path.length ? ` at "${found.path.join('.')}"` : '';
    this.report('error', codes.contextData, found.node,
      `The default value of ${context.name} holds schema data${where}, which no query selects anything for: a reader outside every ` +
      'provider would read fields that were never fetched. Make it null or undefined there; readers outside a provider then read nothing.', { recipe: 'give-context-default' });
  }

  /** An argument of a field read from a mutation/subscription result that is not known when it is sent. */
  protected notKnownWhenSent(expression: Ast.Node, operation: OperationIR, change?: string, at: Ast.Node = expression, extra?: Pick<Diagnostic, 'related'>): void {
    const field = this.operationMeta.get(operation)!.executor!.field.name;
    // A value read from the result itself (`todo.comments({ first: todo.text.length })`) is there only after the request.
    const result = !change && this.queryDataIn(expression);
    this.report('error', codes.notKnownWhenSent, at,
      `"${this.text(expression)}" must be known when the ${operation.operation} is sent, because fields read from the result of ` +
      `${field}() are part of the same request. ` +
      (result
        ? `It comes from that result (${this.text(result)}), so it is known only once the request is answered: read the field in a ` +
          'follow-up query, in a component that receives the id of the object.'
        : `Use values declared before the ${field}() call, without calling functions.` + (change ?? '')),
      { ...extra, recipe: result ? 'follow-up-query' : 'values-before-call' });
  }

  /** Prints a JavaScript expression as a GraphQL value, hoisting whatever is not a literal. */
  private argumentValue(expression: Ast.Node, type: GraphQLInputType, path: readonly string[], root: RootIR): ArgValue | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const nullable = getNullableType(type) as GraphQLInputType;
    switch (node.kind) {
      case k.NullKeyword:
        return constant('null');
      case k.TrueKeyword:
        return constant('true');
      case k.FalseKeyword:
        return constant('false');
      case k.NumericLiteral:
        return constant((node as Ast.NumericLiteral).text);
      case k.PrefixUnaryExpression: {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.MinusToken && unary.operand.kind === k.NumericLiteral) {
          return constant(`-${(unary.operand as Ast.NumericLiteral).text}`);
        }
        break;
      }
      case k.StringLiteral:
      case k.NoSubstitutionTemplateLiteral: {
        const text = (node as Ast.StringLiteral).text;
        return constant(isEnumType(getNamedType(nullable)) && !isListType(nullable) ? text : JSON.stringify(text));
      }
      case k.Identifier:
        if ((node as Ast.Identifier).text === 'undefined') return undefined;
        break;
      case k.ArrayLiteralExpression: {
        if (!isListType(nullable)) break;
        const elements = (node as Ast.ArrayLiteralExpression).elements;
        if (elements.some((element) => element.kind === k.SpreadElement || element.kind === k.OmittedExpression)) break;
        const items = elements.map((element) => this.argumentValue(element, nullable.ofType, path, root) ?? constant('null'));
        return { kind: 'list', items };
      }
      case k.ObjectLiteralExpression: {
        if (!isInputObjectType(nullable)) break;
        const fields = nullable.getFields();
        const pairs: Argument[] = [];
        let literal = true;
        for (const property of (node as Ast.ObjectLiteralExpression).properties) {
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          const field = name === undefined ? undefined : fields[name];
          let value: Ast.Node | undefined;
          if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
          else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
          if (!field || !value) {
            literal = false;
            break;
          }
          const printed = this.argumentValue(value, field.type, [...path, field.name], root);
          if (printed !== undefined) pairs.push({ name: field.name, value: printed });
        }
        if (literal) return { kind: 'object', fields: pairs };
        break;
      }
    }
    return this.dynamicValue(node, type, path, root);
  }

  /** The arguments of a field call such as `x.todos({ limit: 10 })`, in printing order. */
  protected fieldArguments(field: GraphQLField<unknown, unknown>, call: Ast.CallExpression, root: RootIR): Argument[] | undefined {
    const k = this.kind;
    const first = call.arguments[0] && this.skipOuter(call.arguments[0]);
    if (!first || (first.kind === k.Identifier && (first as Ast.Identifier).text === 'undefined')) return [];
    if (first.kind !== k.ObjectLiteralExpression) return this.argumentsOfObject(field, call, first, root);
    // What each argument is, as the object is built: a later property wins over an earlier one, and a
    // spread that may or may not hold it wins when it does (`{ limit: 1, ...more }`): the writers since the
    // last one that surely sets it.
    type Writer = { value: Ast.Node; spread?: boolean; optional?: boolean };
    const members = new Map<string, Writer[]>();
    for (const property of (first as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) {
        // `{ ...base, offset: 1 }`: each argument the spread object holds, read from it (see `argumentsOfObject`).
        const spread = (property as Ast.SpreadAssignment).expression;
        const held = this.objectArguments(field, call, spread, `...${this.text(spread)}`);
        if (!held) return undefined;
        for (const [name, optional] of held) {
          const writer = { value: spread, spread: true, optional };
          members.set(name, optional ? [...(members.get(name) ?? []), writer] : [writer]);
        }
        continue;
      }
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      let value: Ast.Node | undefined;
      if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
      else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
      if (name === undefined || !value) {
        this.report('error', codes.argsNotLiteral, property,
          `Arguments of "${field.name}" must be "name: value" properties and spreads of objects (a method, an accessor or a computed name ` +
          `is not one): write "${this.text(property).split('\n')[0]}" as name: value.`, { recipe: 'name-value' });
        return undefined;
      }
      members.set(name, [{ value }]);
    }
    const pairs: Argument[] = [];
    for (const [name, writers] of members) {
      const definition = field.args.find((arg) => arg.name === name);
      if (!definition) continue; // the type checker reports unknown arguments
      const [{ value, spread }] = writers as [Writer];
      const printed = writers.length > 1
        ? this.spreadsValue(field, call, name, writers, definition.type, root)
        : spread ? this.dynamicValue(value, definition.type, [name], root, name) : this.argumentValue(value, definition.type, [name], root);
      if ((spread || writers.length > 1) && printed === undefined) return undefined;
      if (printed !== undefined) pairs.push({ name, value: printed });
    }
    // Sorted as printed, so the alias does not depend on the order they are written in.
    const sortKey = (arg: Argument) => printArguments([arg]);
    return pairs.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
  }

  /**
   * An argument written by several members of an arguments object literal, the later ones
   * spreads that may or may not hold it (`{ limit: 1, ...p.more }`, `{ ...p.paging, ...(big && { limit: 2 }) }`):
   * one variable, computed where the query starts as the object literal computes it, each
   * spread winning when it holds the argument. Where the query cannot compute it there (a
   * fragment, whose arguments are its props), an error that shows the expression to write.
   */
  private spreadsValue(field: GraphQLField<unknown, unknown>, call: Ast.CallExpression, name: string,
    writers: readonly { value: Ast.Node; spread?: boolean }[], type: GraphQLInputType, root: RootIR): ArgValue | undefined {
    const wrap = (text: string) => (/^[\w$.]+$/.test(text) ? text : `(${text})`);
    // The value as the object literal computes it, over the texts of its writers.
    const compose = (text: (node: Ast.Node) => string | undefined) => {
      let value: string | undefined;
      for (const writer of writers) {
        const own = text(writer.value);
        if (own === undefined) return undefined;
        if (!writer.spread) value = own;
        else {
          const object = wrap(own);
          value = `typeof ${object} === "object" && ${object} !== null && ${JSON.stringify(name)} in ${object} ? ${object}.${name} : ${value === undefined ? 'undefined' : wrap(value)}`;
        }
      }
      return value;
    };
    if (root.kind !== 'operation') {
      const source = compose((node) => this.text(node))!;
      const fn = this.fragmentFns.get(root);
      const owner = (fn && this.functionName(fn)) ?? 'this function';
      this.report('error', codes.argsNotLiteral, writers.at(-1)!.value,
        `Arguments of "${field.name}": "${name}" is written by several members of the object, the later ${writers.length > 2 ? 'ones spreads' : 'one a spread'} ` +
        `that may or may not hold it, and ${owner} reads its data with what its callers pass, which cannot choose between them. ` +
        `Compute "${name}" where ${owner} is called and pass it as a parameter, as the object computes it: ${name} = ${source}.`, { recipe: 'compute-in-caller' });
      return undefined;
    }
    // Each writer must be known where the query starts (reported as for a single argument when it is not).
    for (const writer of writers) {
      if (!this.canHoist(writer.value, root)) return this.dynamicValue(writer.value, type, [name], root, writer.spread ? name : undefined) && undefined;
    }
    const text = compose((node) => this.hoistedText(node, root, true)?.text);
    if (text === undefined) return undefined;
    const variable = this.addVariable(root, name, String(getNullableType(type)), text, writers.at(-1)!.value);
    this.recordArgument(writers.at(-1)!.value, root, [name], { variable });
    return { kind: 'variable', name: variable };
  }

  /** The condition a field call runs under, written next to it (`paging ? q.todos(...) : ...`, `paging && ...`, `if (paging)`): its text. */
  private argumentGuard(call: Ast.Node): string | undefined {
    const k = this.kind;
    for (let node = call, parent = call.parent; parent && !this.isFunctionBoundary(parent); node = parent, parent = parent.parent) {
      if (parent.kind === k.ConditionalExpression && same((parent as Ast.ConditionalExpression).whenTrue, node)) return this.text((parent as Ast.ConditionalExpression).condition);
      if (parent.kind === k.BinaryExpression && (parent as Ast.BinaryExpression).operatorToken.kind === k.AmpersandAmpersandToken && same((parent as Ast.BinaryExpression).right, node)) {
        return this.text((parent as Ast.BinaryExpression).left);
      }
      if (parent.kind === k.IfStatement && same((parent as Ast.IfStatement).thenStatement, node)) return this.text((parent as Ast.IfStatement).expression);
    }
    return undefined;
  }

  /**
   * The arguments of a field called with an object that is not a literal
   * (`query.repository(repo)`, `big ? LARGE : SMALL`): each argument it may hold is
   * read from it, as if written `{ owner: repo.owner, name: repo.name }` (see
   * `objectArguments`), under the guards of the call. Else an error that shows that call.
   */
  private argumentsOfObject(field: GraphQLField<unknown, unknown>, call: Ast.CallExpression, value: Ast.Node, root: RootIR): Argument[] | undefined {
    const held = this.objectArguments(field, call, value, this.text(value));
    if (!held) return undefined;
    const pairs: Argument[] = [];
    for (const name of held.keys()) {
      const definition = field.args.find((arg) => arg.name === name)!;
      const printed = this.dynamicValue(value, definition.type, [name], root, name);
      if (printed === undefined) return undefined;
      pairs.push({ name, value: printed });
    }
    const sortKey = (arg: Argument) => printArguments([arg]);
    return pairs.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
  }

  /**
   * The objects an arguments object may be: each side of `?:` and `??` (`big ? LARGE :
   * SMALL`), also through a const that holds one, with the value itself. What they hold
   * together is what may be sent: the type of `?:` keeps only what its sides share
   * (`{ limit }` for `{ limit }` and `{ limit, offset }`). The left of `??` is not nullish
   * where it is used.
   */
  private argumentObjects(value: Ast.Node, depth = 0, held = false): ArgumentSide[] {
    const k = this.kind;
    const node = this.skipOuter(value);
    const own = { node, type: this.typeAt(node), held };
    if (depth > 4) return [own];
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      return [...this.argumentObjects(conditional.whenTrue, depth + 1, held), ...this.argumentObjects(conditional.whenFalse, depth + 1, held)];
    }
    if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.QuestionQuestionToken) {
      const binary = node as Ast.BinaryExpression;
      const left = this.argumentObjects(binary.left, depth + 1, held).map((side) => ({ ...side, type: this.checker.getNonNullableType(side.type) }));
      return [...left, ...this.argumentObjects(binary.right, depth + 1, held)];
    }
    // `big && { offset: 1 }`, spread: the object, or nothing when `big` is falsy (spreading false, null or undefined adds no property).
    if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.AmpersandAmpersandToken && node.parent &&
        this.skipOuterUp(node.parent).kind === k.SpreadAssignment) {
      return [...this.argumentObjects((node as Ast.BinaryExpression).right, depth + 1, held), { node, type: this.typeAt(node), held, none: true }];
    }
    if (node.kind === k.Identifier) {
      // `const args = big ? LARGE : SMALL`: what either side holds, and the declared type (what writes to it may add).
      const declaration = this.declarationOf(node);
      if (declaration?.kind === k.VariableDeclaration && declaration.getSourceFile() === this.sourceFile) {
        const variable = declaration as Ast.VariableDeclaration;
        const initializer = variable.initializer && this.skipOuter(variable.initializer);
        const branches = initializer && (initializer.kind === k.ConditionalExpression ||
          (initializer.kind === k.BinaryExpression && (initializer as Ast.BinaryExpression).operatorToken.kind === k.QuestionQuestionToken));
        // Its sides are computed before the query starts, whatever they are: only what they hold counts.
        if (branches && this.isConstName(variable.name)) return [own, ...this.argumentObjects(initializer, depth + 1, true)];
      }
    }
    return [own];
  }

  /**
   * The sides of an arguments object that may be an object (see `argumentObjects`): one
   * that is null or undefined holds no argument, and its members are read with `?.`
   * where it may be (see `memberText`).
   */
  private argumentSides(value: Ast.Node): ArgumentSide[] {
    const { TypeFlags } = this.host.backend.sync;
    const nullish = TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Void;
    return this.argumentObjects(value)
      .map((side) => ({ ...side, type: this.checker.getNonNullableType(side.type) }))
      .filter((side) => side.none || (!(side.type.flags & nullish) && !(side.type.flags & TypeFlags.Never)));
  }

  /**
   * The arguments an object that is not a literal holds (each with whether it may be
   * missing): every object it may be (see `argumentObjects`) has a type with only the
   * field's arguments as properties, the required ones not optional in it. Else an error
   * that names the object (`shown`, as written) and says what to write.
   */
  private objectArguments(field: GraphQLField<unknown, unknown>, call: Ast.CallExpression, value: Ast.Node, shown: string): Map<string, boolean> | undefined {
    const k = this.kind;
    const { SymbolFlags, TypeFlags } = this.host.backend.sync;
    const required = field.args.filter(isRequiredInput);
    const names = new Set(field.args.map((arg) => arg.name));
    const plain = (type: Sync.Type) => !(type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.Union | TypeFlags.Intersection | TypeFlags.TypeParameter)) &&
      !!(type.flags & TypeFlags.Object) && !this.checker.getIndexInfosOfType(type).length && !this.checker.getSignaturesOfType(type, this.host.backend.sync.SignatureKind.Call).length;
    const node = this.skipOuter(value);
    const objects = node.kind === k.CallExpression ? [{ node, type: this.typeAt(node), held: false }] : this.argumentSides(value);
    const fitting = (object: ArgumentSide) => {
      const kind = object.node.kind;
      if (kind === k.ConditionalExpression || object.none) return true; // its sides are checked; a falsy side holds nothing
      if (!object.held && kind !== k.Identifier && kind !== k.PropertyAccessExpression && kind !== k.ObjectLiteralExpression) return false;
      if (!plain(object.type)) return false;
      const properties = this.checker.getPropertiesOfType(object.type);
      return properties.every((property) => names.has(property.name)) &&
        required.every((arg) => properties.some((property) => property.name === arg.name && !(property.flags & SymbolFlags.Optional)));
    };
    const failed = objects.find((object) => !fitting(object));
    if (!failed) return this.heldArguments(objects);
    // The call as it is to be written: the part that fails replaced (a spread of it by its members).
    const callStart = call.getStart(this.sourceFile);
    const rewritten = (part: Ast.Node, text: (spread: boolean) => string) => {
      const spread = part.parent?.kind === k.SpreadAssignment ? part.parent : part.parent && this.isWrapper(part.parent) && part.parent.parent?.kind === k.SpreadAssignment ? part.parent.parent : undefined;
      const target = spread ?? part;
      const start = target.getStart(this.sourceFile);
      if (start < callStart || target.end > call.end) return undefined;
      const source = this.text(call);
      return source.slice(0, start - callStart) + text(!!spread) + source.slice(target.end - callStart);
    };
    const part = same(failed.node, node) ? '' : ` (in "${shown}")`;
    if (failed.node.kind === k.CallExpression && !failed.held) {
      // `q.todos(make(paging))`: calls are not moved to where the query starts; a const holding the result is.
      const text = this.text(failed.node);
      const condition = this.argumentGuard(call);
      const passed = rewritten(failed.node, (spread) => (spread ? '...args' : 'args')) ?? `${this.text(call.expression)}(args)`;
      const pages = this.pagesAround(call);
      const before = this.startName(pages);
      this.report('error', codes.argsNotLiteral, failed.node,
        `Arguments of "${field.name}" are what "${text}" returns${part}, and calls are not moved to where the query starts, where they are needed. ` +
        (pages?.kind === 'definition'
          ? `Take them as the definition's argument, (query, args) => ${passed}, and compute them where "${pages.name ?? DEFINE_QUERY}" is run: ` +
            `startQuery(${pages.name ?? DEFINE_QUERY}, ${text}).`
          : condition
          ? `Keep the result in a const before ${before} (const args = ${condition} ? ${text} : undefined;) and pass it where it is there: args ? ${passed} : ...`
          : `Keep the result in a const before ${before} (const args = ${text};) and pass it: ${passed}`),
        { recipe: pages?.kind === 'definition' ? 'definition-argument' : 'keep-call-result' });
      return undefined;
    }
    const text = this.text(failed.node);
    const member = /^[\w$.]+$/.test(text) ? text : `(${text})`;
    // The arguments it has (a class instance's, `this`'s too), else the required ones; a spread's
    // without those written after it, which win.
    const after = new Set<string>();
    const spread = failed.node.parent?.kind === k.SpreadAssignment ? failed.node.parent : undefined;
    if (spread?.parent.kind === k.ObjectLiteralExpression) {
      const properties = (spread.parent as Ast.ObjectLiteralExpression).properties;
      for (const property of properties.slice(properties.indexOf(spread as Ast.ObjectLiteralElementLike) + 1)) {
        const name = property.kind === k.SpreadAssignment ? undefined : property.name && this.nameOfProperty(property.name);
        if (name !== undefined) after.add(name);
      }
    }
    const own = this.checker.getPropertiesOfType(this.checker.getApparentType(failed.type)).map((property) => property.name).filter((name) => names.has(name));
    const shownNames = (own.length ? own : required.length ? required.map((arg) => arg.name) : field.args.slice(0, 2).map((arg) => arg.name)).filter((name) => !after.has(name));
    const listed = shownNames.map((name) => `${name}: ${member}.${name}`).join(', ');
    // (A spread with nothing left to write goes.)
    const written = (!failed.held && rewritten(failed.node, (spread) => (spread ? listed : `{ ${listed} }`))?.replace(/\{ , /, '{ ').replace(/, , /, ', ').replace(/, \}/, ' }')) ||
      `${this.text(call.expression)}({ ${listed} })`;
    this.report('error', codes.argsNotLiteral, same(failed.node, node) || failed.held ? value : failed.node,
      `Arguments of "${field.name}" must be an object literal, or a value whose type has only the arguments of "${field.name}" as properties ` +
      `(${field.args.map((arg) => `${arg.name}: ${String(arg.type)}`).join(', ')}), the required ones not optional, so the compiler can see each argument. ` +
      `"${text}"${part} is ${this.checker.typeToString(failed.type)}. Write them out: ${written}.`, { recipe: 'write-out' });
    return undefined;
  }

  /** The arguments the objects an arguments object may be hold, each with whether it may be missing (see `objectArguments`). */
  private heldArguments(objects: readonly ArgumentSide[]): Map<string, boolean> {
    const k = this.kind;
    const { SymbolFlags } = this.host.backend.sync;
    // Each argument any of them holds; missing where one of them may not hold it (a falsy side holds none).
    const held = new Map<string, boolean>();
    const sides = objects.filter((object) => object.node.kind !== k.ConditionalExpression);
    if (sides.some((object) => object.none)) {
      for (const object of sides) if (!object.none) for (const property of this.checker.getPropertiesOfType(object.type)) held.set(property.name, true);
      return held;
    }
    for (const object of sides) {
      for (const property of this.checker.getPropertiesOfType(object.type)) held.set(property.name, held.get(property.name) || !!(property.flags & SymbolFlags.Optional));
    }
    for (const name of held.keys()) {
      if (sides.some((object) => !this.facts.propertySymbol(object.type, name))) held.set(name, true);
    }
    return held;
  }
}
