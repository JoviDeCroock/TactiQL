/**
 * Calls, tags and props where a type is missing or `any`, and annotated values.
 */
import type { CallLike, Input } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { same } from '../../shared/node-keys.ts';
import { FlowPositions } from './flow-positions.ts';

// A local value can be inspected at its expression. For an imported
// function we have the paths in its result that lead to query data.
export type Origin = Ast.Node | { readonly fromQuery: readonly string[] };

export type Origins = () => readonly Origin[];

export abstract class UntypedCalls extends FlowPositions {
  /** JSX tags given schema data whose component the compiler could not tell (TACTIQL1055), by start: said by TACTIQL1345 inside `<Later>`. */
  protected unknownTags = new Map<number, string>();
  /** What a call runs, as written: its callee, or a tagged template's tag (in `ReturnedValues`). */
  protected abstract calleeOf(call: Ast.CallExpression | Ast.TaggedTemplateExpression): Ast.Node;
  /** What a call hands over, by parameter: JSX attributes and children are properties of the props parameter, and object literal arguments are taken apart. The receiver is the object a method is called on (in `CallSpreads`). */
  protected abstract callInputs(node: CallLike): { inputs: Input[]; receiver: Ast.Node | undefined };
  /** An object of scalars that cannot hand out query data (in `CalledValues`). */
  protected abstract plainPropLiteral(expression: Ast.Node, depth?: number): boolean;
  /** Where the declared type of a context or parameter replaces query data with any (in `ErasedTypes`). */
  protected abstract erasedDataPath(provided: Sync.Type, declared: Sync.Type, values: Origins | undefined, overwritten?: ReadonlySet<string>, seen?: Set<string>, outer?: readonly number[], typeOnly?: boolean): string | undefined;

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
}
