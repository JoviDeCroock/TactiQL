/**
 * Layer 16 of the chain listed at the top of analyze.ts, the section "Typed positions:
 * every place a value is handed on with a type of its own" of a module's analysis: every place
 * a value is handed on with a type of its own: flows into library code, erasures (`any`,
 * untyped calls and tags, undeclared props), and why a value is `any`. What it calls further up
 * the chain is declared as abstract members in the layers below, or here when no other layer
 * calls it.
 */
import type { Lost } from './analysis-results.ts';
import type { CallLike, FnNode, GetterReader, Input, SinkContext } from './analysis-types.ts';
import { CALLED, ELEMENT } from './analyze-tables.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { isExternalPath } from './builtins.ts';
import { codes } from '../diagnostics/diagnostics.ts';
import { FragmentOwners } from './fragment-owners.ts';
import type { GenericFn } from './generic-effects.ts';
import { letsOut } from './loose-flows.ts';
import { keyOf, same } from '../shared/node-keys.ts';

// A local value can be inspected at its expression. For an imported
// function we have the paths in its result that lead to query data.
type Origin = Ast.Node | { readonly fromQuery: readonly string[] };
type Origins = () => readonly Origin[];

/** Project origins only when a later unknown needs them. A list's
 * items have the same member paths in a function's return summary. */
function originsAt(values: Origins | undefined, key: string, project: (value: Ast.Node) => readonly Origin[]): Origins | undefined {
  return values && (() => values().flatMap((value): readonly Origin[] => {
    if (!('fromQuery' in value)) return project(value);
    if (key === ELEMENT) return [value];
    return value.fromQuery[0] === key ? [{ fromQuery: value.fromQuery.slice(1) }] : [];
  }));
}

