/**
 * The schema type of a parameter, by its annotation or by what it is called with.
 */
import type { CallLike, FnNode, SinkContext } from '../analysis-types.ts';
import { ELEMENT } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { writtenGeneric } from '../written-generic.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { Comparators } from './comparators.ts';

/** Types made of another, which a parameter written with one of a type of the project is typed by too (`Pick<Item, 'text'>`). */
const UTILITY_TYPES = new Set(['Pick', 'Omit', 'Partial', 'Required', 'Readonly', 'NonNullable', 'Parameters']);

export abstract class ParameterTypes extends Comparators {
  private dataTypes = new Map<string, Sync.Type>();
  private handed: Map<string, Ast.Identifier[]> | undefined;
  private retyped: Set<string> | undefined;
  /** A type parameter's base constraint; any other type as it is (in `ExpectedTypes`). */
  protected abstract constraintOf(type: Sync.Type): Sync.Type;
  /** `expectedAt` for a path into the argument: property names, and `ELEMENT` for the items of a list (in `ExpectedTypes`). */
  protected abstract expectedAtPath(context: SinkContext, index: number, path: readonly string[], expression: Ast.Node): Sync.Type | undefined;
  /** Whether a type is or holds a type parameter, through unions, type arguments and plain object types (4 levels) (in `LooseValues`). */
  protected abstract mentionsTypeParameter(type: Sync.Type, depth: number): boolean;
  /** A call or JSX element whose callee is declared outside the project, or cannot be told (in `CallbacksGiven`). */
  protected abstract isExternalCallLike(node: CallLike): boolean;
  /** The names of types this module declares or imports from a module of the project (a relative path), by the syntax (in `Entries`). */
  protected abstract ownTypeNames(): ReadonlySet<string>;

  /**
   * A plain object with a member that holds a type parameter (`{ readonly nodes: readonly T[] }`, `Connection<T>`): each
   * member read of it is a member of what the caller passes. Not a function, a class or a library's container.
   */
  protected holdsGenericData(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const object = this.withoutNullish(type);
    if (!(object.flags & TypeFlags.Object) || this.facts.isList(object) || this.facts.callSignaturesOf(object).length) return false;
    if (object.getSymbol()?.declarations.some((declaration) => isExternalPath(declaration.path) || declaration.kind === this.kind.ClassDeclaration)) return false;
    return this.mentionsTypeParameter(object, 0);
  }

