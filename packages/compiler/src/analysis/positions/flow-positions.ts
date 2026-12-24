/**
 * Every place a value is handed on to that may have a type of its own (`isFlowPosition`), and the fields that type
 * reads (`sinkFlows`).
 */
import type { CallLike } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { InferredAny } from './inferred-any.ts';

export abstract class FlowPositions extends InferredAny {
  /** Call arguments whose indexed reads were checked in the helper at this call site. */
  protected indexedInputs = new Set<string>();
  /** Data handed to a parameter with any below it that `anyParameter` reported at the parameter: not reported again where it is passed. */
  protected anyHandedAt = new Set<string>();
  private erasures = new Map<string, string | null>();

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** For `sinkFlows`: a place typed `any` without the word `any` on a const or a cast (`checkAnyTyped` reports those): a const or cast typed by an alias of it, or a return from a function with a return type (in `AnyPlaces`). */
  protected abstract anyByName(node: Ast.Node): boolean;
  /** Schema data put where its type has `any` in place of it or of data inside it (TACTIQL1160): a cast, an annotation, a parameter, a return type. The fields read from it after that are not followed. Reported at the place, once (in `AnyPlaces`). */
  protected abstract anyInside(site: Ast.Node): void;
  /** The fields a fix writes where the compiler cannot see which are meant (in `UnnamedFields`). */
  protected abstract unseenFields(): string[];
  /** Whether an expected type (a type parameter's constraint) names no fields: `any`, `unknown`, `never`, `object` or a primitive (in `SelectedTypes`). */
  protected abstract isLoose(expected: Sync.Type): boolean;
  /** The members of each type, a union taken apart, without null and undefined (in `RowTypes`). */
  protected abstract unionMembers(types: readonly Sync.Type[]): Sync.Type[];
  /** Whether values of a type are strings, numbers, booleans, bigints, symbols, enums, null or undefined. */
  protected abstract primitiveType(type: Sync.Type): boolean;
  /** Whether an expression that is not schema data may be an object holding some (in `PassedThrough`). */
  protected abstract mayHoldSchema(expression: Ast.Node): boolean;
  /** `expression` is handed to a place typed `expected` that the compiler cannot see into. What that place can read must be selected: nothing when it is typed loosely (`unknown`, a type parameter, `{}`), the properties of a structural type, and it is an error when the type is schema data, since its reads are out of sight. `unseen` undefined means the place is in sight: parts typed as schema data stay traced where they are read, so they need nothing here (in `Sinks`). */
  protected abstract sink(expression: Ast.Node, expected: Sync.Type, unseen: string | undefined): void;

  // ---------------------------------------------------------------------------
  // Typed positions: every place a value is handed on with a type of its own
  // ---------------------------------------------------------------------------

  /**
   * The type a generic callee takes an input as at a call that names its type arguments (`formatAll<{ details: { summary:
   * string } }>(formats, todo)`, `<List<Row> items={todos} />`), where that is a structural type: what it names is
   * selected, as for a function that declares that type itself. Undefined where the call names none, the callee is a
   * library's, or the type is loose (a type parameter, `unknown`) or the schema's own (followed where it is read).
   */
  protected instantiatedAt(node: CallLike, index: number, name: string | undefined): Sync.Type | undefined {
    // (A library's own type arguments, `new Map<string, any>(entries)`, are its business: see `sinkInput`.)
    if (!(node as { typeArguments?: readonly Ast.Node[] }).typeArguments?.length || this.isExternalCallLike(node)) return undefined;
    let type: Sync.Type | undefined = this.facts.parameterType(this.signatureOf(node), index);
    if (name !== undefined) type = this.facts.propertyType(this.withoutNullish(type), name);
    if (!type || this.isLoose(type) || this.facts.direct(this.withoutNullish(type)).length) return undefined;
    return type;
  }

