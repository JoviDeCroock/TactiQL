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
import { CallbacksGiven, type CallbackFn } from './callbacks-given.ts';

export abstract class Entries extends CallbacksGiven {
  private entries = new Map<string, Entry | null>();
  protected functions: FnNode[] = [];
  private ownTypes: Set<string> | undefined;
  private boundNames: Map<string, string> | undefined;
  private propertyOrdinals: Map<string, string> | undefined;
  private nestedOrdinals: Map<string, string> | undefined;

  /** The names of types this module declares or imports from a module of the project (a relative path), by the syntax. */
  protected ownTypeNames(): ReadonlySet<string> {
    if (this.ownTypes) return this.ownTypes;
    const k = this.kind;
    const names = new Set<string>();
    for (const statement of this.sourceFile.statements) {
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
    return this.ownTypes = names;
  }

  /** The fragments a function owns, one per parameter slot that receives schema data. */
  entryOf(fn: FnNode): Entry | undefined {
    const key = keyOf(fn);
    let entry = this.entries.get(key);
    if (entry !== undefined) return entry ?? undefined;
    entry = null;
    this.entries.set(key, entry);

    // An inline comparator would take the component's name and create a second fragment for the same prop.
    const argument = this.outermost(fn);
    if (argument.parent?.kind === this.kind.CallExpression && same((argument.parent as Ast.CallExpression).arguments[1], argument) &&
        this.memoComparator(argument.parent as Ast.CallExpression)) return undefined;
    const callback = fn.body ? this.callbackOf(fn) : undefined;
    if (!fn.body || this.pagesOf(fn) || this.watchOf(fn) || this.refetchFromOf(fn) || (callback && !callback.bound) || this.reducerOf(fn)) return undefined;
    const { TypeFlags } = this.host.backend.sync;
    const slots: Slot[] = [];
    let name: string | undefined;
    let prefix: string | undefined;
    const add = (index: number, path: readonly string[], label: string, carried: readonly string[], node: Ast.Node, props?: Sync.Type) => {
      if (prefix === undefined) {
        name ??= callback?.bound ? this.boundName(fn as CallbackFn, callback.bound) : this.actionName(fn) ?? this.propertyOrdinal(fn) ?? this.nestedOrdinal(fn) ?? this.functionName(fn) ?? this.returnedName(fn) ?? this.elementName(fn) ?? this.defaultName(fn);
        if (!name) return;
        prefix = callback?.bound ? name : this.qualifiedName(name);
      }
      const on = this.schema.typeConditionFor(carried);
      if (!on) {
        // A prop of a union of props objects that is a schema type in one member and another in the next: what works instead.
        const members = props && this.unionPropWhy(props, label);
        const mixed = members ? undefined : this.mixedParameter(node);
        this.report('error', codes.typeCondition, node, members ? `${members}.`
          : `No GraphQL type covers ${mixed?.written ?? carried.join(' | ')}, so "${label}" cannot become a fragment.` +
            (mixed ? ` A value of ${mixed.union} is one or the other: tell which where it is read, and hand on that one.` : ''), { recipe: mixed ? 'narrow-by-type' : 'split-parameter' });
        return;
      }
      slots.push({ index, path, on, fragment: `${prefix}_${graphqlName(label)}` });
    };

    fn.parameters.forEach((parameter, index) => {
      if (parameter.dotDotDotToken) return;
      const paramName = parameter.name.kind === this.kind.Identifier ? (parameter.name as Ast.Identifier).text : undefined;
      if (paramName === 'this') return;
      const type = this.parameterDataType(fn, parameter);
      const relevant = TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection | TypeFlags.TypeParameter;
      if (!(type.flags & relevant)) return;
      const carried = this.facts.carried(type);
      if (carried.length) {
        add(index, [], paramName ?? `arg${index}`, carried, parameter);
        return;
      }
      for (const slot of this.recordSlots(type)) add(index, [slot.name], slot.name, slot.carried, parameter, type);
      const projected = this.projectedSlots(type);
      const held = new Map<string, boolean>();
      for (const slot of projected) {
        const member = slot.path[0]!;
        if (!held.has(member)) held.set(member, this.projectionHeld(fn, parameter, member));
        if (held.get(member)) add(index, slot.path, slot.path.join('_'), slot.carried, parameter);
      }
    });

    if (!slots.length) return undefined;
    entry = { file: this.file, name: name!, slots };
    this.entries.set(key, entry);
    return entry;
  }

  /**
   * How a parameter typed by several schema types is written (`Order | ErrorResult`), and the union or interface whose
   * values are of each of them (a mutation's result): the caller has one of those, and can tell which it is.
   */
  private mixedParameter(node: Ast.Node): { written: string; union: string } | undefined {
    let written = node.kind === this.kind.Parameter ? (node as Ast.ParameterDeclaration).type : undefined;
    while (written?.kind === this.kind.ParenthesizedType) written = (written as Ast.ParenthesizedTypeNode).type;
    if (written?.kind !== this.kind.UnionType) return undefined;
    const members = (written as Ast.UnionTypeNode).types.map((member) => this.carriedAt(member)).filter((member) => member.length);
    const union = this.schema.mixing(members);
    return union === undefined ? undefined : { written: this.text(written), union };
  }

  /**
   * Name of a function literal handed to a project function that calls it:
   * `<Module>_<function>_<prop or callee>`, with an ordinal when the function hands over
   * more than one under that name. Only syntax goes into it.
   */
  private boundName(fn: CallbackFn, bound: BoundSite): string {
    const bases = this.boundBases();
    return bases.get(keyOf(fn)) ?? `${this.qualifiedName(this.ownerName(fn))}_${graphqlName(bound.path[0] ?? this.calleeText(bound.node))}`;
  }

  /**
   * The name of a function literal or method written as a property (`{ cell: (todo) =>
   * ... }`, `{ cell(todo) { ... } }`, `cells.cell = (todo) => ...`) when another one before it in this module goes by the
   * same name: with an ordinal, `cell_2`, so the items of a list of them (`[{ cell: ... },
   * { cell: ... }]`) each own a fragment. Only syntax goes into it.
   */
  private propertyOrdinal(fn: FnNode): string | undefined {
    const k = this.kind;
    const named = (candidate: FnNode): string | undefined => {
      if (candidate.kind === k.MethodDeclaration && candidate.parameters.length && candidate.parent?.kind === k.ObjectLiteralExpression) return this.functionName(candidate);
      if (!this.isFunctionLiteral(candidate) || !candidate.parameters.length) return undefined;
      let node: Ast.Node = candidate;
      while (node.parent && (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.AsExpression || node.parent.kind === k.SatisfiesExpression)) node = node.parent;
      return node.parent?.kind === k.PropertyAssignment || node.parent?.kind === k.BinaryExpression ? this.functionName(candidate) : undefined;
    };
    const name = named(fn);
    if (name === undefined) return undefined;
    if (!this.propertyOrdinals) {
      this.propertyOrdinals = new Map();
      const counts = new Map<string, number>();
      this.prepare();
      for (const other of [...this.functions].sort((a, b) => a.pos - b.pos)) {
        const base = named(other);
        if (base === undefined) continue;
        const ordinal = (counts.get(base) ?? 0) + 1;
        counts.set(base, ordinal);
        if (ordinal > 1) this.propertyOrdinals.set(keyOf(other), `${base}_${ordinal}`);
      }
    }
    return this.propertyOrdinals.get(keyOf(fn));
  }

  /**
   * The name of a function written inside another one (`const show = (t: Todo) => ...` of a component) where one before it in
   * this module, or one of the module itself, has the same name and gets data in a parameter written the same: with an
   * ordinal, `show_2`, so that two components may each have their `show`, and one call be given two functions in place. One a
   * factory gives back (`const show = useMemo(() => (t: Todo) => ..., [])`) goes by the factory's name (see `returnedName`).
   */
  private nestedOrdinal(fn: FnNode): string | undefined {
    if (!this.nestedOrdinals) {
      this.nestedOrdinals = new Map();
      const groups = new Map<string, FnNode[]>();
      const inside = (each: FnNode) => {
        for (let node = each.parent; node; node = node.parent) if (this.isFnNode(node)) return true;
        return false;
      };
      this.prepare();
      for (const other of [...this.functions].sort((a, b) => Number(inside(a)) - Number(inside(b)) || a.pos - b.pos)) {
        const name = other.body && other.parameters.length && other.kind !== this.kind.MethodDeclaration ? this.functionName(other) ?? this.returnedName(other) : undefined;
        if (name !== undefined) groups.set(name, [...groups.get(name) ?? [], other]);
      }
      const holds = (type: Sync.Type) => this.facts.carried(type).length > 0 || this.typeHolds(type);
      // The names its slots may have: a parameter's, or those of the properties of one that is no data itself (props).
      const labels = (each: FnNode) => each.parameters.flatMap((parameter) => {
        const type = this.parameterDataType(each, parameter);
        return !holds(type) ? [] : this.facts.carried(type).length ? [this.text(parameter.name)] : this.checker.getPropertiesOfType(type).map((property) => property.name);
      });
      for (const [name, group] of groups) {
        if (group.length < 2 || !inside(group.at(-1)!)) continue;
        const before: { labels: readonly string[]; ordinal: number }[] = [];
        for (const each of group) {
          const own = this.propertyOrdinal(each) ? [] : labels(each);
          if (!own.length) continue;
          const ordinal = 1 + Math.max(0, ...before.filter((other) => other.labels.some((label) => own.includes(label))).map((other) => other.ordinal));
          before.push({ labels: own, ordinal });
          if (ordinal > 1 && inside(each)) this.nestedOrdinals.set(keyOf(each), `${name}_${ordinal}`);
        }
      }
    }
    return this.nestedOrdinals.get(keyOf(fn));
  }

  /** The named function a node is in, or the module. */
  protected ownerName(node: Ast.Node): string | undefined {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (!this.isFnNode(parent)) continue;
      const name = this.functionName(parent);
      if (name) return name;
    }
    return undefined;
  }