  /** A use of the props object a prop typed with some fields is read from (see `projectionHeld`): its member read as the prop, others read, spread on to an element, or taken apart. */
  protected propsUseHeld(node: Ast.Node, member: string, bound: Set<string>): boolean {
    const k = this.kind;
    const outer = this.outermost(node);
    const parent = outer.parent;
    if (!parent) return false;
    if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, outer)) {
      return (parent as Ast.PropertyAccessExpression).name.text !== member || this.projectionUseHeld(parent);
    }
    if (parent.kind === k.JsxSpreadAttribute) return true;
    if (parent.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).name.kind === k.ObjectBindingPattern) {
      for (const element of ((parent as Ast.VariableDeclaration).name as Ast.ObjectBindingPattern).elements) {
        const local = element.name;
        if (element.dotDotDotToken || !local) return false;
        const key = element.propertyName ?? local;
        if (key.kind === k.Identifier && (key as Ast.Identifier).text === member && local.kind === k.Identifier) bound.add((local as Ast.Identifier).text);
      }
      return true;
    }
    return this.projectCallArgument(outer);
  }

  /**
   * The type of what a parameter is given: its own, or, for one the app types by the fields it reads (`(t: { details: {
   * summary: string } }) => ...`, an interface, a `Pick`) where the place the function is handed to calls it with schema
   * data (a listener `(v: E[K]) => void` of a `Bus<{ pick: Todo }>`, an item of a list of `(t: Todo) => string`), the type
   * that place gives it. What it reads is then read of that data: followed where the place calls it, or said where nothing
   * does (TACTIQL1020), never lost to the plain type.
   */
  protected parameterDataType(fn: FnNode, parameter: Ast.ParameterDeclaration): Sync.Type {
    const key = keyOf(parameter);
    const known = this.dataTypes.get(key);
    if (known) return known;
    const own = this.typeAt(parameter);
    const found = this.contextualData(fn, parameter, own) ?? own;
    this.dataTypes.set(key, found);
    return found;
  }

  /**
   * The schema types a node's value carries; for a use of a parameter typed by the plain values it reads, those of the
   * data the place it is handed to gives it (`readText(t)` in `(t: { text: string }) => readText(t)` on a bus of todos
   * hands a todo on), as for the parameter itself (see `parameterDataType`).
   */
  protected override carriedAt(node: Ast.Node): readonly string[] {
    const own = super.carriedAt(node);
    if (own.length || node.kind !== this.kind.Identifier || !this.retypedNames().has((node as Ast.Identifier).text) || this.isDeclarationName(node)) return own;
    const parameter = this.parameterNamed(node as Ast.Identifier);
    return parameter ? this.facts.carried(this.parameterDataType(parameter.parent as FnNode, parameter)) : own;
  }

  /** The parameter a name refers to, by the syntax: one of the nearest function around it that declares it. */
  private parameterNamed(name: Ast.Identifier): Ast.ParameterDeclaration | undefined {
    for (let node = name.parent; node; node = node.parent) {
      if (!this.isFnNode(node)) continue;
      const parameter = (node as FnNode).parameters.find((each) => each.name.kind === this.kind.Identifier && (each.name as Ast.Identifier).text === name.text);
      if (parameter) return parameter;
    }
    return undefined;
  }

  /**
   * The names of parameters this module may read as the data their function is handed (see `placesHandedTo`): typed by
   * plain values of the schema's fields, or untyped in a function a typed `const` holds. Only syntax goes into it.
   */
  private retypedNames(): ReadonlySet<string> {
    if (this.retyped) return this.retyped;
    const k = this.kind;
    const names = new Set<string>();
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.Parameter) {
        const parameter = node as Ast.ParameterDeclaration;
        const holder = this.outermost(parameter.parent).parent;
        if (parameter.name.kind === k.Identifier && (parameter.type ? this.plainTypeNode(parameter.type, 0)
          : holder?.kind === k.VariableDeclaration && !!(holder as Ast.VariableDeclaration).type)) names.add((parameter.name as Ast.Identifier).text);
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    return this.retyped = names;
  }

  private contextualData(fn: FnNode, parameter: Ast.ParameterDeclaration, own: Sync.Type): Sync.Type | undefined {
    const { TypeFlags } = this.host.backend.sync;
    if (parameter.dotDotDotToken || !(own.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union))) return undefined;
    // (The syntax first: most functions are handed nowhere, or take a parameter of a type of a library.)
    const places = this.placesHandedTo(fn, parameter);
    // (A list of them only for a function written in place: one handed by name is followed with the rows where it goes, see
    // `followHanded`.)
    if (!places.length || (this.facts.isList(own) && !places.every((place) => same(this.skipOuter(place.node), fn)))) return undefined;
    const index = fn.parameters.findIndex((candidate) => same(candidate, parameter));
    if (index < 0) return undefined;
    let typed: boolean | undefined;
    // (A type that holds the data already is read as it is: asked only once the place gives it the data.)
    const read = (given: Sync.Type) => {
      typed ??= this.facts.carried(own).length > 0 || this.recordSlots(own).length > 0 || this.heldTypenames(own).length > 0;
      return typed ? undefined : given;
    };
    for (const place of places) {
      if (!this.genericPlace(place.node, index, place.member)) continue;
      if (place.named && !this.refersTo(place.named.declared, place.named.use)) continue;
      let context = this.checker.getContextualType(place.node as Ast.Expression);
      if (context && place.member !== undefined) context = this.facts.propertyType(this.withoutNullish(context), place.member);
      if (!context) continue;
      for (const signature of this.facts.callSignaturesOf(this.withoutNullish(context))) {
        const given = this.facts.parameterType(signature, index);
        // Rows that hold the data in a member (`{ todo: Todo }`) at a project callee: that callee's body is followed with
        // them (see `followThroughGeneric`), which finds the reads of the function's own type.
        const parent = place.node.parent;
        if (!this.facts.carried(given).length && !(this.recordSlots(given).length && parent && this.isCallLike(parent) && this.isExternalCallLike(parent))) continue;
        return read(given);
      }
      const alongside = this.dataAlongside(place.node, place.member, index);
      if (alongside) return read(alongside);
    }
    return undefined;
  }

  /**
   * Where a function is handed on as a value, for the type each place gives it: a function literal where it is written
   * (an argument, an element, a property, a prop), or each use of the name it is declared or held by that hands it on;
   * a method of an object literal, the object at the method's name. None for a parameter whose type is written as no
   * plain values of the schema's fields (see `plainTypeNode`), or left to what holds the function where nothing does.
   * Only syntax goes into it until a name is handed on.
   */
  private placesHandedTo(fn: FnNode, parameter: Ast.ParameterDeclaration): { node: Ast.Node; member?: string; named?: { declared: Ast.Identifier; use: Ast.Identifier } }[] {
    const k = this.kind;
    const plain = !!parameter.type && this.plainTypeNode(parameter.type, 0);
    if (fn.kind === k.MethodDeclaration) {
      const name = this.nameOfProperty((fn as Ast.MethodDeclaration).name);
      return plain && fn.parent?.kind === k.ObjectLiteralExpression && name !== undefined ? [{ node: this.outermost(fn.parent), member: name }] : [];
    }
    let name: Ast.Node | undefined;
    if (fn.kind === k.FunctionDeclaration) name = plain ? (fn as Ast.FunctionDeclaration).name : undefined;
    else if (this.isFunctionLiteral(fn)) {
      const outer = this.outermost(fn);
      const holder = outer.parent;
      if (holder?.kind === k.VariableDeclaration && same((holder as Ast.VariableDeclaration).initializer, outer)) {
        // (Untyped, typed by what holds it: `const h: On<{ text: string }> = (t) => ...`.)
        if (plain || (!parameter.type && !!(holder as Ast.VariableDeclaration).type)) name = (holder as Ast.VariableDeclaration).name;
      } else if (plain && this.handedPosition(outer)) {
        return [{ node: outer }];
      }
    }
    if (name?.kind !== k.Identifier) return [];
    // (Uses of the name by the syntax: `contextualData` asks which are references to this function only of one it takes.)
    return (this.handedNames().get((name as Ast.Identifier).text) ?? []).filter((use) => !same(use, name))
      .map((use) => ({ node: this.outermost(use), named: { declared: name as Ast.Identifier, use } }));
  }

  /** Whether `use` is a reference to the binding `declared` names, in this module. */
  private refersTo(declared: Ast.Identifier, use: Ast.Identifier): boolean {
    const symbol = this.symbolAt(declared);
    return !!symbol && this.referencesTo(symbol).some((handle) => same(handle.resolve(), use));
  }

  /**
   * Whether a function is handed to a function of the project that declares the parameter it calls it with as one of
   * its type parameters (`on<K extends keyof E>(key: K, handler: (value: E[K]) => void)`, `formatAll<V>(formats: { [key:
   * string]: (value: V) => string }, value: V)`), through the objects and lists it is in: such a callee hands it data it
   * was given, which no call of it there shows. Not a callee that declares the data's own type (`renderItem: (todo:
   * Todo) => ...`): its calls of the function with data are followed, and select what the function's own type names
   * (see `spreadEach`); nor a library's, which does that where the rows go for a function handed by name, nor a place
   * in no call.
   */
  private genericPlace(node: Ast.Node, index: number, member?: string): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const found = this.placeCall(node, member);
    if (!found) return false;
    const { call: parent, at, path } = found;
    // A library's: one written in place as its argument gets what the library is given alongside (`todos.map((t: {
    // text: string }) => t.text)`: was nothing read), as one written untyped does (see `callbackAt`).
    // (Only where the call is given the data, its receiver or another argument: `flags.some((e: Flag) => ...)` of plain
    // objects asks the checker nothing more.)
    if (this.isExternalCallLike(parent)) {
      if (path.length || !this.isFunctionLiteral(this.skipOuter(node))) return false;
      const receiver = parent.kind === k.CallExpression ? this.calleeMember((parent as Ast.CallExpression).expression)?.receiver : undefined;
      return [receiver, ...((parent as Ast.CallExpression).arguments ?? [])].some((given) => !!given && !same(given, at) && this.carriedAt(given).length > 0);
    }
    const argument = parent.kind === k.CallExpression || parent.kind === k.NewExpression ? ((parent as Ast.CallExpression).arguments ?? []).findIndex((each) => same(each, at)) : 0;
    if (argument < 0) return false;
    const callee = this.calleeFunction(parent);
    // By the type written there where it says (see `writtenGeneric`), else by the checker's.
    const written = callee?.parameters[argument]?.type ? writtenGeneric(this.kind, (name) => this.nameOfProperty(name), callee, callee.parameters[argument]!.type!, path, index) : undefined;
    if (written !== undefined) return written;
    const context = { node: parent, fn: callee, entry: undefined };
    const declared = this.expectedAtPath(context, argument, path, node) ?? this.indexedAtPath(this.expectedAtPath(context, argument, [], node), path);
    const callable = declared && this.constraintOf(this.withoutNullish(declared));
    const signatures = callable ? this.facts.callSignaturesOf(callable) : [];
    return signatures.length > 0 && signatures.every((signature) => {
      const given = this.facts.parameterType(signature, index);
      return this.isGenericData(given) || !!(given.flags & (TypeFlags.IndexedAccess | TypeFlags.Conditional)) || this.mentionsTypeParameter(given, 0);
    });
  }

  /**
   * The call a value is handed to through the objects, lists and props it stands in, with its argument (or the element)
   * and the path to the value in it; `member` starts the path (a method of an object literal, at the object).
   */
  private placeCall(node: Ast.Node, member: string | undefined): { call: CallLike; at: Ast.Node; path: string[] } | undefined {
    const k = this.kind;
    const path: string[] = member === undefined ? [] : [member];
    let at = node;
    for (let depth = 0; at.parent && depth < 12; at = at.parent, depth++) {
      const parent = at.parent;
      if (this.isCallLike(parent)) return { call: parent, at, path };
      if (parent.kind === k.PropertyAssignment) {
        const name = this.nameOfProperty((parent as Ast.PropertyAssignment).name);
        if (name === undefined) return undefined;
        path.unshift(name);
      } else if (parent.kind === k.ShorthandPropertyAssignment) {
        path.unshift(((parent as Ast.ShorthandPropertyAssignment).name as Ast.Identifier).text);
      } else if (parent.kind === k.ArrayLiteralExpression) {
        path.unshift(ELEMENT);
      } else if (parent.kind === k.JsxAttribute) {
        const name = (parent as Ast.JsxAttribute).name;
        if (name.kind !== k.Identifier) return undefined;
        path.unshift((name as Ast.Identifier).text);
      } else if (![k.ObjectLiteralExpression, k.ParenthesizedExpression, k.AsExpression, k.SatisfiesExpression, k.JsxExpression, k.JsxAttributes].includes(parent.kind)) {
        return undefined;
      }
    }
    return undefined;
  }

  /**
   * At a generic place whose type parameter the checker inferred from the function's own parameter type (a method
   * signature's parameters are bivariant: `run<V>(config: { get(value: V): string }, value: V)` given `{ get: (t: {
   * text: string }) => ... }` and a todo infers `V` as `{ text: string }`), the data the call hands alongside for that
   * type parameter: the argument of each other parameter the callee types as it.
   */
  private dataAlongside(node: Ast.Node, member: string | undefined, index: number): Sync.Type | undefined {
    const found = this.placeCall(node, member);
    if (!found || this.isExternalCallLike(found.call) || (found.call.kind !== this.kind.CallExpression && found.call.kind !== this.kind.NewExpression)) return undefined;
    const args = (found.call as Ast.CallExpression).arguments;
    const argument = args.findIndex((each) => same(each, found.at));
    const callee = argument < 0 ? undefined : this.calleeFunction(found.call);
    const parameter = callee?.parameters[argument];
    if (!callee || !parameter) return undefined;
    const declared = this.indexedAtPath(this.typeAt(parameter), found.path);
    const callable = declared && this.withoutNullish(declared);
    for (const signature of callable ? this.facts.callSignaturesOf(callable) : []) {
      const wanted = this.withoutNullish(this.facts.parameterType(signature, index));
      if (!wanted.isTypeParameter()) continue;
      for (const [other, each] of callee.parameters.entries()) {
        const given = args[other];
        if (other === argument || !given || each.dotDotDotToken || this.withoutNullish(this.typeAt(each)).id !== wanted.id) continue;
        const type = this.typeAt(given);
        if (this.facts.carried(type).length) return type;
      }
    }
    return undefined;
  }

  /**
   * Whether a parameter type is one of a function's own type parameters (`item: T`), or with `list` a list of one
   * (`items: readonly T[]`): what a generic helper hands a callback typed so is what its caller gave it.
   */
  protected ownTypeParameterAt(owner: { readonly typeParameters?: Ast.NodeArray<Ast.TypeParameterDeclaration> }, type: Sync.Type, list?: boolean): boolean {
    const own = (each: Sync.Type) => each.isTypeParameter() && !!owner.typeParameters?.some((declared) => this.typeAt(declared.name).id === each.id);
    const bare = this.withoutNullish(type);
    if (!list) return own(bare);
    if (!this.facts.isList(bare)) return false;
    const items = this.listItemTypes(bare);
    return items.length > 0 && items.every((item) => own(this.withoutNullish(item)));
  }

  /**
   * Whether a call of a function of the project calls the function handed as `input` with the data handed alongside, as a
   * library's list method does: its parameter there is a function whose parameters its own type parameters type
   * (`each<T>(items: readonly T[], show: (item: T) => unknown)`, or `show: (items: readonly T[]) => unknown`). Its body
   * calls it with what it was given (see `callbackParameter`), so what is handed there is judged at this call.
   */
  protected helperCalls(node: CallLike, input: { readonly index: number; readonly name: string | undefined; readonly nested?: readonly string[] }): boolean {
    if (input.name !== undefined || input.nested || !this.isCallLike(node)) return false;
    // (No function handed there, `useForm(initial, undefined, options)`: nothing to judge.)
    const argument = node.kind === this.kind.CallExpression ? (node as Ast.CallExpression).arguments[input.index] : undefined;
    const bare = argument && this.skipOuter(argument);
    if (bare && (bare.kind === this.kind.NullKeyword || (bare.kind === this.kind.Identifier && (bare as Ast.Identifier).text === 'undefined'))) return false;
    if (this.isExternalCallLike(node)) return false;
    const callee = this.calleeFunction(node);
    const parameter = callee?.typeParameters?.length ? callee.parameters[input.index] : undefined;
    if (!callee || !parameter?.type || parameter.dotDotDotToken) return false;
    return this.callbackTypedByOwn(callee, parameter.type, undefined);
  }

  /**
   * By the syntax alone (asks the checker nothing): whether a type written for a parameter of `owner` is a function type,
   * also beside `undefined` or `null`, whose parameter `at` (any, when undefined) is one of `owner`'s own type parameters,
   * or a list of one (`(item: T) => R`, `(items: readonly T[]) => R`); with `list`, only a list of one.
   */
  protected callbackTypedByOwn(owner: { readonly typeParameters?: Ast.NodeArray<Ast.TypeParameterDeclaration> }, type: Ast.TypeNode, at: number | undefined, list?: boolean): boolean {
    const k = this.kind;
    const own = new Set((owner.typeParameters ?? []).map((declared) => declared.name.text));
    if (!own.size) return false;
    const named = (type: Ast.TypeNode | undefined, items: boolean): boolean => {
      if (!type) return false;
      if (type.kind === k.ParenthesizedType) return named((type as Ast.ParenthesizedTypeNode).type, items);
      if (type.kind === k.TypeOperator) return items && named((type as Ast.TypeOperatorNode).type, items);
      if (type.kind === k.ArrayType) return items && named((type as Ast.ArrayTypeNode).elementType, false);
      if (type.kind !== k.TypeReference) return false;
      const reference = type as Ast.TypeReferenceNode;
      const name = reference.typeName.kind === k.Identifier ? (reference.typeName as Ast.Identifier).text : undefined;
      if (name === 'Array' || name === 'ReadonlyArray') return items && named(reference.typeArguments?.[0], false);
      return !items && name !== undefined && own.has(name) && !reference.typeArguments?.length;
    };
    const callable = (type: Ast.TypeNode): boolean => {
      if (type.kind === k.ParenthesizedType) return callable((type as Ast.ParenthesizedTypeNode).type);
      if (type.kind === k.UnionType) {
        const members = (type as Ast.UnionTypeNode).types.filter((member) => member.kind !== k.UndefinedKeyword &&
          !(member.kind === k.LiteralType && (member as Ast.LiteralTypeNode).literal.kind === k.NullKeyword));
        return members.length === 1 && callable(members[0]!);
      }
      if (type.kind !== k.FunctionType) return false;
      const parameters = (type as Ast.FunctionTypeNode).parameters;
      return parameters.some((each, index) => (at === undefined || index === at) && !each.dotDotDotToken &&
        (list ? named(each.type, true) : named(each.type, false) || (at === undefined && named(each.type, true))));
    };
    return callable(type);
  }

  /** A path into a type that also goes through its index signatures (`{ [key: string]: (value: V) => string }`). */
  private indexedAtPath(type: Sync.Type | undefined, path: readonly string[]): Sync.Type | undefined {
    const { IndexKind } = this.host.backend.sync;
    for (const segment of path) {
      if (!type) return undefined;
      type = this.withoutNullish(this.constraintOf(type));
      type = segment === ELEMENT ? this.checker.getIndexTypeOfType(type, IndexKind.Number) :
        this.facts.propertyType(type, segment) ?? this.checker.getIndexTypeOfType(type, IndexKind.String);
    }
    return type;
  }

  /** Whether an expression is handed on where it stands: an argument, an element of a list, a property's value, a prop. */
  private handedPosition(node: Ast.Node): boolean {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return false;
    if (this.isCallLike(parent)) return (parent.arguments ?? []).some((argument) => same(argument, node));
    if (parent.kind === k.PropertyAssignment) return same((parent as Ast.PropertyAssignment).initializer, node);
    return parent.kind === k.ArrayLiteralExpression || parent.kind === k.JsxExpression || parent.kind === k.ShorthandPropertyAssignment;
  }

  /** The names this module hands on where they stand (see `handedPosition`), by the syntax alone. */
  private handedNames(): ReadonlyMap<string, readonly Ast.Identifier[]> {
    if (this.handed) return this.handed;
    const k = this.kind;
    const names = new Map<string, Ast.Identifier[]>();
    const add = (name: Ast.Identifier) => {
      const uses = names.get(name.text);
      if (uses) uses.push(name);
      else names.set(name.text, [name]);
    };
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.Identifier && !this.isDeclarationName(node) && this.handedPosition(this.outermost(node))) add(node as Ast.Identifier);
      if (node.kind === k.ShorthandPropertyAssignment) add((node as Ast.ShorthandPropertyAssignment).name as Ast.Identifier);
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    return this.handed = names;
  }

  /**
   * Whether a parameter's type is written as plain values of the schema's fields: an object type naming one of them
   * (`{ text: string }`), a type of the project (an interface, an alias, of this module or imported from it), or one made
   * of those (`Pick<Item, 'text'>`, an intersection, a union). Not a type of a library (`ChangeEvent<HTMLInputElement>`,
   * `React.MouseEvent`), nor a list or a primitive written so.
   */
  private plainTypeNode(type: Ast.TypeNode, depth: number): boolean {
    const k = this.kind;
    if (depth > 4) return false;
    switch (type.kind) {
      case k.TypeLiteral:
        return (type as Ast.TypeLiteralNode).members.some((member) => {
          const name = this.nameOfProperty((member as { name?: Ast.Node }).name);
          return name !== undefined && this.schema.isFieldName(name);
        });
      case k.ParenthesizedType:
        return this.plainTypeNode((type as Ast.ParenthesizedTypeNode).type, depth + 1);
      // A list of them (`readonly { text: string }[]`): handed a list of the data.
      case k.ArrayType:
        return this.plainTypeNode((type as Ast.ArrayTypeNode).elementType, depth + 1);
      case k.TypeOperator:
        return this.plainTypeNode((type as Ast.TypeOperatorNode).type, depth + 1);
      case k.IntersectionType:
      case k.UnionType:
        return (type as Ast.UnionTypeNode).types.some((member) => this.plainTypeNode(member, depth + 1));
      case k.TypeReference: {
        const reference = type as Ast.TypeReferenceNode;
        if (reference.typeName.kind !== k.Identifier) return false;
        const name = (reference.typeName as Ast.Identifier).text;
        if (this.ownTypeNames().has(name)) return true;
        return (UTILITY_TYPES.has(name) || name === 'Array' || name === 'ReadonlyArray') && !!reference.typeArguments?.length &&
          this.plainTypeNode(reference.typeArguments[0]!, depth + 1);
      }
      default:
        return false;
    }
  }
}