  /**
   * Whether an expression is handed on as a value to a place that may have a type of
   * its own: an initializer, a return value, an argument, a JSX attribute or child, an
   * object or array literal member, a cast's operand, the right side of an assignment,
   * a default value, a yielded or awaited value. Which of these does have a type, and
   * which one, the checker says (`getContextualType`), so every syntax for them is
   * covered by the same check. Wrappers that pass a value through (parentheses, `!`,
   * `?:`, `&&`, `||`, `??`) are not positions: the wrapper is, with all it can be.
   */
  protected isFlowPosition(node: Ast.Node): boolean {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return false;
    switch (parent.kind) {
      case k.VariableDeclaration:
      case k.PropertyDeclaration:
        // Without an annotation the declaration's type is the value's own (or its pattern's).
        return same((parent as Ast.VariableDeclaration).initializer, node) && !!(parent as Ast.VariableDeclaration).type;
      case k.Parameter:
      case k.BindingElement:
        return same((parent as Ast.ParameterDeclaration).initializer, node);
      case k.ReturnStatement:
      case k.YieldExpression:
      case k.AwaitExpression:
      case k.SpreadElement:
      case k.SpreadAssignment:
      case k.JsxSpreadAttribute:
      case k.ExportAssignment:
      case k.AsExpression:
      case k.SatisfiesExpression:
      case k.TypeAssertionExpression:
        return same((parent as Ast.ReturnStatement).expression, node);
      case k.JsxExpression:
        return same((parent as Ast.JsxExpression).expression, node);
      case k.ArrowFunction:
        return same((parent as Ast.ArrowFunction).body, node);
      case k.CallExpression:
      case k.NewExpression:
        return !!(parent as Ast.CallExpression).arguments?.some((arg) => same(arg, node));
      case k.PropertyAssignment:
        return same((parent as Ast.PropertyAssignment).initializer, node);
      case k.ShorthandPropertyAssignment:
        return same((parent as Ast.ShorthandPropertyAssignment).name, node);
      case k.ArrayLiteralExpression:
        return true;
      case k.BinaryExpression: {
        const binary = parent as Ast.BinaryExpression;
        return this.isAssignment(binary) && same(binary.right, node);
      }
    }
    return false;
  }

  /**
   * Selects what the type of each place a value is handed on to can read
   * (`const v: { text: string } = todo`, `return todo` from a function declared to
   * return `{ text: string }`, `todo as { text: string }`, `list.push(todo)` into a
   * `{ text: string }[]`, ...). The place's type is the checker's contextual type, with
   * type arguments filled in. Parts typed as schema data are traced where they are
   * read; calls into code out of sight are checked by `spreadsFor` with what the
   * callee declares.
   */
  protected sinkFlows(candidates: readonly Ast.Node[]): void {
    const k = this.kind;
    const values: Ast.Node[] = [];
    for (const node of candidates) {
      // The helper's actual reads already selected these fields, even when its declared input is an unbounded record.
      if (this.indexedInputs.has(keyOf(node)) || this.anyHandedAt.has(keyOf(node))) continue;
      if (!this.carriedAt(node).length && !(this.mayHoldSchema(node) && this.typeHolds(this.typeAt(node))) && !this.libraryHolds(node)) continue;
      // The value of a data context's provider: what its readers read is selected member by member (`spreadContextReaders`).
      if (this.providedValue(node)) continue;
      if (this.ofPattern(node)) continue;
      // A spread into an element's props with attributes written after it: what it passes is checked property by
      // property without those (`spreadPassThrough`), as what they override is not read from it.
      if (node.parent?.kind === k.JsxSpreadAttribute) {
        const attributes = (node.parent.parent as Ast.JsxAttributes).properties;
        if (attributes.slice(attributes.indexOf(node.parent as Ast.JsxSpreadAttribute) + 1).some((other) => other.kind === k.JsxAttribute)) continue;
      }
      values.push(node);
    }
    const types = this.contextualTypes(values);
    for (const [index, node] of values.entries()) {
      const expected = types[index];
      // `any` by another name where the data is put (`const v: Loose = todo`, `todo as Loose`), or a return type with
      // `any` (`function get(): any`): TACTIQL1160. (`any` written on a const or a cast is `checkAnyTyped`'s.)
      if (expected && expected.flags & this.host.backend.sync.TypeFlags.Any && this.anyByName(node)) {
        this.anyInside(node);
        continue;
      }
      if (expected && this.cannotHold(expected, node)) {
        this.anyInside(node);
        continue;
      }
      if (!expected || this.isLoose(expected) || this.facts.carried(expected).length) continue;
      this.sink(node, expected, undefined);
    }
  }