  /** `boundName` of every function literal handed to a call or JSX element, in source order. */
  private boundBases(): ReadonlyMap<string, string> {
    if (this.boundNames) return this.boundNames;
    const names = new Map<string, string>();
    const ordinals = new Map<string, number>();
    this.prepare();
    for (const fn of this.functions) {
      if (!this.isFunctionLiteral(fn)) continue;
      const site = this.callbackSite(fn);
      if (!site) continue;
      const base = `${this.qualifiedName(this.ownerName(fn))}_${graphqlName(site.name ?? this.calleeText(site.node))}`;
      const ordinal = (ordinals.get(base) ?? 0) + 1;
      ordinals.set(base, ordinal);
      names.set(keyOf(fn), ordinal > 1 ? `${base}_${ordinal}` : base);
    }
    return (this.boundNames = names);
  }

  /**
   * For `print --fixture` of a screen: the props the first function of this module named
   * `name` must be given (its first parameter's properties that are not optional), each with
   * its type as written and a value of that type to start from (`''`-like strings, `0`,
   * `false`, a literal's first member, `[]`, `{}` for an object of optional properties,
   * `() => {}`), undefined where there is none to write.
   */
  propsOf(name: string): { name: string; type: string; value?: string }[] {
    const { SymbolFlags } = this.host.backend.sync;
    let fn: FnNode | undefined;
    const visit = (node: Ast.Node): void => {
      if (!fn && this.isFnNode(node) && this.functionName(node) === name) fn = node;
      if (!fn) node.forEachChild(visit);
    };
    visit(this.sourceFile);
    const parameter = fn?.parameters[0];
    if (!parameter) return [];
    const type = this.checker.getNonNullableType(this.typeAt(parameter));
    const properties = this.checker.getPropertiesOfType(type).filter((property) => !(property.flags & SymbolFlags.Optional) && property.name !== 'children' && property.name !== 'key');
    if (!properties.length || properties.length > 32) return [];
    const types = this.facts.typesOfSymbols(properties);
    return properties.map((property, index) => {
      const value = this.valueOfType(types[index]!, property.name);
      return { name: property.name, type: this.checker.typeToString(types[index]!), ...(value !== undefined ? { value } : {}) };
    });
  }