export abstract class TypedPositions extends FragmentOwners {
  /** Call arguments whose indexed reads were checked in the helper at this call site. */
  protected indexedInputs = new Set<string>();
  /** Data handed to a parameter with any below it that `anyParameter` reported at the parameter: not reported again where it is passed. */
  private anyHandedAt = new Set<string>();
  /** JSX tags given schema data whose component the compiler could not tell (TACTIQL1055), by start: said by TACTIQL1345 inside `<Later>`. */
  protected unknownTags = new Map<number, string>();
  private erasures = new Map<string, string | null>();

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** For `sinkFlows`: a place typed `any` without the word `any` on a const or a cast (`checkAnyTyped` reports those): a const or cast typed by an alias of it, or a return from a function with a return type (in `PackageForms`). */
  protected abstract anyByName(node: Ast.Node): boolean;
  /** Schema data put where its type has `any` in place of it or of data inside it (TACTIQL1160): a cast, an annotation, a parameter, a return type. The fields read from it after that are not followed. Reported at the place, once (in `PackageForms`). */
  protected abstract anyInside(site: Ast.Node): void;
  /** Types that give no typed reads: nothing needs to be selected for them. */ /** A list of loosely typed items (`readonly unknown[]`, a hook's dependency list): nothing in it can be read either. */ /** Whether `any` stands in a type at the place of what is put there, or below it through lists, tuples, type arguments and the members of an object type (`readonly any[]`, `[any]`, `Promise<any>`, `Map<string, any>`, `{ items: any[] }`; an alias is the type it names). What is read of schema data through it is read untyped (TACTIQL1160). `unknown` is not: it is read only after a narrowing or a cast, the place then. Members are the data's places only in an object type of the project: not those of a library type (Promise's `then`, an array's methods: their type arguments and elements are followed instead) or of the generated module (a scalar typed `any` is what the schema says), not a method or a member typed as a function (what it is given is another place, followed where it is called), and not an index signature (`{ [k: string]: any }` reads by name: TACTIQL1013). Given `source`, the type of what is put there, only the members it has and holds schema data in are followed (a scalar under `any` loses no field; a member the data does not have holds none of it) (in `PackageForms`). */
  protected abstract anyStands(type: Sync.Type, source?: Sync.Type, seen?: Set<Sync.Type>, depth?: number): boolean;
  /** The name of a library hook that keeps a value across renders (`useState`, `useRef`, `useContext`, a store's hook). Hooks that recompute from the current render's values are not among them (in `ReturnSummaries`). */
  protected abstract stateHook(callee: Ast.Node): string | undefined;
  /** The fields to name in a plain object that stands for data of these types (in `PackageForms`). */
  protected abstract fieldsToHand(typenames: readonly string[]): string[];
  protected abstract unseenNote(fix: string, reads?: string): string;
  /** The fields a fix writes where the compiler cannot see which are meant (in `PackageForms`). */
  protected abstract unseenFields(): string[];
  /** What a call runs, as written: its callee, or a tagged template's tag (in `ReturnSummaries`). */
  protected abstract calleeOf(call: Ast.CallExpression | Ast.TaggedTemplateExpression): Ast.Node;
  /** What a call hands over, by parameter: JSX attributes and children are properties of the props parameter, and object literal arguments are taken apart. The receiver is the object a method is called on (in `FragmentSpreads`). */
  protected abstract callInputs(node: CallLike): { inputs: Input[]; receiver: Ast.Node | undefined };
  /** For `followHanded`: a row that is no schema object or list but holds one in its members (an object, a tuple) (in `FragmentSpreads`). */
  protected abstract holdsInMembers(type: Sync.Type): boolean;
  /** ` (import type { Issue } from '../graphql')`: how the module of `file` names the generated types of `type`; empty when it names none (in `FragmentSpreads`). */
  protected abstract importNote(type: string, file: string): string;
  /** Whether an expected type (a type parameter's constraint) names no fields: `any`, `unknown`, `never`, `object` or a primitive (in `PackageForms`). */
  protected abstract isLoose(expected: Sync.Type): boolean;
  /** The items a spread argument hands on, in order, where the compiler can read them: a list written in place (`f(...[todos, 'text'])`, spreads of such lists inside), or a `const` of this module holding one that no code writes (`const args = [todos, 'text'] as const`). Undefined for anything else (in `FragmentSpreads`). */
  protected abstract spreadItems(expression: Ast.Node, depth?: number): Ast.Node[] | undefined;
  /** Query data in a value the checker types loosely (in `PackageForms`). */
  protected abstract looseData(expression: Ast.Node): readonly string[];
  /** A place whose type names none of the fields it holds (in `PackageForms`). */
  protected abstract looselyTyped(type: Sync.Type, depth?: number): boolean;
  /** Follow query data in the body where a value loses its type (in `PackageForms`). */
  protected abstract checkLooseUse(node: Ast.Node, given: Ast.Node, type: Sync.Type, own?: boolean): void;
  /** The members of each type, a union taken apart, without null and undefined (in `PackageForms`). */
  protected abstract unionMembers(types: readonly Sync.Type[]): Sync.Type[];
  /** Whether values of a type are strings, numbers, booleans, bigints, symbols, enums, null or undefined. */
  protected abstract primitiveType(type: Sync.Type): boolean;
  /** An object of scalars that cannot hand out query data (in `Callbacks`). */
  protected abstract plainPropLiteral(expression: Ast.Node, depth?: number): boolean;
  /** Whether an expression that is not schema data may be an object holding some (in `Callbacks`). */
  protected abstract mayHoldSchema(expression: Ast.Node): boolean;
  /** `expression` is handed to a place typed `expected` that the compiler cannot see into. What that place can read must be selected: nothing when it is typed loosely (`unknown`, a type parameter, `{}`), the properties of a structural type, and it is an error when the type is schema data, since its reads are out of sight. `unseen` undefined means the place is in sight: parts typed as schema data stay traced where they are read, so they need nothing here (in `PackageForms`). */
  protected abstract sink(expression: Ast.Node, expected: Sync.Type, unseen: string | undefined): void;
  /** `read` and `field` record the read it loses for `tactiql why` (in `Resolution`). */
  protected abstract untraceable(node: Ast.Node, why?: string, read?: Ast.Node, field?: string, lost?: Lost): void;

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
  private typedByFlow(target: Ast.Node): boolean {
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
  private contextualTypes(values: readonly Ast.Node[]): (Sync.Type | undefined)[] {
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

  /**
   * Whether data handed to a parameter of a function of the project (or a prop, `prop`) typed by plain values (`t: { id:
   * string }`, not loose, holding no schema type) is let out of that type in the body (see `letsOut`).
   */
  protected plainLetOut(fn: FnNode, parameter: Ast.ParameterDeclaration, prop: string | undefined, type: Sync.Type): boolean {
    const k = this.kind;
    let name: string | undefined;
    if (prop === undefined) name = parameter.name.kind === k.Identifier ? (parameter.name as Ast.Identifier).text : undefined;
    else if (parameter.name.kind === k.ObjectBindingPattern) {
      const element = (parameter.name as Ast.ObjectBindingPattern).elements.find((each) => !each.dotDotDotToken &&
        this.nameOfProperty((each.propertyName ?? each.name) as Ast.PropertyName) === prop);
      name = element?.name?.kind === k.Identifier ? (element.name as Ast.Identifier).text : undefined;
    }
    if (name === undefined || !letsOut(fn as GenericFn, name, k)) return false;
    const { TypeFlags } = this.host.backend.sync;
    return !!(type.flags & TypeFlags.Object) && !this.facts.isList(type) && !this.facts.callSignaturesOf(type).length &&
      !this.facts.direct(type).length && !this.heldTypenames(type).length && this.checker.getPropertiesOfType(type).length > 0;
  }

  /** The first use of `arguments` in a function's own body (not in a function within it that has its own). */
  private argumentsUse(fn: Ast.FunctionExpression): Ast.Node | undefined {
    const k = this.kind;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (found || node.kind === k.FunctionExpression || node.kind === k.FunctionDeclaration || node.kind === k.MethodDeclaration ||
        node.kind === k.GetAccessor || node.kind === k.SetAccessor || node.kind === k.Constructor) return;
      if (node.kind === k.Identifier && (node as Ast.Identifier).text === 'arguments' && !this.isDeclarationName(node)) found = node;
      else node.forEachChild(visit);
    };
    fn.body?.forEachChild(visit);
    return found;
  }

  /**
   * Schema data handed to a generic call (a hook, a helper of the project or a package) at a place of a type parameter that
   * the call infers as `any` from another of its arguments, where the call gives back what is put there
   * (`useReducer(reduce, todo)` with `reduce(state: any, ...)`; `apply(todo, (x: any) => x)`): what comes back is typed any,
   * so the fields read from it are not followed (TACTIQL1160), as with `useState<any>(todo)`. Said at the data, naming the
   * parameter typed any that made the call infer it, which is what to change. A place the declaration itself types `any` is
   * not this (TACTIQL1352 for a package, `anyParameter` for the project), nor a call whose result holds no `any`.
   */
  private inferredAny(call: Ast.CallExpression, holding: (argument: Ast.Node) => Ast.Node | undefined): boolean {
    const k = this.kind;
    // Only a generic call the checker inferred any for, in a type argument or a list or object it is: what the rest asks of
    // the checker is asked of those alone.
    const signature = this.signatureOf(call);
    if (signature.target === undefined || this.checker.isUnknownSignature(signature)) return false;
    if (!call.arguments.some((argument) => this.mayInferAny(argument))) return false;
    if (!signature.getTypeArguments().some((type) => this.inferredAnyIn(type))) return false;
    const inputs = call.arguments.flatMap((argument, index) => {
      const input = argument.kind === k.SpreadElement || this.isFunctionLiteral(this.skipOuter(argument)) ? undefined : holding(argument);
      return input ? [{ argument, index, input }] : [];
    });
    // A function written in the call (or one of this module named there), which may return schema data: `(x) => x` given `todo`.
    const functions = call.arguments.flatMap((argument, index) => {
      if (argument.kind === k.SpreadElement || inputs.some((each) => each.index === index)) return [];
      const fn = this.functionGiven(argument);
      return fn ? [{ argument, index, fn }] : [];
    });
    if (!inputs.length && !functions.length) return false;
    const returning = functions.flatMap(({ argument, index, fn }) => {
      // (Data the call hands the function and it hands back, `(x) => x`, is known by its type: asked only of a read of a parameter.)
      const parameters = new Set(fn.parameters.flatMap((parameter) => parameter.name.kind === k.Identifier ? [this.text(parameter.name)] : []));
      const leaves = this.returnsOf(fn).filter((leaf) => {
        if (this.carriedAt(leaf).length > 0) return true;
        const inner = this.skipOuter(leaf);
        if (inner.kind === k.ObjectLiteralExpression || inner.kind === k.ArrayLiteralExpression) return !!this.dataPart(inner);
        const root = this.rootOf(leaf);
        return root.kind === k.Identifier && parameters.has(this.text(root)) && [k.Identifier, k.PropertyAccessExpression].includes(this.skipOuter(leaf).kind) &&
          this.facts.carried(this.withoutNullish(this.typeAt(leaf))).length > 0;
      });
      return leaves.length ? [{ argument, index, leaves }] : [];
    });
    if (!inputs.length && !returning.length) return false;
    // (What the call gives back is not used: nothing comes back to read.)
    let at: Ast.Node = call;
    while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
    const used = at.parent?.kind !== k.ExpressionStatement && at.parent?.kind !== k.VoidExpression;
    // (A value typed any beside a function that returns data: the code may keep what it returns there, `useImperativeHandle(ref, () => todo)`.)
    const { TypeFlags } = this.host.backend.sync;
    const anyBeside = returning.length > 0 && call.arguments.some((argument) => !this.functionGiven(argument) && argument.kind !== k.SpreadElement &&
      !this.carriedAt(argument).length && this.anyKept(this.typeAt(argument)));
    if (!used && !anyBeside) return false;
    const comesBack = used && this.anyStands(this.checker.getReturnTypeOfSignature(signature));
    if (!comesBack && !anyBeside) return false;
    const declared = signature.getTarget();
    if (!declared) return false;
    const callee = this.shortText(this.skipOuter(call.expression));
    const said = (input: Ast.Node) => {
      const start = input.getStart(this.sourceFile);
      return this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start <= start && diagnostic.end >= input.end);
    };
    const report = (input: Ast.Node, index: number | undefined, how: string) => {
      if (said(input)) return;
      const own = this.checker.typeToString(this.typeAt(input));
      // (Beside a `null` it starts as, `reduce(..., null)`, the type is the data or null.)
      const typed = call.arguments.some((argument) => this.skipOuter(argument).kind === k.NullKeyword) && !/\bnull\b/.test(own) ? `${own} | null` : own;
      const source = this.anySource(call, index);
      const lost = `"${this.shortText(input)}" is schema data (${own}) ${how} ${callee}, which types it any because ${source?.why ?? 'another of its arguments is typed any'}, ` +
        'so the fields read from what comes back cannot be followed back to the query and are not fetched.';
      let advice = source?.advice?.(typed) ?? `Write the call's type arguments with ${typed} for the data (${callee}<${typed}>(...)), or type that argument without any`;
      // A hook that keeps what it is given across renders: typed by the data, it is TACTIQL1001 (where it is read, which query's
      // data it holds cannot be told), except a reducer's state, followed without an init function (see `findReducerUse`).
      const hook = this.stateHook(call.expression);
      const library = !!signature.declaration && isExternalPath(signature.declaration.path);
      if (hook === 'useReducer' && call.arguments.length > 2) advice += `, and compute the first state in place: ${callee}(reducer, init(arg))`;
      else if (hook && hook !== 'useReducer' && library) {
        const one = this.shortText(input);
        advice = `Keep its id instead (${one}.id, in what ${callee} keeps), and read the fields from ${one} where they are shown`;
      }
      this.report('error', codes.typedAny, input, `${lost} ${advice}${this.importNote(own, source?.file ?? this.file)}.`, { recipe: 'type-inferred-any' });
    };
    for (const { argument, index, input } of comesBack ? inputs : []) {
      const given = this.typeAt(argument);
      if (!this.anyStands(this.facts.parameterType(signature, index), given)) continue;
      if (this.anyStands(this.facts.parameterType(declared, index), given)) continue;
      report(input, index, 'handed to');
      return true;
    }
    const { SignatureKind } = this.host.backend.sync;
    const returnOf = (type: Sync.Type) => this.checker.getSignaturesOfType(this.withoutNullish(type), SignatureKind.Call).map((each) => this.checker.getReturnTypeOfSignature(each));
    for (const { index, leaves } of returning) {
      const into = returnOf(this.facts.parameterType(signature, index));
      const intoDeclared = returnOf(this.facts.parameterType(declared, index));
      if (comesBack && into.some((type) => this.anyStands(type)) && !intoDeclared.some((type) => this.anyStands(type))) {
        const leaf = leaves.find((each) => into.some((type) => this.anyStands(type, this.typeAt(each))));
        if (leaf) {
          report(leaf, undefined, 'that a function it is given returns to');
          return true;
        }
      }
      if (!anyBeside) continue;
      // What it returns is of a type parameter bound by another the call infers as any (`useImperativeHandle<T, R extends T>(ref:
      // Ref<T>, init: () => R)` given a `Ref<any>`): the code keeps it where that other one is, typed any, and reads of it there
      // are not followed. Only where another argument's declared type holds that type parameter inside it (a ref, a box).
      const bounds = intoDeclared.flatMap((type) => type.flags & TypeFlags.TypeParameter ? [this.checker.getConstraintOfTypeParameter(type as Sync.TypeParameter)] : [])
        .filter((bound): bound is Sync.Type => !!bound && !!(bound.flags & TypeFlags.TypeParameter));
      if (!bounds.length) continue;
      const parameters = declared.getTypeParameters();
      const typeArguments = signature.getTypeArguments();
      for (const bound of bounds) {
        const position = parameters.findIndex((parameter) => parameter.id === bound.id);
        if (position < 0 || !typeArguments[position] || !this.anyStands(typeArguments[position]!)) continue;
        const keeper = call.arguments.findIndex((argument, other) => other !== index && argument.kind !== k.SpreadElement && !this.functionGiven(argument) &&
          !(this.facts.parameterType(declared, other).flags & TypeFlags.TypeParameter) && this.holdsTypeParameter(this.facts.parameterType(declared, other), bound) &&
          this.anyKept(this.typeAt(argument)));
        const leaf = keeper >= 0 ? leaves[0] : undefined;
        if (!leaf || said(leaf)) continue;
        // (Data inside what it returns, `({ todo })`: the fields go in its place.)
        const inner = this.skipOuter(leaf);
        const data = this.dataPart(inner) ?? leaf;
        const own = this.checker.typeToString(this.typeAt(leaf));
        const holder = call.arguments[keeper]!;
        // (Which fields its readers read through the handle the compiler cannot see: `fieldsToHand`, with what to write there.)
        const fields = this.fieldsToHand(this.facts.carried(this.withoutNullish(this.typeAt(data))));
        const text = this.shortText(data);
        const plain = `{ ${fields.map((field) => `${field}: ${text}.${field}`).join(', ')} }`;
        this.report('error', codes.typedAny, leaf,
          `"${this.shortText(leaf)}" is schema data (${own}) that a function it is given returns to ${callee}, which keeps it in "${this.shortText(holder)}", typed ` +
            `${this.checker.typeToString(this.typeAt(holder))}, where any stands for it, so the fields read from it there cannot be followed back to the query and ` +
            `are not fetched. ${same(data, leaf) ? `Return the fields its readers need as a plain object: (${plain})` : `Put the fields its readers need in place of "${text}": ${plain}`}.` +
            this.unseenNote(plain, 'its readers read'),
          { recipe: 'return-read-fields' });
        return true;
      }
    }
    return false;
  }