  /**
   * Whether a value stands in an object or list taken apart where it is written (`const { author, text } = { ...todo,
   * author: viewer }`): the place has no type of its own, the checker gives it the pattern's names, each any. What the
   * pattern reads is followed as any pattern's is.
   */
  private ofPattern(node: Ast.Node): boolean {
    const k = this.kind;
    const passes = new Set<number>([k.SpreadAssignment, k.SpreadElement, k.PropertyAssignment, k.ShorthandPropertyAssignment, k.ObjectLiteralExpression,
      k.ArrayLiteralExpression, k.ParenthesizedExpression, k.NonNullExpression, k.ConditionalExpression]);
    let at = node;
    while (at.parent && passes.has(at.parent.kind)) at = at.parent;
    const declaration = at.parent as Ast.VariableDeclaration | undefined;
    return declaration?.kind === k.VariableDeclaration && !same(at, node) && !declaration.type && declaration.name.kind !== k.Identifier;
  }

  /**
   * Whether schema data is put where no object fits (`<Rows todos={todos} />` to `{ todos: null }`, `show(todo as never)`):
   * what is read of it there is cast from that type, so not followed (TACTIQL1160). The type checker refuses it too, but for
   * `never`. Not what a function written for `() => void` returns: its caller drops it.
   */
  private cannotHold(expected: Sync.Type, node: Ast.Node): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const type = this.constraintOf(expected);
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    if (!members.every((member) => member.flags & TypeFlags.Never || this.primitiveType(member)) || !this.carriedAt(node).length) return false;
    const returned = node.parent?.kind === k.ReturnStatement || node.parent?.kind === k.ArrowFunction;
    return !returned || !members.some((member) => member.flags & TypeFlags.Void);
  }

  /**
   * Whether what is assigned goes to a variable the checker types by its assignments (`let picked = null; picked = todo`,
   * `const rows = []; rows[0] = todo`), with a type at each use: the uses are followed by it. Not where a use is typed any
   * (a function that runs before the assignment, a project without `noImplicitAny`), or null by a checker that does not see
   * another function's assignment (`let last = null; todos.forEach((todo) => { last = todo; }); last`).
   */
  protected typedByFlow(target: Ast.Node): boolean {
    const k = this.kind;
    const inner = this.skipOuter(target);
    const name = inner.kind === k.ElementAccessExpression ? this.skipOuter((inner as Ast.ElementAccessExpression).expression) : inner;
    const symbol = name.kind === k.Identifier ? this.symbolAt(name) : undefined;
    const declaration = symbol?.valueDeclaration?.resolve() as Ast.VariableDeclaration | undefined;
    if (!symbol || declaration?.kind !== k.VariableDeclaration || declaration.type || declaration.getSourceFile().fileName !== this.file) return false;
    const initial = declaration.initializer && this.skipOuter(declaration.initializer);
    if (initial && initial.kind !== k.NullKeyword && !(initial.kind === k.Identifier && (initial as Ast.Identifier).text === 'undefined') &&
      !(initial.kind === k.ArrayLiteralExpression && !(initial as Ast.ArrayLiteralExpression).elements.length)) return false;
    const written = (use: Ast.Node): boolean => {
      const parent = use.parent!;
      if (parent.kind === k.BinaryExpression) return this.isAssignment(parent) && same((parent as Ast.BinaryExpression).left, use);
      if (parent.kind === k.ElementAccessExpression) return same((parent as Ast.ElementAccessExpression).expression, use) && written(parent);
      return parent.kind === k.PropertyAccessExpression && ['push', 'unshift', 'length'].includes((parent as Ast.PropertyAccessExpression).name.text);
    };
    const { TypeFlags } = this.host.backend.sync;
    const untyped = (type: Sync.Type): boolean => !!(type.flags & TypeFlags.Any) || (this.facts.isArray(type) && this.facts.typeArguments(type).some(untyped));
    const around = (node: Ast.Node): Ast.Node => {
      let at = node.parent!;
      while (at.parent && !this.isFunctionBoundary(at)) at = at.parent;
      return at;
    };
    const unseen = (use: Ast.Node, type: Sync.Type) => (type.flags & TypeFlags.Never || this.primitiveType(type)) && !same(around(use), around(target));
    return this.referencesTo(symbol).every((handle) => {
      const use = handle.resolve();
      if (!use) return false;
      if (same(use, declaration.name) || written(use)) return true;
      const type = this.typeAt(use);
      return !untyped(type) && !unseen(use, type);
    });
  }

  /** Ask about the values that can carry data together, in source order. */
  protected contextualTypes(values: readonly Ast.Node[]): (Sync.Type | undefined)[] {
    if (values.length === 1) return [this.checker.getContextualType(values[0]! as Ast.Expression)];
    return this.host.batch(values.map((value) => this.checker.getContextualType.gen(value as Ast.Expression)));
  }

  /**
   * A container a library makes of the data (`Object.groupBy(todos, ...)`, `new Map(...)`), written where a type of the
   * project types it (`const byDone: Partial<Record<string, { text: string }[]>> = Object.groupBy(...)`): it holds schema
   * types its own type names (`Partial<Record<string, Todo[]>>`), so what that place reads of them is selected.
   */
  protected libraryHolds(node: Ast.Node): boolean {
    const k = this.kind;
    const inner = this.skipOuter(node);
    if (inner.kind !== k.CallExpression && inner.kind !== k.NewExpression) return false;
    return this.isExternalCallLike(inner as CallLike) && this.heldTypenames(this.typeAt(inner)).length > 0;
  }

  /** Whether an expression is the `value` of a provider of a data context: `<Ctx value={value}>`. */
  private providedValue(node: Ast.Node): boolean {
    const k = this.kind;
    let expression = node;
    while (expression.parent.kind === k.ParenthesizedExpression || expression.parent.kind === k.AsExpression ||
      expression.parent.kind === k.SatisfiesExpression || expression.parent.kind === k.NonNullExpression) expression = expression.parent;
    const container = expression.parent;
    if (container.kind !== k.JsxExpression || container.parent.kind !== k.JsxAttribute) return false;
    const attribute = container.parent as Ast.JsxAttribute;
    if (attribute.name.kind !== k.Identifier || (attribute.name as Ast.Identifier).text !== 'value') return false;
    const named = this.providerNamed(attribute.parent.parent);
    return !!named && !!this.dataContext(named);
  }

  /** Types that say nothing about which fields a value has: `any`, `unknown`, `{ [key: string]: ... }`. */
  protected isErased(type: Sync.Type): boolean {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
    if (!(type.flags & TypeFlags.Object) || this.facts.isList(type)) return false;
    return !this.checker.getPropertiesOfType(type).length && !!this.checker.getIndexTypeOfType(type, IndexKind.String);
  }

  /**
   * `JSON.parse(JSON.stringify(todo)) as { text: string }`: schema data went through a
   * type that says nothing about its fields and comes back typed. Which fields the code
   * then reads cannot be followed back to the data. Why, for such a cast; undefined
   * when the cast is not one.
   */
  protected erasure(cast: Ast.Node): string | undefined {
    const key = keyOf(cast);
    const known = this.erasures.get(key);
    if (known !== undefined) return known ?? undefined;
    this.erasures.set(key, null);
    const k = this.kind;
    const operand = (cast as Ast.AsExpression).expression;
    const target = this.typeAt(cast);
    if (!this.isErased(this.typeAt(operand)) || this.isLoose(target) || this.isErased(target)) return undefined;
    // Schema data handed on whole somewhere inside: not just a field read off it (`todo.id`).
    const inputs: Ast.Node[] = [];
    const visit = (node: Ast.Node) => {
      if (this.isFunctionBoundary(node)) return;
      const parent = node.parent;
      const receiver =
        parent && (parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression || parent.kind === k.CallExpression) &&
        same((parent as Ast.PropertyAccessExpression).expression, node);
      if (!receiver && node.kind !== k.ObjectLiteralExpression && (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression ||
          node.kind === k.ElementAccessExpression || node.kind === k.CallExpression)) {
        inputs.push(node);
      }
      node.forEachChild(visit);
    };
    operand.forEachChild(visit);
    this.prefetchTypes(inputs);
    const held = (node: Ast.Node) => this.carriedAt(node).length > 0 || this.typeHolds(this.typeAt(node));
    // Through `Object.fromEntries(Object.entries(todo))`: the data handed to the innermost call, and the calls named, on an
    // alias as on an interface (where what Object.entries gives back is typed `any`).
    const through: string[] = [];
    let inner: Ast.Node = operand;
    for (let call = this.entriesCall(inner); call; call = this.entriesCall(inner)) {
      through.unshift(call.name);
      inner = call.argument;
    }
    const input = (through.length > 0 && held(inner) ? this.skipOuter(inner) : undefined) ?? inputs.find(held);
    if (!input) return undefined;
    // A copy keeps what the value is: a list's is a list ({ ...todos } has no map() at run time), a promise has none.
    const given = this.withoutNullish(this.typeAt(input));
    const copy = this.facts.isList(given) ? ` (or a copy, [...${this.text(input)}])`
      : this.facts.propertySymbol(given, 'then') ? '' : ` (or a copy like { ...${this.text(input)} })`;
    const why =
      `"${this.text(input)}" passes through ${through.length ? through.join(' and ') : this.checker.typeToString(this.typeAt(operand))} here and comes back typed as ` +
      `${this.checker.typeToString(target)}, so the fields read from it cannot be followed back to the query. ` +
      `Use "${this.text(input)}" itself${copy} instead of a round trip through an untyped value`;
    this.erasures.set(key, why);
    return why;
  }

  /**
   * `Object.entries(x)`, `Object.values(x)`, `Object.fromEntries(x)`: calls that give back what they are given as entries or
   * values, under a type that names no field. (`Object.keys` gives back names only, no data.)
   */
  private entriesCall(node: Ast.Node): { name: string; argument: Ast.Node } | undefined {
    const inner = this.skipOuter(node);
    if (inner.kind !== this.kind.CallExpression || (inner as Ast.CallExpression).arguments.length !== 1) return undefined;
    const member = this.calleeMember((inner as Ast.CallExpression).expression);
    if (!member?.name || !['entries', 'values', 'fromEntries'].includes(member.name) || !this.isGlobalObject(member.receiver, 'Object')) return undefined;
    return { name: `Object.${member.name}`, argument: (inner as Ast.CallExpression).arguments[0]! };
  }

  /** Whether `node` is such a call, inside such calls, that a cast which erases the data holds (`erasure`). */
  protected erasedAround(node: Ast.Node): boolean {
    const k = this.kind;
    if (!this.entriesCall(node)) return false;
    let outer = node;
    while (outer.parent?.kind === k.ParenthesizedExpression || (outer.parent && same(this.entriesCall(outer.parent)?.argument, outer))) outer = outer.parent!;
    const cast = outer.parent;
    return !!cast && (cast.kind === k.AsExpression || cast.kind === k.TypeAssertionExpression) &&
      same((cast as Ast.AsExpression).expression, outer) && !!this.erasure(cast);
  }

  /**
   * Schema data given the type `any` (TACTIQL1160): an annotation on the `const` it is
   * declared with, a cast, or a parameter of a callback that gets it. Reads of an `any` are
   * not reads of the schema type, so nothing after it is followed and only key fields are
   * fetched. A cast on the way to another type (`x as any as Todo`) is not one.
   */
  /** The call of a library function (not one of the generated module's) that a cast is an argument of. */
  private libraryArgument(cast: Ast.Node): Ast.CallExpression | Ast.NewExpression | undefined {
    const k = this.kind;
    let argument = cast;
    while (argument.parent?.kind === k.ParenthesizedExpression) argument = argument.parent;
    const call = argument.parent;
    if (call?.kind !== k.CallExpression && call?.kind !== k.NewExpression) return undefined;
    if (!(call as Ast.CallExpression).arguments?.some((arg) => same(arg, argument))) return undefined;
    const declaration = this.signatureOf(call as CallLike).declaration;
    return declaration && isExternalPath(declaration.path) ? call as Ast.CallExpression : undefined;
  }

  /** The element whose prop a cast is the value of (`<X value={todo as never}>`). */
  private attributeOf(cast: Ast.Node): Ast.JsxOpeningElement | Ast.JsxSelfClosingElement | undefined {
    const k = this.kind;
    let value = cast;
    while (value.parent?.kind === k.ParenthesizedExpression) value = value.parent;
    const attribute = value.parent?.kind === k.JsxExpression ? value.parent.parent : undefined;
    const element = attribute?.kind === k.JsxAttribute ? attribute.parent?.parent : undefined;
    return element?.kind === k.JsxOpeningElement || element?.kind === k.JsxSelfClosingElement ? element as Ast.JsxOpeningElement : undefined;
  }

  protected checkAnyTyped(casts: readonly Ast.Node[]): void {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const isAny = (type: Ast.Node | undefined): type is Ast.Node => !!type && type.kind === k.AnyKeyword;
    const shown = (type: Sync.Type) => this.checker.typeToString(type);
    for (const cast of casts) {
      const type = (cast as Ast.AsExpression).type;
      // `Object.groupBy(todos as never, ...)`: a library's types then say nothing of the data its result holds.
      // So a prop (`<Ctx.Provider value={todo as never}>`): never fits the prop's type, whatever it says.
      const into = type?.kind === k.NeverKeyword ? this.libraryArgument(cast) ?? this.attributeOf(cast) : undefined;
      if (!isAny(type) && !into) continue;
      let parent = cast.parent;
      while (parent && parent.kind === k.ParenthesizedExpression) parent = parent.parent;
      if (parent && (parent.kind === k.AsExpression || parent.kind === k.TypeAssertionExpression || parent.kind === k.SatisfiesExpression)) continue;
      const operand = (cast as Ast.AsExpression).expression;
      if (!this.carriedAt(operand).length) continue;
      // (`<any>todos` is written before what it casts.)
      const removed = cast.kind === k.TypeAssertionExpression ? { start: cast.getStart(this.sourceFile), end: operand.getStart(this.sourceFile) } : { start: operand.end, end: cast.end };
      this.report('error', codes.typedAny, cast,
        `"${this.shortText(operand)}" is schema data (${shown(this.typeAt(operand))}) cast to ${into ? `never on its way into ${into.kind === k.JsxOpeningElement || into.kind === k.JsxSelfClosingElement ? `<${this.shortText((into as Ast.JsxOpeningElement).tagName)}>` : `${this.shortText((into as Ast.CallExpression).expression)}()`}` : 'any'} here, ` +
          `so the fields read from it ${into ? 'where the call\'s result is used ' : ''}cannot be followed back to the query and are not fetched. ` +
          `Remove the cast; to name its type, use ${shown(this.typeAt(operand))}${this.importNote(shown(this.typeAt(operand)), this.file)}.`,
        { recipe: into ? 'remove-never-cast' : 'remove-any', fix: { description: 'Remove the cast', edits: [{ file: this.file, ...removed, text: '' }] } });
    }
    const visit = (node: Ast.Node) => {
      if (node.kind === k.VariableDeclaration) {
        const declaration = node as Ast.VariableDeclaration;
        const initializer = declaration.initializer;
        if (isAny(declaration.type) && initializer && this.carriedAt(initializer).length) {
          const type = shown(this.typeAt(initializer));
          this.report('error', codes.typedAny, declaration.type,
            `"${this.text(declaration.name)}" holds schema data (${type}) typed any here, so the fields read from it cannot be followed ` +
              `back to the query and are not fetched. Remove the annotation, or type it as ${type}${this.importNote(type, this.file)}.`,
            { recipe: 'remove-any', fix: { description: 'Remove the annotation', edits: [{ file: this.file, start: declaration.name.end, end: declaration.type.end, text: '' }] } });
        }
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    // A callback's parameter typed any where it is called with schema data: `todos.map((todo: any) => ...)`.
    // A rest list of them typed any (`(...todo: any[]) => ...`) too, and `arguments` past the parameters a function names
    // (`function () { return arguments[0].text; }`), which the checker types any.
    const anyList = (type: Ast.Node | undefined) => !!type && ((type.kind === k.ArrayType && isAny((type as Ast.ArrayTypeNode).elementType)) ||
      (type.kind === k.TypeReference && this.text((type as Ast.TypeReferenceNode).typeName) === 'Array' && isAny((type as Ast.TypeReferenceNode).typeArguments?.[0])));
    for (const fn of this.functions) {
      if (fn.kind !== k.ArrowFunction && fn.kind !== k.FunctionExpression) continue;
      const annotated = fn.parameters.filter((parameter) => parameter.dotDotDotToken ? anyList(parameter.type) : isAny(parameter.type));
      const args = fn.kind === k.FunctionExpression ? this.argumentsUse(fn) : undefined;
      if (!annotated.length && !args) continue;
      const contextual = this.checker.getContextualType(fn as Ast.Expression);
      const signature = contextual && !(contextual.flags & TypeFlags.Any) ? this.facts.callSignaturesOf(contextual)[0] : undefined;
      if (!signature) continue;
      if (args) {
        const index = signature.parameters.findIndex((_, at) => at >= fn.parameters.length && this.facts.carried(this.facts.parameterType(signature, at)).length > 0);
        if (index >= 0) {
          const expected = shown(this.facts.parameterType(signature, index));
          const names = fn.parameters.map((parameter) => this.text(parameter.name));
          while (names.length < index) names.push(`_${names.length}`);
          this.report('error', codes.typedAny, args,
            `"arguments" gets schema data (${expected}) at ${index}, past the parameters this function names, and is typed any, so the ` +
              `fields read from it cannot be followed back to the query and are not fetched. Name the parameter instead, ` +
              `\`function (${[...names, 'value'].join(', ')}) { ... }\`, and read it by its name.`,
            { recipe: 'type-parameter' });
        }
      }
      for (const parameter of annotated) {
        const index = fn.parameters.indexOf(parameter);
        const expected = this.facts.parameterType(signature, index);
        if (!this.facts.carried(expected).length) continue;
        this.report('error', codes.typedAny, parameter.type!,
          `"${this.text(parameter.name)}" gets schema data (${shown(expected)}) and is typed any here, so the fields read from it cannot be ` +
            `followed back to the query and are not fetched. Remove the annotation, or type it as ${shown(expected)}${this.importNote(shown(expected), this.file)}.`,
          { recipe: 'type-parameter', fix: { description: 'Remove the annotation', edits: [{ file: this.file, start: parameter.name.end, end: parameter.type!.end, text: '' }] } });
      }
    }
  }

  /**
   * A built-in that reads every field of the object it is given, handed by value where it is called with schema data
   * (`todos.map(JSON.stringify)`, a generic helper of the project given it so, see `helperCalls`): TACTIQL1351, as for
   * `todos.map((todo) => JSON.stringify(todo))`. (Was: nothing said, and only what other code read was fetched.)
   */
  protected checkWholeReadersHanded(calls: readonly CallLike[]): void {
    const k = this.kind;
    for (const node of calls) {
      if (node.kind !== k.CallExpression) continue;
      const call = node as Ast.CallExpression;
      call.arguments.forEach((argument, index) => {
        const bare = this.skipOuter(argument);
        if (bare.kind !== k.PropertyAccessExpression) return;
        const owner = (bare as Ast.PropertyAccessExpression).expression;
        const member = (bare as Ast.PropertyAccessExpression).name.text;
        const reader = this.isGlobalObject(owner, 'JSON') && member === 'stringify' ? 'JSON.stringify'
          : this.isGlobalObject(owner, 'Object') && ['keys', 'values', 'entries', 'getOwnPropertyNames', 'getOwnPropertyDescriptors'].includes(member) ? `Object.${member}`
          : this.isGlobalObject(owner, 'Reflect') && member === 'ownKeys' ? 'Reflect.ownKeys' : undefined;
        if (!reader || (!this.isExternalCallLike(call) && !this.helperCalls(call, { index, name: undefined }))) return;
        const signature = this.signatureOf(call);
        if (this.checker.isUnknownSignature(signature) || index >= signature.parameters.length) return;
        const callables = this.unionMembers([this.withoutNullish(this.facts.parameterType(signature, index))]).flatMap((type) => this.facts.callSignaturesOf(type));
        const given = callables.map((callable) => callable.parameters.length ? this.facts.parameterType(callable, 0) : undefined).find((type) => !!type && this.heldTypenames(type).length);
        if (!given) return;
        const typenames = this.heldTypenames(given);
        const list = this.facts.isList(this.withoutNullish(given));
        const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
        const fields = `{ ${this.unseenFields().map((field) => `${field}: ${item}.${field}`).join(', ')} }`;
        const fix = list ? `(${item}s) => ${reader}(${item}s.map((${item}) => (${fields})))` : `(${item}) => ${reader}(${fields})`;
        this.report('error', codes.wholeRead, argument,
          `"${reader}" is handed to ${this.calleeText(call)}(), which calls it with ${typenames.join(' | ')} data, and it ${reader === 'JSON.stringify' ? 'reads' : 'lists'} ` +
            'every field the object has. The query selects the fields code reads by name, and "every field" is no selection (fields with ' +
            `arguments, objects that refer back), so it would get only what other code happens to read. Pass a function that names the fields: \`${fix}\`.` +
            this.unseenNote(fix, 'the code reads'),
          { recipe: 'name-the-fields' });
      });
    }
  }
}