  /** A value of a type, to start a test from (see `propsOf`). */
  private valueOfType(type: Sync.Type, name: string, depth = 0): string | undefined {
    const { TypeFlags, SignatureKind, SymbolFlags } = this.host.backend.sync;
    if (depth > 4) return undefined;
    if (type.flags & TypeFlags.StringLiteral) return JSON.stringify((type as Sync.StringLiteralType).value).replace(/^"|"$/g, "'");
    if (type.flags & TypeFlags.NumberLiteral) return String((type as Sync.NumberLiteralType).value);
    if (type.flags & TypeFlags.BooleanLiteral) return this.checker.typeToString(type);
    if (type.flags & TypeFlags.String) return `'${name}'`;
    if (type.flags & TypeFlags.Number) return '0';
    if (type.flags & TypeFlags.Boolean) return 'false';
    if (type.flags & (TypeFlags.Null | TypeFlags.Undefined)) return this.checker.typeToString(type);
    if (type.flags & TypeFlags.Union) {
      const members = (type as Sync.UnionOrIntersectionType).getTypes();
      const present = members.filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined)));
      for (const member of present.length ? present : members) {
        const value = this.valueOfType(member, name, depth + 1);
        if (value !== undefined) return value;
      }
      return undefined;
    }
    if (!(type.flags & TypeFlags.Object)) return undefined;
    if (this.checker.getSignaturesOfType(type, SignatureKind.Call).length) return '() => {}';
    if (this.facts.isArray(type) || this.checker.isTupleType(type)) return '[]';
    const properties = this.checker.getPropertiesOfType(type);
    return properties.every((property) => property.flags & SymbolFlags.Optional) ? '{}' : undefined;
  }

  /**
   * For `print --fixture` of a screen: the operations started in the functions of this
   * module named `name`, and the functions and definitions they render or call (JSX tags,
   * callees, and what calls are given: `startQuery(todo, id)`), by the module and name
   * that declares them, to follow in turn. Undefined when no function has that name.
   */
  screenOf(name: string): { operations: OperationIR[]; references: { file: string; name: string; definition: boolean }[] } | undefined {
    const k = this.kind;
    const fns: FnNode[] = [];
    const visit = (node: Ast.Node): void => {
      if (this.isFnNode(node) && this.functionName(node) === name) fns.push(node);
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    if (!fns.length) return undefined;
    const operations = this.operations.filter((operation) => fns.some((fn) => operation.start >= fn.pos && operation.end <= fn.end));
    const references = new Map<string, { file: string; name: string; definition: boolean }>();
    const follow = (identifier: Ast.Node) => {
      const declaration = this.declarationOf(identifier);
      if (!declaration) return;
      const file = declaration.getSourceFile().fileName;
      let target: Ast.Node | undefined = declaration;
      if (declaration.kind === k.VariableDeclaration) {
        let init = (declaration as Ast.VariableDeclaration).initializer;
        while (init && this.isWrapper(init)) init = (init as Ast.ParenthesizedExpression).expression;
        const variable = this.nameOfProperty((declaration as Ast.VariableDeclaration).name);
        if (!init || !variable) return;
        if (init.kind === k.CallExpression) {
          const callee = this.skipOuter((init as Ast.CallExpression).expression);
          const calleeName = callee.kind === k.Identifier ? (callee as Ast.Identifier).text : callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : '';
          // A definition: its operation. A wrapper (`memo(() => ...)`): the component it wraps.
          if (calleeName === DEFINE_QUERY || calleeName === DEFINE_PAGES) return void references.set(`${file}#${variable}#d`, { file, name: variable, definition: true });
          target = (init as Ast.CallExpression).arguments.find((argument) => this.isFnNode(this.skipOuter(argument)));
          if (target) return void references.set(`${file}#${variable}`, { file, name: variable, definition: false });
          return;
        }
        target = this.isFnNode(init) ? init : undefined;
        if (target) references.set(`${file}#${variable}`, { file, name: variable, definition: false });
        return;
      }
      if (this.isFnNode(declaration)) {
        const fnName = this.functionName(declaration);
        if (fnName) references.set(`${file}#${fnName}`, { file, name: fnName, definition: false });
      }
    };
    const walk = (node: Ast.Node): void => {
      if (node.kind === k.JsxSelfClosingElement || node.kind === k.JsxOpeningElement) {
        const tag = (node as Ast.JsxOpeningElement).tagName;
        if (tag.kind === k.Identifier && /^[A-Z]/.test((tag as Ast.Identifier).text)) follow(tag);
      } else if (node.kind === k.CallExpression) {
        const call = node as Ast.CallExpression;
        const callee = this.skipOuter(call.expression);
        if (callee.kind === k.Identifier) follow(callee);
        for (const argument of call.arguments) if (this.skipOuter(argument).kind === k.Identifier) follow(this.skipOuter(argument));
      }
      node.forEachChild(walk);
    };
    for (const fn of fns) if (fn.body) walk(fn.body);
    return { operations, references: [...references.values()] };
  }
}