  /** Whether a declared type holds a type parameter in its type arguments, union members or the members of an object type written out (3 levels): `RefObject<T | null> | null`, `{ current: T | null }`. */
  private holdsTypeParameter(type: Sync.Type, parameter: Sync.Type, depth = 0): boolean {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    if (type.id === parameter.id) return true;
    if (depth > 3) return false;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.holdsTypeParameter(member, parameter, depth + 1));
    if (!(type.flags & TypeFlags.Object)) return false;
    if (type.getAliasTypeArguments().some((argument) => this.holdsTypeParameter(argument, parameter, depth + 1))) return true;
    if ((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) return this.facts.typeArguments(type).some((argument) => this.holdsTypeParameter(argument, parameter, depth + 1));
    // (An object type written out, `{ current: T | null }`: its members.)
    if (!((type as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous) || this.facts.callSignaturesOf(type).length) return false;
    const members = this.checker.getPropertiesOfType(type);
    return this.facts.typesOfSymbols(members).some((member) => this.holdsTypeParameter(member, parameter, depth + 1));
  }

  /**
   * Whether `any` is in a value's type anywhere a value can be kept: itself, a union's member, a type argument (of a
   * reference or an alias: `Ref<any>`, preact's `RefObject<any>`), a member of an object type written out (`{ current: any }`),
   * 3 levels, or where `anyStands` finds it (a member of an object type of the project).
   */
  private anyKept(type: Sync.Type, depth = 0): boolean {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Any) return true;
    if (depth > 3) return false;
    if (type.getAliasTypeArguments().some((argument) => this.anyKept(argument, depth + 1))) return true;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.anyKept(member, depth + 1));
    if (!(type.flags & TypeFlags.Object)) return false;
    const flags = (type as Sync.ObjectType).objectFlags;
    if (flags & ObjectFlags.Reference) return this.facts.typeArguments(type).some((argument) => this.anyKept(argument, depth + 1));
    // (An object type written out, a library's too: `{ current: any }`.)
    if (flags & ObjectFlags.Anonymous && !this.facts.callSignaturesOf(type).length) {
      return this.facts.typesOfSymbols(this.checker.getPropertiesOfType(type)).some((member) => this.anyKept(member, depth + 1));
    }
    // (An object type of the project with a member typed any: `Ref<{ todo: any }>`.)
    return this.anyStands(type);
  }

  /** Whether a type the checker inferred is any, or a list or an object written out with any in it (`{ todo: any }`). */
  private inferredAnyIn(type: Sync.Type, depth = 0): boolean {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Any) return true;
    if (depth > 2) return false;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionType).getTypes().some((member) => this.inferredAnyIn(member, depth + 1));
    if (!(type.flags & TypeFlags.Object)) return false;
    if (this.facts.isList(type)) return this.listItemTypes(type).some((item) => this.inferredAnyIn(item, depth + 1));
    if (!((type as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous) || this.facts.callSignaturesOf(type).length) return false;
    return this.facts.typesOfSymbols(this.checker.getPropertiesOfType(type)).some((member) => this.inferredAnyIn(member, depth + 1));
  }

  /** The first value of an object or list written out that is schema data by its type (`({ todo })`, `[todo]`), not inside a function. */
  private dataPart(literal: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    const parts: readonly Ast.Node[] = literal.kind === k.ObjectLiteralExpression ? (literal as Ast.ObjectLiteralExpression).properties.flatMap((property): Ast.Node[] =>
      property.kind === k.PropertyAssignment ? [(property as Ast.PropertyAssignment).initializer] : property.kind === k.ShorthandPropertyAssignment ? [property.name!] : [])
      : literal.kind === k.ArrayLiteralExpression ? (literal as Ast.ArrayLiteralExpression).elements.filter((element) => element.kind !== k.SpreadElement) : [];
    return parts.find((part) => !this.isFunctionLiteral(this.skipOuter(part)) && (this.carriedAt(part).length > 0 || this.skipOuter(part).kind === k.Identifier) &&
      this.facts.carried(this.withoutNullish(this.typeAt(part))).length > 0);
  }

  /** A function given as an argument: written there, or a function or a `const` of one this module declares, named there. */
  private functionGiven(argument: Ast.Node, anywhere = false): FnNode | undefined {
    const k = this.kind;
    const inner = this.skipOuter(argument);
    if (this.isFunctionLiteral(inner)) return inner as FnNode;
    if (inner.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(inner);
    if (!declaration || (anywhere ? isExternalPath(declaration.getSourceFile().fileName) : declaration.getSourceFile() !== this.sourceFile)) return undefined;
    if (declaration.kind === k.FunctionDeclaration && (declaration as Ast.FunctionDeclaration).body) return declaration as FnNode;
    if (declaration.kind !== k.VariableDeclaration || !this.isConstName((declaration as Ast.VariableDeclaration).name)) return undefined;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    const fn = initializer && this.skipOuter(initializer);
    return fn && this.isFunctionLiteral(fn) ? fn as FnNode : undefined;
  }

  /**
   * Whether an argument can make a generic call infer `any`, asked before the checker is: a function of the project with
   * `any` written in a parameter's type or its return type (`reduce(state: any, ...)`, of another module too), or a value
   * whose type, known already for a name or a member, is `any` or an alias given `any` (`Ref<any>`, `Ref<{ todo: any }>`).
   */
  private mayInferAny(argument: Ast.Node): boolean {
    const k = this.kind;
    if (argument.kind === k.SpreadElement) return false;
    const fn = this.functionGiven(argument, true);
    if (fn) {
      const writesAny = (node: Ast.Node | undefined): boolean => {
        if (!node) return false;
        if (node.kind === k.AnyKeyword) return true;
        let found = false;
        node.forEachChild((child) => {
          found ||= writesAny(child);
        });
        return found;
      };
      return fn.parameters.some((parameter) => writesAny(parameter.type)) || writesAny(fn.type);
    }
    const inner = this.skipOuter(argument);
    if (inner.kind !== k.Identifier && inner.kind !== k.PropertyAccessExpression && inner.kind !== k.ElementAccessExpression) return false;
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    const type = this.typeAt(argument);
    if (type.flags & TypeFlags.Any) return true;
    return type.getAliasTypeArguments().some((given) => given.flags & TypeFlags.Any ||
      (given.flags & TypeFlags.Object && (given as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous && this.inferredAnyIn(given)));
  }

  /**
   * The parameter typed `any` of a function given to a call beside schema data, which made the call infer `any` for the
   * data (`reduce(state: any, ...)` given to `useReducer`): written in the call, or a function or `const` of one of this
   * module named there. Each other argument is looked at; only one such parameter is named, and nothing when it is not one
   * written `any` of a function this module declares.
   */
  private anySource(call: Ast.CallExpression, dataIndex: number | undefined): { why: string; advice?: (own: string) => string; file?: string } | undefined {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    for (const [index, argument] of call.arguments.entries()) {
      if (index === dataIndex || argument.kind === k.SpreadElement) continue;
      const fn = this.functionGiven(argument, true);
      if (!fn) {
        if (this.typeAt(argument).flags & TypeFlags.Any) return { why: `"${this.shortText(argument)}" is typed any` };
        continue;
      }
      const named = this.isFunctionLiteral(this.skipOuter(argument)) ? 'the function it is given' : `"${this.shortText(argument)}"`;
      // (A function of another module: the type is imported there.)
      const file = fn.getSourceFile() === this.sourceFile ? undefined : fn.getSourceFile().fileName;
      for (const parameter of fn.parameters) {
        const type = parameter.type;
        if (!type || parameter.name.kind !== k.Identifier) continue;
        const name = this.foreignText(parameter.name);
        if (type.kind === k.AnyKeyword && !parameter.dotDotDotToken) {
          return {
            why: `"${name}" of ${named} is typed any`,
            advice: (own) => `Type "${name}" as ${own}${file ? ` where "${this.shortText(argument)}" is declared` : ''}`,
            file,
          };
        }
        if (parameter.dotDotDotToken && type.kind === k.ArrayType && (type as Ast.ArrayTypeNode).elementType.kind === k.AnyKeyword) {
          return {
            why: `the rest parameter "${name}" of ${named} is typed any[]`,
            advice: (own) => `Declare its first parameter on its own, typed ${own}, before "...${name}", and read that where the body reads ${name}[0]`,
            file,
          };
        }
      }
      if (fn.type?.kind === k.AnyKeyword) return { why: `${named} returns any`, advice: (own) => `Type what ${named} returns as ${own}`, file };
    }
    return undefined;
  }

  /**
   * Schema data that a call gives back typed with `any` in it (TACTIQL1160): type arguments with `any` written at the call
   * (`useState<readonly any[]>(todo.steps)`, `new Map<string, any>(...)`), `Object.assign` into an `any`, and a narrowing
   * to a type with `any` in it (`Array.isArray` makes a readonly list `any[]`; `x is any[]`, `asserts x is any[]`), taken
   * from the call's signature as the narrowing takes it.
   */
  protected checkAnyCalls(calls: readonly CallLike[]): void {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    // The first part of an argument that holds schema data (`todo.steps` in `[['k', todo.steps]]`), not inside a function.
    const holding = (argument: Ast.Node): Ast.Node | undefined => {
      if (this.carriedAt(argument).length) return argument;
      let found: Ast.Node | undefined;
      const visit = (node: Ast.Node) => {
        if (found || this.isFunctionBoundary(node)) return;
        if ((node.kind === k.Identifier || node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) && this.carriedAt(node).length) {
          found = node;
          return;
        }
        node.forEachChild(visit);
      };
      argument.forEachChild(visit);
      return found;
    };
    const covered = (node: Ast.Node) => {
      const start = node.getStart(this.sourceFile);
      return this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start >= start && diagnostic.end <= node.end);
    };
    // Every type and signature below in a few round trips to the checker, not one per call: the types of the arguments a
    // predicate can narrow and of type arguments, then the signatures of the calls that may narrow.
    const withArguments = calls.filter((each) => (each.kind === k.CallExpression || each.kind === k.NewExpression) &&
      ((each as Ast.CallExpression).arguments ?? []).length > 0) as Ast.CallExpression[];
    // A type predicate narrows a reference (`todos`, `props.todos`, `rows[0]`), not a value written in place.
    const reference = (argument: Ast.Node) => {
      const inner = this.skipOuter(argument);
      return inner.kind === k.Identifier || inner.kind === k.PropertyAccessExpression || inner.kind === k.ElementAccessExpression;
    };
    this.prefetchTypes(withArguments.flatMap((call) => [...call.arguments.filter(reference), ...(call.typeArguments ?? [])]));
    // An argument holding schema data or typed unknown (or any), which may hold it.
    const mayNarrow = (call: Ast.CallExpression) => call.kind === k.CallExpression && call.arguments.some((argument) =>
      reference(argument) && (this.typeAt(argument).flags & (TypeFlags.Unknown | TypeFlags.Any) || this.carriedAt(argument).length));
    this.prefetchSignatures(withArguments.filter(mayNarrow));
    for (const call of withArguments) {
      const args = call.arguments;
      const callee = this.skipOuter(call.expression);
      if (call.typeArguments?.some((argument) => this.anyStands(this.typeAt(argument)))) {
        // An argument holding schema data whose own type the type arguments write with any at or below where it holds it
        // (`useState<{ todo: Todo; extra: any }>({ todo, extra: 1 })` keeps no data under any).
        const under = args.find((argument) => !!holding(argument) && call.typeArguments!.some((written) => this.anyStands(this.typeAt(written), this.typeAt(argument))));
        const input = under && holding(under);
        if (!input || covered(call)) continue;
        const written = call.typeArguments.map((argument) => this.text(argument)).join(', ');
        this.report('error', codes.typedAny, call,
          `"${this.shortText(input)}" is schema data (${this.checker.typeToString(this.typeAt(input))}) handed to ${this.shortText(callee)} with the type ` +
            `argument${call.typeArguments.length > 1 ? 's' : ''} <${written}>, where any stands for it or for data inside it, so the fields read from what comes ` +
            `back cannot be followed back to the query and are not fetched. Leave the type arguments out, or write the data's type in them.`,
          { recipe: 'remove-any' });
        continue;
      }
      if (callee.kind === k.PropertyAccessExpression && this.text(callee) === 'Object.assign' && this.typeAt(args[0]!).flags & TypeFlags.Any) {
        const input = args.slice(1).map(holding).find(Boolean);
        if (!input || covered(call)) continue;
        this.report('error', codes.typedAny, args[0]!,
          `"${this.shortText(input)}" is schema data copied by Object.assign into "${this.shortText(args[0]!)}", which is typed any, so the copy is any and the ` +
            'fields read from it cannot be followed back to the query and are not fetched. Copy it into an object typed by the data: { ...' +
            `${this.shortText(input)} }.`,
          { recipe: 'remove-any' });
        continue;
      }
      if (!call.typeArguments?.length && this.inferredAny(call, holding)) continue;
      // A narrowing: only an argument that holds schema data or is typed unknown, which may hold it.
      if (!mayNarrow(call)) continue;
      const signature = this.signatureOf(call);
      if (this.checker.isUnknownSignature(signature)) continue;
      const predicate = this.checker.getTypePredicateOfSignature(signature) as { parameterIndex?: number; type?: Sync.Type } | undefined;
      if (!predicate?.type || predicate.parameterIndex === undefined || !this.anyStands(predicate.type)) continue;
      const argument = args[predicate.parameterIndex];
      if (!argument || argument.kind === k.SpreadElement || !this.narrowsAfter(call, signature)) continue;
      const declared = this.typeAt(argument);
      const carried = this.carriedAt(argument).length > 0;
      if (!carried && !this.resolve(argument).targets.length) continue;
      // The narrowing keeps a member that is already of the type, and gives the predicate's type (or both) to the others.
      const members = declared.flags & TypeFlags.Union ? (declared as Sync.UnionOrIntersectionType).getTypes() : [declared];
      const narrowed = members.some((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined)) &&
        (!carried || this.facts.carried(member).length > 0) && (member.flags & TypeFlags.Unknown || !this.checker.isTypeAssignableTo(member, predicate.type!)));
      if (!narrowed || covered(call)) continue;
      const own = this.checker.typeToString(declared);
      this.report('error', codes.typedAny, argument,
        `"${this.shortText(argument)}" is schema data (${carried ? own : 'typed unknown here'}) that ${this.shortText(callee)}() narrows to ` +
          `${this.checker.typeToString(predicate.type)}, where any stands for it or for data inside it, so the fields read from it after that cannot be followed ` +
          `back to the query and are not fetched. ${carried ? `It is ${own} already: read it as it is (test it against null where it may be missing).` : 'Keep the type it has where it comes from instead of unknown, and read it typed.'}`,
        { recipe: 'narrowed-any' });
    }
  }

  /**
   * Whether a call of a type predicate narrows what comes after it: a condition (`if`, `? :`, a loop's, the left of `&&` or
   * `||`, through `!` and parentheses), or, for `asserts`, a statement of its own. As a value (`[Array.isArray(todos)]`) it
   * narrows nothing.
   */
  private narrowsAfter(call: Ast.CallExpression, signature: Sync.Signature): boolean {
    const k = this.kind;
    if (call.parent?.kind === k.ExpressionStatement) {
      return !!(this.checker.getReturnTypeOfSignature(signature).flags & this.host.backend.sync.TypeFlags.Void);
    }
    let at: Ast.Node = call;
    for (;;) {
      const parent = at.parent;
      if (!parent) return false;
      if (parent.kind === k.ParenthesizedExpression || (parent.kind === k.PrefixUnaryExpression && (parent as Ast.PrefixUnaryExpression).operator === k.ExclamationToken)) {
        at = parent;
        continue;
      }
      if (parent.kind === k.BinaryExpression) {
        const binary = parent as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if (operator !== k.AmpersandAmpersandToken && operator !== k.BarBarToken) return false;
        if (same(binary.left, at)) return true;
        at = parent;
        continue;
      }
      if (parent.kind === k.IfStatement || parent.kind === k.WhileStatement || parent.kind === k.DoStatement) return same((parent as Ast.IfStatement).expression, at);
      if (parent.kind === k.ConditionalExpression) return same((parent as Ast.ConditionalExpression).condition, at);
      if (parent.kind === k.ForStatement) return same((parent as Ast.ForStatement).condition, at);
      return false;
    }
  }

  /**
   * A call of a callee typed any (an import that does not resolve, a name its module does not export, a module declared
   * without types, a value typed any) handed schema data, as an argument or as what a function it is given returns, where
   * what it returns is used, or where it is given a function literal with a parameter typed any it may call with the data
   * (TACTIQL1160): typed any, that data cannot be followed back to the query, and the fields read from it are not fetched.
   * (Otherwise what the callee may read of the data is TACTIQL1096's.)
   */
  protected checkUntypedCalls(calls: readonly CallLike[], tags: readonly Ast.TaggedTemplateExpression[] = []): void {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const holds = (node: Ast.Node) => this.carriedAt(node).length > 0 || this.typeHolds(this.withoutNullish(this.typeAt(node)));
    const valueOf = (argument: Ast.Node) => this.skipOuter(argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument);
    const hands = (argument: Ast.Node): boolean => {
      const value = valueOf(argument);
      if (this.isFunctionLiteral(value)) return this.returnsOf(value).some((returned) => holds(returned));
      return holds(value);
    };
    // A function literal whose parameter is typed any (`(t) => t.text` too): the callee may call it with the data.
    const takesAny = (argument: Ast.Node) => {
      const value = valueOf(argument);
      return this.isFunctionLiteral(value) && value.parameters.some((parameter) => !!(this.typeAt(parameter).flags & TypeFlags.Any));
    };
    // The callees' types in one round trip, then what the calls of those typed any are given in another.
    const candidates = calls.filter((node) => (node.kind === k.CallExpression || node.kind === k.NewExpression) &&
      !!(node as Ast.CallExpression).arguments?.length && this.skipOuter((node as Ast.CallExpression).expression).kind !== k.SuperKeyword &&
      this.skipOuter((node as Ast.CallExpression).expression).kind !== k.ImportKeyword) as Ast.CallExpression[];
    // A tag typed any is a callee typed any: its substitutions are its arguments (QA13 #8).
    const tagged = tags.filter((tag) => tag.template.kind === k.TemplateExpression);
    this.prefetchTypes([...candidates.map((call) => this.skipOuter(call.expression)), ...tagged.map((tag) => this.skipOuter(tag.tag))]);
    const untyped = [
      ...candidates.filter((call) => !!(this.typeAt(this.skipOuter(call.expression)).flags & TypeFlags.Any)),
      ...tagged.filter((tag) => !!(this.typeAt(this.skipOuter(tag.tag)).flags & TypeFlags.Any)),
    ];
    const argumentsOf = (call: Ast.CallExpression | Ast.TaggedTemplateExpression) => this.argumentsOf(call).slice(call.kind === k.TaggedTemplateExpression ? 1 : 0);
    this.prefetchTypes(untyped.flatMap((call) => argumentsOf(call).flatMap((argument) => {
      const value = valueOf(argument);
      return this.isFunctionLiteral(value) ? this.returnsOf(value) : [value];
    })));
    for (const call of untyped) {
      const callee = this.skipOuter(this.calleeOf(call));
      const input = argumentsOf(call).find(hands);
      if (!input) continue;
      // What it returns, kept (not a statement of its own, not `void`), or a function it may hand the data to.
      let user = call.parent;
      while (user && (this.isWrapper(user) || user.kind === k.AwaitExpression)) user = user.parent;
      const used = !!user && user.kind !== k.ExpressionStatement && user.kind !== k.VoidExpression;
      const back = used ? undefined : argumentsOf(call).find(takesAny);
      if (!used && !back) continue;
      // (One already says the data is lost there: a cast of what comes back, see `checkErasures`.)
      const start = call.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start <= start && diagnostic.end >= call.end)) continue;
      const name = this.shortText(callee);
      const given = valueOf(input);
      const what = this.isFunctionLiteral(given) ? `what "${this.shortText(given)}" returns` : `"${this.shortText(given)}"`;
      const where = back ? `what it calls "${this.shortText(valueOf(back))}" with` : `what "${this.shortText(call)}" returns`;
      this.report('error', codes.typedAny, call,
        `"${name}" is typed any here (${this.whyAny(callee)}) and is handed schema data, ${what}: ${where} may be that data, ` +
          'but typed any it cannot be followed back to the query, so the fields read from it are not fetched. ' +
          `Give "${name}" a type that says what it returns and calls its functions with (fix the import, declare the module's ` +
          'types, or annotate it), or read the fields before the call and hand those.',
        { recipe: 'type-callee' });
    }
  }

  /**
   * A JSX element is a call of its component: `<Row todo={todo} />` hands `todo` to `Row({ todo })`. A tag typed any (an
   * import that does not resolve, a name its module does not export, a package declared without types, a value typed
   * any) that is no component of the project the compiler follows, given schema data in an attribute, a spread or a
   * child, is TACTIQL1160 as the call is: what the component reads of the data cannot be followed back to the query.
   */
  protected checkUntypedTags(calls: readonly CallLike[]): void {
    const { TypeFlags } = this.host.backend.sync;
    const elements = calls.filter((node) => !this.isCallLike(node) && !this.isIntrinsicTag(node.tagName)) as (Ast.JsxSelfClosingElement | Ast.JsxOpeningElement)[];
    this.prefetchTypes(elements.map((element) => element.tagName));
    for (const element of elements) {
      if (!(this.typeAt(element.tagName).flags & TypeFlags.Any)) continue;
      const given = this.callInputs(element).inputs.find((input) => this.carriedAt(input.expression).length > 0 ||
        this.typeHolds(this.withoutNullish(this.typeAt(input.expression))));
      // (A tag the compiler already said it cannot see into, TACTIQL1055 with why, `choose(flag ? A : B)` of a `choose` typed any: that.)
      if (!given || this.calleeFunction(element) || this.unknownTags.has(element.getStart(this.sourceFile))) continue;
      const name = this.shortText(element.tagName);
      const what = this.shortText(this.skipOuter(given.expression));
      this.report('error', codes.typedAny, element.tagName,
        `"${name}" is typed any here (${this.whyAny(element.tagName)}) and is given schema data, "${what}"` +
          `${given.spread ? ' spread into its props' : given.name === 'children' ? ' as a child' : ''}: what it reads of the data cannot be followed back ` +
          `to the query, so those fields are not fetched. Give "${name}" a type (fix the import, declare the module's types, or render a ` +
          'component of this project), or read the fields here and hand those.',
        { recipe: 'type-component' });
    }
  }

  /** `<div>`, `<my-element>`: an element of the DOM, not a component. */
  protected isIntrinsicTag(tag: Ast.Node): boolean {
    return tag.kind === this.kind.Identifier && /^[a-z]|-/.test((tag as Ast.Identifier).text);
  }

  /**
   * Schema data handed as a prop the component's props do not have (`<Row todo={todo} />` to `Row(props: { label:
   * string })`), or as a property of an object written in a call that its parameter does not have: inside the callee the
   * data is not schema data to the type checker (which says so too), so what the callee reads of it is not fetched.
   * TACTIQL1160 at the prop. Only where the place is typed with properties: not any, unknown, a type parameter or an index
   * signature, which other checks judge.
   */
  protected checkUndeclaredProps(calls: readonly CallLike[]): void {
    const { TypeFlags } = this.host.backend.sync;
    const loose = TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.Never;
    for (const node of calls) {
      if (!this.isCallLike(node) && this.isIntrinsicTag(node.tagName)) continue;
      // (A named input is a JSX attribute or child, or a property of an object literal argument.)
      const inputs = this.callInputs(node).inputs;
      const holding = inputs.filter((input) => !input.spread && input.name !== undefined && !input.nested &&
        this.carriedAt(input.expression).length > 0);
      // A spread of an object that holds data in a property (`{...{ todo }}`, `{...extra}`): each such property, by name.
      // Not the component's own props handed on (`{...rest}`), and not the data itself spread (`{...todo}`, its fields).
      const spread = inputs.filter((input) => input.spread && !input.nested && !this.passedThrough(input.expression) && !this.carriedAt(input.expression).length)
        .flatMap((input) => this.dataMembers(input.expression).map((name) => ({ ...input, name, spreadOf: input.expression })));
      holding.push(...spread);
      if (!holding.length) continue;
      const callee = this.isCallLike(node) ? this.skipOuter(node.expression) : node.tagName;
      if (this.typeAt(callee).flags & TypeFlags.Any) continue;
      const signature = this.signatureOf(node);
      if (this.checker.isUnknownSignature(signature)) continue;
      for (const input of holding) {
        const place = this.withoutNullish(this.constraintOf(this.facts.parameterType(signature, input.index)));
        if (place.flags & loose) continue;
        const members = place.flags & TypeFlags.Union ? (place as Sync.UnionOrIntersectionType).getTypes() : [place];
        if (members.some((member) => member.flags & loose || !(member.flags & (TypeFlags.Object | TypeFlags.Intersection)) ||
          this.checker.getIndexInfosOfType(member).length > 0 || this.facts.propertyType(member, input.name!) !== undefined)) continue;
        // (Through `createElement(Badge, { ... })`: Badge's props.)
        const component = this.isCallLike(node) && /(^|\.)createElement$/.test(this.text(callee)) && node.arguments?.[0] &&
          this.skipOuter(node.arguments[0]).kind === this.kind.Identifier ? this.text(this.skipOuter(node.arguments[0])) : undefined;
        const props = !this.isCallLike(node) || component !== undefined;
        const spreadOf = (input as { spreadOf?: Ast.Node }).spreadOf;
        if (spreadOf) {
          const name = component ?? this.shortText(callee);
          const where = props ? `<${name}>, whose props have no "${input.name}"` : `${name}(), whose parameter has no "${input.name}"`;
          this.report('error', codes.typedAny, spreadOf,
            `"${input.name}" is schema data spread from "${this.shortText(spreadOf)}" into ${where}: inside ${name} it is not schema data to the type ` +
              `checker, so what ${name} reads of it cannot be followed back to the query and is not fetched. Add "${input.name}" to ` +
              `${props ? 'its props' : 'its parameter'}, typed with the generated type, or leave it out of what is spread.`,
            { recipe: 'declare-prop' });
          continue;
        }
        const at = input.expression.parent?.kind === this.kind.JsxExpression ? input.expression.parent.parent!.kind === this.kind.JsxAttribute
          ? (input.expression.parent.parent as Ast.JsxAttribute).name : input.expression : input.expression.parent?.kind === this.kind.PropertyAssignment
          ? (input.expression.parent as Ast.PropertyAssignment).name : input.expression;
        const name = component ?? this.shortText(callee);
        const where = props ? `<${name}>, whose props have no "${input.name}"` : `${name}(), whose parameter has no "${input.name}"`;
        this.report('error', codes.typedAny, at,
          `"${input.name}" is handed to ${where}: inside ${name} it is not schema data to the type checker, so what ${name} reads of it ` +
            `cannot be followed back to the query and is not fetched. Add "${input.name}" to ${props ? 'its props' : 'its parameter'}, ` +
            'typed with the generated type, or leave it out.',
          { recipe: 'declare-prop' });
      }
    }
  }

  /** The properties of a value's type that hold schema data (`todo` of `{ label: string; todo: Todo }`), by name. */
  private dataMembers(value: Ast.Node): string[] {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.withoutNullish(this.typeAt(value));
    if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection))) return [];
    const properties = this.checker.getPropertiesOfType(type);
    if (!properties.length) return [];
    const types = this.facts.typesOfSymbols(properties);
    return properties.filter((_, index) => this.facts.carried(this.withoutNullish(types[index]!)).length > 0).map((property) => property.name);
  }

  /** Whether a spread hands on the function's own parameter or a part of it (`{...props}`, `{...rest}`): its props passed through. */
  private passedThrough(value: Ast.Node): boolean {
    const k = this.kind;
    const root = this.rootOf(value);
    if (root.kind !== k.Identifier) return false;
    let declaration: Ast.Node | undefined = this.declarationOf(root);
    while (declaration?.kind === k.BindingElement) declaration = declaration.parent?.parent;
    return declaration?.kind === k.Parameter;
  }

  /** For `checkUntypedCalls`: why a callee is typed any, as far as its import says. */
  protected whyAny(callee: Ast.Node, depth = 0): string {
    const k = this.kind;
    const root = this.rootOf(callee);
    const declaration = root.kind === k.Identifier ? this.symbolAt(root)?.declarations[0]?.resolve() : undefined;
    // `const keep = untyped.keep`: what it is a copy of.
    const initializer = declaration?.kind === k.VariableDeclaration && !(declaration as Ast.VariableDeclaration).type ? (declaration as Ast.VariableDeclaration).initializer : undefined;
    if (initializer && depth < 4 && this.rootOf(initializer).kind === k.Identifier) return this.whyAny(initializer, depth + 1);
    let statement: Ast.Node | undefined = declaration;
    while (statement && statement.kind !== k.ImportDeclaration && statement.kind !== k.SourceFile) statement = statement.parent;
    if (!declaration || statement?.kind !== k.ImportDeclaration) return `"${this.shortText(callee)}" is a value of type any`;
    const specifier = (statement as Ast.ImportDeclaration).moduleSpecifier;
    // The factory that produced a component can be imported in a different module.
    const from = specifier.getText();
    const module = this.symbolAt(specifier);
    if (!module) return `the module ${from} it is imported from does not resolve`;
    // (`declare module 'x';` alone: every import of it is any. One declared with a body exports what it says.)
    const ambient = module.declarations.every((handle) => handle.kind === k.ModuleDeclaration && !(handle.resolve() as Ast.ModuleDeclaration | undefined)?.body);
    if (ambient) return `the module ${from} is declared without types`;
    const named = declaration.kind === k.ImportSpecifier ? (declaration as Ast.ImportSpecifier).propertyName ?? (declaration as Ast.ImportSpecifier).name : undefined;
    if (!named) return `what the module ${from} exports is typed any`;
    // An export that is there whose value the checker types any (`export const Session = createContext(...)` where
    // `createContext` does not resolve) is not a missing one: that would send the reader to the wrong file.
    const exported = this.checker.getExportsOfModule(module).some((symbol) => symbol.name === named.getText());
    return exported ? `what the module ${from} exports as "${named.getText()}" is typed any` : `the module ${from} has no export "${named.getText()}"`;
  }

  /**
   * A type annotation can lose the type of a member or callback result before
   * any call. Compare the whole value with the type written for it, including
   * the array, function and object literals that sinkFlows leaves out.
   */
  protected checkAnnotatedValues(values: readonly Ast.Node[]): void {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const annotated: { value: Ast.Node; given: Sync.Type }[] = [];
    for (const value of values) {
      const parent = value.parent;
      if (!parent) continue;
      if (parent.kind === k.NewExpression) {
        if (this.isExternalCallLike(parent as Ast.NewExpression)) continue;
      } else if (parent.kind !== k.VariableDeclaration && parent.kind !== k.PropertyDeclaration && parent.kind !== k.BinaryExpression &&
        parent.kind !== k.AsExpression && parent.kind !== k.TypeAssertionExpression && !this.anyByName(value)) continue;
      if (this.primitiveOnly(value) || this.plainPropLiteral(value)) continue;
      const given = this.typeAt(value);
      if (!(given.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union)) || this.primitiveType(given)) continue;
      // An array of scalars has no object or callback to lose, regardless
      // of the receiving type. Its item type is shared across the module.
      if (this.facts.isArray(given)) {
        const [item] = this.facts.typeArguments(given);
        if (item && this.primitiveType(item)) continue;
      }
      annotated.push({ value, given });
    }
    const targets = this.contextualTypes(annotated.map(({ value }) => value));
    const factories = new Map<number, 'once' | 'plain' | 'check'>();
    for (const [index, { value, given }] of annotated.entries()) {
      const target = targets[index];
      if (target?.isTypeParameter() && given.flags & TypeFlags.Intersection &&
        (given as Sync.UnionOrIntersectionType).getTypes().some((part) => part.id === target.id)) continue;
      if (!target || target.id === given.id) continue;
      // Code generators assign one factory to a different type per model.
      // If even any loses nothing from this value, expanding every factory
      // method again for each model cannot find an erased field.
      if (value.kind === k.Identifier && given.flags & TypeFlags.Object &&
        this.facts.callSignaturesOf(given).length && this.checker.getPropertiesOfType(given).length) {
        const state = factories.get(given.id);
        if (state === 'plain') continue;
        if (!state) factories.set(given.id, 'once');
        else if (state === 'once') {
          const plain = this.erasedDataPath(given, this.checker.getAnyType(), () => [], undefined, new Set(), [], true) === undefined;
          factories.set(given.id, plain ? 'plain' : 'check');
          if (plain) continue;
        }
      }
      if (this.erasedDataPath(given, target, () => [value]) === undefined) continue;
      if (value.parent.kind === k.BinaryExpression && this.typedByFlow((value.parent as Ast.BinaryExpression).left)) continue;
      this.anyInside(value);
    }
  }

  /**
   * Where the declared type of a context or parameter replaces query data with
   * any. Compare corresponding members: a scalar under any loses no fields, and
   * a typed sibling does not account for a second, untyped copy of the data.
   */
  protected erasedDataPath(
    provided: Sync.Type,
    declared: Sync.Type,
    values: Origins | undefined,
    overwritten?: ReadonlySet<string>,
    seen = new Set<string>(),
    outer: readonly number[] = [],
    typeOnly = false,
  ): string | undefined {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    if (provided.id === declared.id) return undefined;
    // The checker has forgotten an unknown's origin. Look back through the
    // values at this member before ruling out an object passed as unknown.
    if (provided.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive) && declared.flags & TypeFlags.Any) {
      // An unknown whose origin matters rules out a type-only answer. Two
      // factories with the same type can return different values here.
      if (typeOnly && values) return '';
      for (const value of values?.() ?? []) {
        if ('fromQuery' in value) return '';
        if (this.carriedAt(value).length || this.looseData(value).length) return '';
        // The unknown can hide the whole container (including a function).
        // Recover the type before its cast or annotation and compare again.
        const inner = this.skipOuter(value);
        const variable = inner.kind === this.kind.Identifier ? this.declarationOf(inner) : undefined;
        if (variable && variable.getSourceFile().fileName !== this.file &&
          this.getterOrigins(value).some((item) => 'fromQuery' in item)) return CALLED;
        const initial = variable?.getSourceFile().fileName === this.file && variable.kind === this.kind.VariableDeclaration
          ? (variable as Ast.VariableDeclaration).initializer : undefined;
        const source = initial ?? inner;
        const key = 'value:' + keyOf(source);
        if (seen.has(key)) continue;
        seen.add(key);
        const lost = this.erasedDataPath(this.typeAt(source), declared, () => [source], undefined, seen, outer);
        if (lost !== undefined) return lost;
      }
      return undefined;
    }
    const target = this.withoutNullish(this.constraintOf(declared));
    const erased = !!(target.flags & TypeFlags.Any);
    if (!erased && !(target.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union))) return undefined;
    // At a function type without any properties, only the return value can
    // expose a field. Follow non-scalar results below the recursion guard.
    const callable = !erased && !(target.flags & TypeFlags.Union) && this.facts.callSignaturesOf(target).length > 0;
    if (callable && !this.checker.getPropertiesOfType(target).length && !this.checker.getIndexInfosOfType(target).length) {
      if (this.scalarResults(target)) return undefined;
      const returns = this.facts.callSignaturesOf(target).map((s) => this.checker.getReturnTypeOfSignature(s));
      if (this.facts.callSignaturesOf(provided).every((s) => {
        const from = this.checker.getReturnTypeOfSignature(s);
        return returns.every((to) => from.id === to.id);
      })) return undefined;
    }
    const source = this.constraintOf(this.withoutNullish(provided));
    if (source.id === target.id || !(source.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union))) return undefined;
    const key = `${source.id}:${target.id}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    let enclosing = outer;
    const below = (from: Sync.Type, to: Sync.Type, step: string, origins?: Origins): string | undefined => {
      const lost = this.erasedDataPath(from, to, origins, step ? undefined : overwritten, seen, enclosing, typeOnly);
      return lost === undefined ? undefined : step + lost;
    };
    if (source.flags & TypeFlags.Union || target.flags & TypeFlags.Union) {
      for (const from of this.unionMembers([source])) for (const to of this.unionMembers([target])) {
        const lost = below(from, to, '', values);
        if (lost !== undefined) return lost;
      }
      return undefined;
    }
    // A tuple's number index is the union of every position. In [Todo, any] it
    // would put a Todo in the untyped slot even when that slot holds a string.
    if (!erased && this.checker.isTupleType(source) && this.checker.isTupleType(target)) {
      const items = this.facts.typeArguments(source);
      const slots = this.facts.typeArguments(target);
      if (items.length === slots.length) {
        for (const [i, item] of items.entries()) {
          const origins = originsAt(values, String(i), (value) => this.spreadItems(value)?.slice(i, i + 1) ?? []);
          const lost = below(item, slots[i]!, `[${i}]`, origins);
          if (lost !== undefined) return lost;
        }
        return undefined;
      }
    }
    if (this.facts.carried(source).length && (erased || this.anyStands(target, source))) return '';
    if (!erased && this.facts.direct(target).length) return undefined;
    if (this.facts.isList(source)) {
      if (typeOnly && this.checker.isTupleType(source)) return '';
      const item = this.checker.getIndexTypeOfType(source, IndexKind.Number);
      const as = erased ? target : this.checker.getIndexTypeOfType(target, IndexKind.Number);
      const origins = originsAt(values, ELEMENT, (value) => this.propertyValues(value, ELEMENT).values);
      return item && as ? below(item, as, '[]', origins) : undefined;
    }
    // Promise<T> and Map<K, V> carry their arguments. Following every method of
    // the library instead walks the DOM and an infinite chain of then() results.
    // A recursive generic in the project can also grow a new type at every turn
    // (Tree<T> has a next: Tree<T[]>). On re-entry check its arguments.
    const alias = source.getAliasSymbol();
    const symbol = alias ?? source.getSymbol();
    const parameters = alias ? source.getAliasTypeArguments() : this.facts.typeArguments(source);
    const library = symbol && this.libraryType(symbol);
    if (symbol && (library || (parameters.length && outer.includes(symbol.id)))) {
      const into = target.getAliasSymbol() ? target.getAliasTypeArguments() : this.facts.typeArguments(target);
      for (const [i, parameter] of parameters.entries()) {
        const as = erased ? target : into[i];
        // A promise carries the same query origin through await.
        const lost = as && below(parameter, as, '', source.getSymbol()?.name === 'Promise' ? values : undefined);
        if (lost !== undefined) return lost;
      }
      // A function returned by bind with leading arguments has a signature
      // from the standard library. Its result still belongs to the project.
      if (!library || outer.includes(symbol.id) || !(erased || callable)) return undefined;
    }
    if (symbol && (parameters.length || library)) enclosing = [...outer, symbol.id];
    // A callback hands the data back to its caller.
    if (erased || callable) for (const signature of this.facts.callSignaturesOf(source)) {
      const result = this.checker.getReturnTypeOfSignature(signature);
      const returns = erased ? [target] : this.facts.callSignaturesOf(target).map((s) => this.checker.getReturnTypeOfSignature(s));
      for (const to of returns) {
        const origins = originsAt(values, CALLED, (value) => this.getterOrigins(value));
        const lost = below(result, to, CALLED, origins);
        if (lost !== undefined) return lost;
      }
    }
    if (library) return undefined;
    const [properties, indexes] = this.facts.recordMembers(source);
    for (const index of indexes) {
      const into = erased ? [target] : this.checker.getIndexInfosOfType(target).map((info) => info.valueType);
      for (const to of into) {
        const lost = below(index.valueType, to, '[key]');
        if (lost !== undefined) return lost;
      }
    }
    let members = properties;
    // Narrowing a large object such as globalThis to one property cannot
    // expose any of the other members through the new type.
    if (!erased && members.length > 16 && !this.checker.getIndexInfosOfType(target).length) {
      const visible = new Set(this.checker.getPropertiesOfType(target).map((member) => member.name));
      members = members.filter((member) => visible.has(member.name));
    }
    if (!members.length) return undefined;
    const fields = this.facts.typesOfSymbols(members);
    for (const [i, member] of members.entries()) {
      if (overwritten?.has(member.name)) continue;
      const field = fields[i]!;
      if (field.flags & TypeFlags.Any || this.primitiveType(field)) continue;
      const to = erased ? target : this.facts.propertyType(target, member.name) ?? this.checker.getIndexTypeOfType(target, IndexKind.String);
      if (!to) continue;
      const origins = originsAt(values, member.name, (value) => this.propertyValues(value, member.name).values);
      const lost = below(field, to, '.' + member.name, origins);
      if (lost !== undefined) return lost;
    }
    return undefined;
  }

  /** A query returned by a getter, including one it calls in another module.
   * Keep local returns too: a value from the enclosing scope need not be
   * part of the getter's own operation. */
  private getterOrigins(value: Ast.Node): Origin[] {
    const out: Origin[] = [];
    const found = this.functionsCalled(this.boundOf(value)?.fn ?? value);
    // A function forwarding a parameter to an untyped reader can hide
    // the same query data as a caller passing the getter itself.
    const getters = [...found.fns];
    for (const param of found.params) getters.push(...this.host.bindersOf(param.fn, param.index, param.path, true).fns);
    for (const fn of getters) {
      if (!fn.body) continue;
      const file = fn.getSourceFile().fileName;
      if (isExternalPath(file)) continue;
      if (file === this.file) out.push(...this.returnsOf(fn));
      this.visitQueryReturns(this.host.summaryFor(fn), [], (fromQuery) => out.push({ fromQuery }));
    }
    return out;
  }

  /** A later named property replaces that member of an earlier spread. */
  private overwrittenKeys(expression: Ast.Node): Set<string> | undefined {
    const k = this.kind;
    const spread = expression.parent;
    if (!spread || (spread.kind !== k.JsxSpreadAttribute && spread.kind !== k.SpreadAssignment)) return;
    const after = new Set<string>();
    for (const item of (spread.parent as Ast.JsxAttributes | Ast.ObjectLiteralExpression).properties) {
      if (item.pos < spread.end || item.kind === k.JsxSpreadAttribute || item.kind === k.SpreadAssignment) continue;
      const name = this.nameOfProperty((item as Ast.PropertyAssignment).name);
      if (name !== undefined) after.add(name);
    }
    return after;
  }

  /** A primitive or an unconstrained T exposes no untyped fields to the function body. */
  private scalarResults(type: Sync.Type): boolean {
    return this.facts.callSignaturesOf(type).every((s) => {
      const result = this.constraintOf(this.checker.getReturnTypeOfSignature(s));
      return result.isTypeParameter() || this.primitiveType(result);
    });
  }

  /** Calls handing a function a possible getter of query data, with the body it may read the data in. */
  readonly getterReaders: GetterReader[] = [];

  /** A callback can return data to the callee without taking any data itself.
   * There is then no parameter fragment to link the caller to a failed read. */
  protected noteGetterReader(node: CallLike, fn: FnNode, declared: Sync.Type, input?: GetterReader['inputs'][number]): void {
    if (!fn.body) return;
    const file = fn.getSourceFile().fileName;
    const last = this.getterReaders.at(-1);
    if (last && last.site === node.pos && last.start === fn.body.pos && last.file === file) {
      if (input) last.inputs.push(input);
      return;
    }
    const type = this.withoutNullish(this.constraintOf(declared));
    const { TypeFlags } = this.host.backend.sync;
    if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union))) return;
    // The body already checks the actual reads. A non-scalar result is enough
    // to visit it, without expanding the result types of every client method.
    if (!this.facts.callSignaturesOf(type).some((s) => !this.primitiveType(this.checker.getReturnTypeOfSignature(s)))) return;
    this.getterReaders.push({ file, site: node.pos, start: fn.body.pos, end: fn.body.end, inputs: input ? [input] : [] });
  }

  /** A direct schema argument is handled by its fragment. A scalar has no fields to lose. */
  protected mayEraseInput(parameter: Ast.ParameterDeclaration, expression: Ast.Node): boolean {
    return this.isFunctionLiteral(expression) ||
      (!!parameter.dotDotDotToken || !this.carriedAt(expression).length) && !this.primitiveType(this.typeAt(expression));
  }

  /**
   * A callback's result or a member of an object can carry query data even
   * when the input itself has no fragment slot. Check it against the type
   * the function's body sees, also for an indirect call or an element.
   */
  protected checkErasedArgument(node: CallLike, fn: FnNode, expression: Ast.Node, index: number, prop?: string, item?: Sync.Type): void {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    const last = fn.parameters.length - 1;
    const parameter = fn.parameters[Math.min(index, last)];
    if (!parameter || index > last && !parameter.dotDotDotToken) return;
    if (!item && !this.mayEraseInput(parameter, expression)) return;
    let own = this.withoutNullish(this.constraintOf(this.typeAt(parameter)));
    if (parameter.dotDotDotToken) {
      // The first slots of a rest tuple can have different types. Looking at
      // their union would also put the typed arguments into an untyped slot.
      const slot = this.checker.isTupleType(own) ? this.facts.propertyType(own, String(index - last)) : undefined;
      own = slot ?? this.checker.getIndexTypeOfType(own, IndexKind.Number) ?? own;
    }
    const target = prop === undefined || own.flags & TypeFlags.Any ? own : this.facts.propertyType(own, prop);
    if (target && target.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive)) this.noteGetterReader(node, fn, item ?? this.typeAt(expression), { expression, index, name: prop });
    if (!target || !(target.flags & (TypeFlags.Any | TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection))) return;
    // Many callbacks return a scalar or the parameter's own T. Rule those out
    // once at the parameter before asking for the type of each arrow.
    if (this.isFunctionLiteral(expression) && target.flags & TypeFlags.Object && this.scalarResults(target)) return;
    const given = item ?? this.typeAt(expression);
    if (!(given.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union | TypeFlags.Unknown | TypeFlags.NonPrimitive))) return;
    this.noteGetterReader(node, fn, target, { expression, index, name: prop });
    // A spread in JSX, createElement, .call or .apply can pass an entire
    // props object here instead of one input per property.
    if (prop === undefined && (!this.isCallLike(node) || node.arguments?.[index] !== expression) &&
        target.flags & TypeFlags.Object && !this.facts.callSignaturesOf(target).length && !this.facts.isList(target)) {
      const members = this.checker.getPropertiesOfType(target);
      this.facts.prefetchCallbacks(target, members);
      for (const member of members) {
        const type = this.facts.propertyType(target, member.name);
        if (type) this.noteGetterReader(node, fn, type, { expression, index, name: prop });
      }
    }
    const lost = this.erasedDataPath(given, target, () => [expression], this.overwrittenKeys(expression));
    if (lost === undefined) return;
    if (this.diagnostics.some((d) => d.severity === 'error' && (
      d.start >= expression.pos && d.end <= expression.end ||
      parameter.getSourceFile().fileName === this.file && d.start >= parameter.pos && d.end <= parameter.end
    ))) return;
    const callee = this.isCallLike(node) ? this.functionName(fn) ?? this.shortText(node.expression) : '<' + this.shortText(node.tagName) + '>';
    const where = prop ?? (parameter.name.kind === this.kind.Identifier ? this.foreignText(parameter.name) : 'props');
    const returned = lost.includes('()');
    let action = returned ? 'Read the needed fields in the callback and return those, or pass the data as a typed prop.' :
      'Use the generated type for the data, or pass only the fields needed.';
    // A rest parameter's items typed with the generated type are not followed either (TACTIQL1001): the list as one parameter is.
    const call = this.isCallLike(node) && node.kind === this.kind.CallExpression ? node as Ast.CallExpression : undefined;
    if (!returned && prop === undefined && parameter.dotDotDotToken && parameter.name.kind === this.kind.Identifier && call && fn.getSourceFile() === this.sourceFile) {
      const items = call.arguments.slice(last);
      if (items.length && !items.some((item) => item.kind === this.kind.SpreadElement)) {
        const types = [...new Set(items.map((item) => this.checker.typeToString(this.typeAt(item))))];
        const list = `readonly ${types.length > 1 ? `(${types.join(' | ')})` : types[0]}[]`;
        const name = this.text(parameter.name);
        const head = call.arguments.slice(0, last).map((argument) => this.text(argument));
        action = `Take the list as one parameter typed with the generated type, (${name}: ${list}) in place of (${this.text(parameter)}), and pass a list where ` +
          `it is called: ${this.text(call.expression)}(${[...head, `[${items.map((item) => this.text(item)).join(', ')}]`].join(', ')}) in place of ${this.text(call)}` +
          `${this.importNote(types.join(' | '), this.file)}.`;
      }
    }
    this.report('error', codes.typedAny, expression,
      `"${callee}" receives query data at "${where}${lost}" typed any. Reads there cannot be followed back to the query. ${action}`,
      { recipe: returned ? 'return-read-fields' : 'type-parameter' });
  }

  /**
   * Schema data handed to a function or component of the project, with a body, at a place the checker types any
   * (TACTIQL1160): a parameter written `any`, one with no type (implicit any), one whose type does not resolve (the error
   * type), or the member of its type a prop or property lands in (`props: { todo: any }`). A JSX element is a call of
   * its component: an attribute, a child or a property of a spread lands in its props (`prop`). Reported at the annotation
   * in this module (the parameter's name where it has none), else at what is passed with the annotation as related.
   * `carried`: the caller knows the expression holds schema data (a property of a spread, whose object is handed).
   */
  protected anyParameter(context: SinkContext, index: number, expression: Ast.Node, options: { prop?: string; carried?: boolean } = {}): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const tagged = (context.node as Ast.Node).kind === k.TaggedTemplateExpression ? context.node as unknown as Ast.TaggedTemplateExpression : undefined;
    if (tagged && !context.fn) return false;
    let declaration = context.fn;
    if (!declaration) {
      const signature = this.signatureOf(context.node);
      if (this.checker.isUnknownSignature(signature) || !signature.declaration || isExternalPath(signature.declaration.path)) return false;
      if (signature.declaration.path === this.host.generatedPath) return false;
      declaration = signature.declaration.resolve() as FnNode | undefined;
    }
    if (!declaration || !declaration.body || !declaration.parameters) return false;
    const parameter = declaration.parameters[index];
    if (!parameter || parameter.dotDotDotToken) return false;
    const { prop } = options;
    const own = this.typeAt(parameter);
    const whole = !!(own.flags & TypeFlags.Any);
    // (The member of the parameter's type a prop lands in: `todo` of `props: { todo: any }`.)
    const memberType = !whole && prop !== undefined ? this.facts.propertyType(this.withoutNullish(own), prop) : undefined;
    const member = !!memberType && !!(memberType.flags & TypeFlags.Any);
    // (Or any below where an object or tuple handed holds the data: `pair: readonly [any, number]` given `[todo, at]`.)
    const held = this.withoutNullish(this.typeAt(expression));
    const below = !whole && !member && prop === undefined && !!parameter.type && this.holdsInMembers(held) && this.anyStands(own, held);
    if (!whole && !member && !below) return false;
    if (!below && !options.carried && !this.carriedAt(expression).length) return false;
    const type = this.checker.typeToString(this.typeAt(expression));
    const callee = tagged ? this.shortText(tagged.tag) : this.isCallLike(context.node) ? this.shortText(context.node.expression)
      : `<${this.shortText(context.node.tagName)}>`;
    // The parameter may be another module's: its own text.
    const name = this.foreignText(parameter.name);
    const note = this.importNote(type, parameter.getSourceFile().fileName);
    const written = parameter.type;
    const among = prop === undefined ? `as ${type}${note}` : `with "${prop}: ${type}" among its properties${note}`;
    let annotation: Ast.Node = written ?? parameter.name;
    let typed = 'which is typed any';
    let fix = `Type "${name}" ${among}.`;
    let recipe: 'type-parameter' | 'annotate-parameter' | 'fix-type' = 'type-parameter';
    // The related location's label, when the annotation is in another module: what it is, then what to type it as.
    let label = `"${name}" typed any`;
    if (below) {
      this.anyHandedAt.add(keyOf(expression));
      typed = `which is typed ${this.checker.typeToString(own)}, where any stands for it or for data inside it`;
      label = `"${name}" typed ${this.foreignText(written!)}`;
    } else if (member) {
      // Where the member is declared with its type (`todo: any` of a type literal or an interface), else the parameter's.
      const declared = this.checker.getPropertyOfType(this.withoutNullish(own), prop!)?.declarations[0]?.resolve();
      if (declared?.kind === k.PropertySignature && (declared as Ast.PropertySignatureDeclaration).type) annotation = (declared as Ast.PropertySignatureDeclaration).type!;
      typed = `whose "${prop}" is typed any`;
      fix = `Type "${prop}" there as ${type}${note}.`;
      label = `"${prop}" typed any`;
    } else if (!written) {
      typed = 'which has no type (implicit any)';
      fix = `Give "${name}" the type of what it is handed: ${prop === undefined ? `${type}${note}` : `a type with "${prop}: ${type}" among its properties${note}`}.`;
      recipe = 'annotate-parameter';
      label = `"${name}" with no type`;
    } else if (written.kind !== k.AnyKeyword) {
      // A type that does not resolve: an import its module does not export, a name declared nowhere.
      const text = this.foreignText(written);
      typed = `which the checker types any (${text}: ${this.whyAnyType(written)})`;
      fix = `Fix "${text}" (the import or the name), or type "${name}" ${among}.`;
      recipe = 'fix-type';
      label = `"${name}" typed ${text}, which the checker types any`;
    }
    const message = `"${this.shortText(expression)}" is ${below ? 'or holds ' : ''}schema data (${type}) passed ${prop === undefined ? '' : `as "${prop}" `}to "${name}" of ${callee}, ` +
      `${typed}, so the fields ${callee} reads from it cannot be followed back to the query and are not fetched. ${fix}`;
    const source = annotation.getSourceFile();
    if (source.fileName === this.file) {
      this.report('error', codes.typedAny, annotation, message, { recipe });
    } else {
      // Reported where the data is passed, with the annotation to change as the related location.
      this.report('error', codes.typedAny, expression, message, {
        recipe,
        related: [this.host.locate(source.fileName, annotation.getStart(source), annotation.end, `${label}, which to type ${member || prop === undefined ? `as ${type}` : `with "${prop}: ${type}" among its properties`}`)],
      });
    }
    return true;
  }

  /** For `anyParameter`: why the checker types an annotation that is not `any` itself any (a message only). */
  private whyAnyType(node: Ast.Node): string {
    const k = this.kind;
    if (node.kind !== k.TypeReference) return `"${this.foreignText(node)}" is any`;
    let root = (node as Ast.TypeReferenceNode).typeName as Ast.Node;
    while (root.kind === k.QualifiedName) root = (root as Ast.QualifiedName).left;
    const text = this.foreignText((node as Ast.TypeReferenceNode).typeName);
    const declaration = this.symbolAt(root)?.declarations[0]?.resolve();
    if (!declaration) return `"${text}" names no type`;
    if (declaration.kind === k.ImportSpecifier || declaration.kind === k.ImportClause || declaration.kind === k.NamespaceImport) return this.whyAny(root);
    if (declaration.kind === k.TypeAliasDeclaration) return `"${text}" is declared as ${this.foreignText((declaration as Ast.TypeAliasDeclaration).type)}`;
    return `"${text}" is typed any`;
  }

  /** Casts that hide an object from a later read, even when it passes through an alias first. */
  protected checkErasures(casts: readonly Ast.Node[]): void {
    const { TypeFlags } = this.host.backend.sync;
    for (const cast of casts) {
      const target = this.typeAt(cast);
      const operand = (cast as Ast.AsExpression).expression;
      // Reading a stored unknown as any hides the field even when we can trace
      // the value back to a query. Calls are followed at their result in ensureConsumers.
      const erased = (target.flags & TypeFlags.Any) && this.looselyTyped(this.typeAt(operand)) &&
        this.skipOuter(operand).kind !== this.kind.CallExpression;
      if ((erased || this.primitiveType(target)) && !this.primitiveType(this.typeAt(operand)) && this.resolve(operand).targets.length) {
        this.report('error', codes.untraceable, cast,
          `A cast hides schema data in "${this.shortText(operand)}" by typing it as ${this.checker.typeToString(target)}. ` +
          'The value is still an object, so reads of its fields cannot be followed. Pass it with its generated type or read the field you need first.',
          { recipe: 'drop-the-cast' });
        continue;
      }
      const why = this.erasure(cast);
      if (why && !this.carriedAt(cast).length) this.untraceable(cast, why);
    }
  }
}
