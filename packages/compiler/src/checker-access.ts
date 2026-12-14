/**
 * The second layer of a module's analysis: what it asks the type checker (types, signatures,
 * symbols, references, a callee's declaration), fetched in batches and kept, and the reads
 * that only need those answers (declared members and calls, how far a use narrows a type).
 * Layer 2 of the chain listed at the top of analyze.ts; nothing here calls up into it.
 */
import type { Ast, Sync } from './backend.ts';
import type { AnalysisHost, CallLike, Narrowing } from './analyze.ts';
import type { TypeFacts } from './facts.ts';
import { keyOf } from './node-keys.ts';
import type { SchemaModel } from './schema.ts';
import { SyntaxHelpers } from './syntax-helpers.ts';

export class CheckerAccess extends SyntaxHelpers {
  protected readonly host: AnalysisHost;
  protected readonly checker: Sync.Checker;
  protected readonly schema: SchemaModel;
  protected readonly facts: TypeFacts;
  /** The node the analysis last asked the checker about, or found its answer for: where a failure of the checker is said (see `checker-failure.ts`). */
  protected lastAsked: Ast.Node | undefined;
  private types = new Map<string, Sync.Type>();
  private signatures = new Map<string, Sync.Signature>();
  private symbols = new Map<string, Sync.Symbol | null>();
  private referencesBySymbol = new WeakMap<Sync.Symbol, readonly Sync.NodeHandle[]>();
  /** How far uses of each name or property path (`q.viewer`) may narrow it, by path: see `narrowingOf`. */
  private narrowings: Map<string, Narrowing> | undefined;
  /** Return types of schema methods, list types and non-nullable types, by type id. */
  private receiverTypes = new Map<string, Sync.Type | null>();

  constructor(host: AnalysisHost, sourceFile: Ast.SourceFile) {
    super(host, sourceFile);
    this.host = host;
    this.checker = host.checker;
    this.schema = host.schema;
    this.facts = host.facts;
  }

  // ---------------------------------------------------------------------------
  // Checker access
  // ---------------------------------------------------------------------------

  protected typeAt(node: Ast.Node): Sync.Type {
    this.lastAsked = node;
    const key = keyOf(node);
    let type = this.types.get(key);
    if (!type) {
      type = this.checker.getTypeAtLocation(node);
      this.types.set(key, type);
    }
    return type;
  }

  protected prefetchTypes(nodes: readonly Ast.Node[]): void {
    const missing = nodes.filter((node) => !this.types.has(keyOf(node)));
    if (!missing.length) return;
    const types = this.checker.getTypeAtLocation(missing);
    missing.forEach((node, index) => this.types.set(keyOf(node), types[index]!));
  }

  /** The signature a call or JSX element resolves to. */
  protected signatureOf(node: CallLike): Sync.Signature {
    this.lastAsked = node;
    const key = keyOf(node);
    let signature = this.signatures.get(key);
    if (!signature) {
      signature = this.checker.getResolvedSignature(node);
      this.signatures.set(key, signature);
    }
    return signature;
  }

  /** Resolves the signatures of many calls in one round trip to the checker. */
  protected prefetchSignatures(nodes: readonly CallLike[]): void {
    const missing = nodes.filter((node) => !this.signatures.has(keyOf(node)));
    if (!missing.length) return;
    let signatures: Sync.Signature[];
    try {
      signatures = this.host.batch(missing.map((node) => this.checker.getResolvedSignature.gen(node)));
    } catch {
      // A prefetch only saves round trips: calls are asked one by one when needed.
      return;
    }
    missing.forEach((node, index) => this.signatures.set(keyOf(node), signatures[index]!));
  }

  /**
   * Prefetches the types of the receivers of property reads. Asking the checker for the
   * type of a reference makes it walk the control flow back from there, through every
   * condition and `?.` before it in the function, so on long expressions
   * (`[q.viewer?.name, q.viewer?.name, ...]`) the requests take time quadratic in their
   * number. Smaller batches do not help: the walk is per reference.
   *
   * Narrowing that can make a reference anything but part of its declared type takes a
   * type predicate, an assertion, `instanceof`, `in` or `typeof`, and each needs the
   * reference as an operand or argument somewhere; truthiness, equality and
   * discriminants only drop members of a union, and of a single object type leave it
   * as it is or make it `never` (where a read selects more than needed, never less).
   * So when no use of a name anywhere in the module could do more, every reference to
   * a variable or parameter whose declared type is one object type gets that type. On
   * a schema object, `a.b` gets the declared type of field `b` when that is one object
   * type or list, possibly null, and `a.b(args)` the return type of the generated
   * method (a call is not a reference: nothing narrows it, or reads off it). Everything
   * else is asked for as before.
   */
  protected prefetchReceivers(nodes: readonly Ast.Node[], otherNames: readonly Ast.Node[]): void {
    const k = this.kind;
    const pending = nodes.filter((node) => !this.types.has(keyOf(node)));

    const names = pending.filter((node) => node.kind === k.Identifier && this.narrowingOf((node as Ast.Identifier).text) !== 'any');
    this.prefetchSymbols([...names, ...otherNames], true);
    const bySymbol = new Map<Sync.Symbol, Ast.Identifier[]>();
    names.forEach((node) => {
      const symbol = this.symbolAt(node);
      if (!symbol) return;
      const references = bySymbol.get(symbol);
      if (references) references.push(node as Ast.Identifier);
      else bySymbol.set(symbol, [node as Ast.Identifier]);
    });
    const variables = [...bySymbol.keys()].filter((symbol) => this.isLocalBinding(symbol, bySymbol.get(symbol)![0]!.text));
    const declared = variables.length ? this.facts.typesOfSymbols(variables) : [];
    variables.forEach((symbol, index) => {
      const references = bySymbol.get(symbol)!;
      const type = declared[index]!;
      const { TypeFlags } = this.host.backend.sync;
      if (!(type.flags & TypeFlags.Object)) return;
      // Calling a method on it could narrow it through `this is ...`; generated methods do not.
      if (this.narrowingOf(references[0]!.text) === 'calls' && !this.facts.objectName(type)) return;
      for (const reference of references) this.types.set(keyOf(reference), type);
    });

    // Inner receivers first: each is part of the text of the ones around it.
    const members = pending
      .filter((node) => node.kind === k.PropertyAccessExpression || node.kind === k.CallExpression)
      .sort((a, b) => a.end - a.pos - (b.end - b.pos));
    for (const node of members) {
      const type = node.kind === k.CallExpression ? this.declaredCall(node as Ast.CallExpression) : this.declaredMember(node as Ast.PropertyAccessExpression);
      if (type) this.types.set(keyOf(node), type);
    }

    this.prefetchTypes(pending);
  }

  /** `a.b` on a schema object, when nothing narrows it: see `prefetchReceivers`. */
  private declaredMember(access: Ast.PropertyAccessExpression): Sync.Type | undefined {
    const k = this.kind;
    if (access.name.kind !== k.Identifier) return undefined;
    const receiver = this.types.get(keyOf(access.expression));
    if (!receiver) return undefined;
    let root: Ast.Node = access;
    while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression || this.isWrapper(root)) {
      root = (root as Ast.PropertyAccessExpression).expression;
    }
    // Off a call nothing is a reference; otherwise every use of the path counts.
    const path = root.kind === k.CallExpression ? undefined : this.pathOf(access);
    const narrowing = root.kind === k.CallExpression ? 'none' : path === undefined ? 'any' : this.narrowingOf(path);
    if (narrowing === 'any') return undefined;
    const type = this.declaredProperty(receiver, (access.name as Ast.Identifier).text);
    const value = type && this.withoutNullishType(type);
    if (!value || !(value.flags & this.host.backend.sync.TypeFlags.Object)) return undefined;
    // An array's `every` narrows it through `this is S[]`; generated methods narrow nothing.
    return narrowing === 'calls' && !this.facts.objectName(value) ? undefined : type;
  }

  /** `a.b(args)`, a field with arguments on a schema object: the generated method's return type. */
  private declaredCall(call: Ast.CallExpression): Sync.Type | undefined {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.PropertyAccessExpression || (callee as Ast.PropertyAccessExpression).name.kind !== k.Identifier) return undefined;
    const receiver = this.types.get(keyOf((callee as Ast.PropertyAccessExpression).expression));
    if (!receiver) return undefined;
    const method = this.declaredProperty(receiver, ((callee as Ast.PropertyAccessExpression).name as Ast.Identifier).text);
    if (!method) return undefined;
    const key = `call:${method.id}`;
    let type = this.receiverTypes.get(key);
    if (type === undefined) {
      const signatures = this.checker.getSignaturesOfType(method, this.host.backend.sync.SignatureKind.Call);
      const [only] = signatures;
      type = signatures.length === 1 && !only!.typeParameters?.length ? this.checker.getReturnTypeOfSignature(only!) : null;
      this.receiverTypes.set(key, type);
    }
    return type ?? undefined;
  }

  /** Whether a type is an array or a tuple, possibly null: its `length` is a number. Memoized. */
  protected isListType(type: Sync.Type): boolean {
    const key = `list:${type.id}`;
    let list = this.receiverTypes.get(key);
    if (list === undefined) {
      const value = this.withoutNullishType(type);
      list = this.facts.isList(value) ? value : null;
      this.receiverTypes.set(key, list);
    }
    return list !== null;
  }

  /** A type without `null` and `undefined`, memoized. */
  protected withoutNullishType(type: Sync.Type): Sync.Type {
    const key = `nonnull:${type.id}`;
    let found = this.receiverTypes.get(key);
    if (!found) {
      found = this.checker.getNonNullableType(type);
      this.receiverTypes.set(key, found);
    }
    return found;
  }

  /** A variable or parameter declared once, in this module, under `name`. */
  private isLocalBinding(symbol: Sync.Symbol, name: string): boolean {
    const k = this.kind;
    if (symbol.declarations.length !== 1) return false;
    const declaration = symbol.declarations[0]!.resolve();
    if (!declaration || declaration.getSourceFile().fileName !== this.file) return false;
    if (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.Parameter && declaration.kind !== k.BindingElement) return false;
    const declared = (declaration as Ast.VariableDeclaration).name;
    return declared.kind === k.Identifier && (declared as Ast.Identifier).text === name;
  }

  /** The declared type of a property of a schema object type (or of one that may be null). */
  private declaredProperty(receiver: Sync.Type, name: string): Sync.Type | undefined {
    if (!this.facts.onlyObjects(receiver) || this.facts.direct(receiver).length !== 1) return undefined;
    return this.facts.propertyType(this.withoutNullishType(receiver), name);
  }

  /** `q`, `q.viewer`, `q['viewer']`: the reference an expression is, as the checker matches them. */
  private pathOf(node: Ast.Node): string | undefined {
    const k = this.kind;
    switch (node.kind) {
      case k.Identifier:
        return (node as Ast.Identifier).text;
      case k.ParenthesizedExpression:
      case k.NonNullExpression:
        return this.pathOf((node as Ast.ParenthesizedExpression).expression);
      case k.PropertyAccessExpression: {
        const access = node as Ast.PropertyAccessExpression;
        const base = access.name.kind === k.Identifier ? this.pathOf(access.expression) : undefined;
        return base === undefined ? undefined : `${base}.${(access.name as Ast.Identifier).text}`;
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        const key = this.literalKey(access.argumentExpression);
        const base = key === undefined ? undefined : this.pathOf(access.expression);
        return base === undefined ? undefined : `${base}.${key}`;
      }
    }
    return undefined;
  }

  /**
   * How far the uses of a name or path anywhere in this module may narrow it: `none`
   * (only by dropping members of a union), `calls` (a method is called on it, which
   * may narrow it through `this is ...`), or `any`. Uses with the same text in
   * different scopes count together, which only errs towards `any`.
   */
  private narrowingOf(path: string): Narrowing {
    if (!this.narrowings) {
      const narrowings = new Map<string, Narrowing>();
      const order: Narrowing[] = ['none', 'calls', 'any'];
      const visit = (node: Ast.Node) => {
        const k = this.kind;
        if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
          const path = this.pathOf(node);
          const use = path === undefined ? undefined : this.useOf(node);
          if (path !== undefined && use) {
            const known = narrowings.get(path) ?? 'none';
            narrowings.set(path, order.indexOf(use) > order.indexOf(known) ? use : known);
          }
        }
        node.forEachChild(visit);
      };
      this.sourceFile.forEachChild(visit);
      this.narrowings = narrowings;
    }
    return this.narrowings.get(path) ?? 'none';
  }

  /** How one use of a reference may narrow it; `undefined` where it is not a reference (`x.name`'s `name`). */
  private useOf(node: Ast.Node): Narrowing | undefined {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return 'any';
    if (node.kind === k.Identifier) {
      // Names of members, properties, props, labels and types are not references.
      const named = [
        k.PropertyAccessExpression, k.PropertyAssignment, k.PropertySignature, k.PropertyDeclaration, k.MethodDeclaration,
        k.MethodSignature, k.GetAccessor, k.SetAccessor, k.EnumMember, k.JsxAttribute, k.FunctionDeclaration,
        k.FunctionExpression, k.ClassDeclaration, k.ClassExpression, k.InterfaceDeclaration, k.TypeAliasDeclaration, k.TypeParameter,
      ];
      if (named.includes(parent.kind) && (parent as Ast.PropertyAssignment).name === node) return undefined;
      if (parent.kind === k.BindingElement && (parent as Ast.BindingElement).propertyName === node) return undefined;
      const outside = [
        k.TypeReference, k.TypeQuery, k.QualifiedName, k.ExpressionWithTypeArguments, k.LabeledStatement, k.BreakStatement,
        k.ContinueStatement, k.ImportSpecifier, k.ExportSpecifier, k.ImportClause, k.NamespaceImport, k.ImportEqualsDeclaration,
      ];
      if (outside.includes(parent.kind)) return undefined;
    }
    let outer = node;
    while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
    const at = outer.parent!;
    const is = (child: Ast.Node | undefined) => child === outer;
    switch (at.kind) {
      case k.PropertyAccessExpression:
      case k.ElementAccessExpression: {
        if (!is((at as Ast.PropertyAccessExpression).expression)) return 'any';
        let call = at;
        while (call.parent && this.isWrapper(call.parent)) call = call.parent;
        const callee = call.parent && (call.parent.kind === k.CallExpression || call.parent.kind === k.TaggedTemplateExpression) &&
          (call.parent as Ast.CallExpression).expression === call;
        return callee ? 'calls' : 'none';
      }
      case k.CallExpression:
        // Calling a reference does not narrow it; passing it may.
        return is((at as Ast.CallExpression).expression) ? 'none' : 'any';
      case k.VariableDeclaration:
      case k.Parameter:
      case k.BindingElement:
        return is((at as Ast.VariableDeclaration).name) || (at.kind === k.VariableDeclaration && is((at as Ast.VariableDeclaration).initializer)) ? 'none' : 'any';
      case k.IfStatement:
      case k.WhileStatement:
      case k.DoStatement:
        return is((at as Ast.IfStatement).expression) ? 'none' : 'any';
      case k.PrefixUnaryExpression:
        return (at as Ast.PrefixUnaryExpression).operator === k.ExclamationToken ? 'none' : 'any';
      case k.BinaryExpression: {
        const operator = (at as Ast.BinaryExpression).operatorToken.kind;
        const filtering = [
          k.AmpersandAmpersandToken, k.BarBarToken, k.QuestionQuestionToken,
          k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken,
        ];
        return filtering.includes(operator) ? 'none' : 'any';
      }
      case k.PropertyAssignment:
        return is((at as Ast.PropertyAssignment).initializer) ? 'none' : 'any';
      case k.ArrowFunction:
        return is((at as Ast.ArrowFunction).body) ? 'none' : 'any';
      case k.ConditionalExpression:
      case k.JsxExpression:
      case k.ShorthandPropertyAssignment:
      case k.ArrayLiteralExpression:
      case k.SpreadElement:
      case k.SpreadAssignment:
      case k.ReturnStatement:
      case k.TemplateSpan:
      case k.AsExpression:
      case k.SatisfiesExpression:
      case k.ExpressionStatement:
        return 'none';
    }
    return 'any';
  }

  /**
   * Whether a value can only be a primitive, as far as its syntax and the receiver types
   * already fetched tell: literals, built-in scalar and enum fields read off schema
   * objects (`todo.text`, `user.avatar({ size: 24 })`), and arrays, conditionals and
   * operators over them. Such a value holds no schema data, so the checker is not asked
   * for its type: a request re-checks the whole expression, control flow included, and
   * on long expressions (`[q.viewer?.name, q.viewer?.name, ...]`) that is where most of
   * the time goes.
   */
  protected primitiveOnly(expression: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    if (depth > 32) return false;
    const node = expression;
    switch (node.kind) {
      case k.ParenthesizedExpression:
      case k.NonNullExpression:
        return this.primitiveOnly((node as Ast.ParenthesizedExpression).expression, depth + 1);
      case k.StringLiteral:
      case k.NumericLiteral:
      case k.BigIntLiteral:
      case k.NoSubstitutionTemplateLiteral:
      case k.TemplateExpression:
      case k.TrueKeyword:
      case k.FalseKeyword:
      case k.NullKeyword:
      case k.PrefixUnaryExpression:
      case k.PostfixUnaryExpression:
      case k.TypeOfExpression:
      case k.VoidExpression:
      case k.DeleteExpression:
        return true;
      case k.BinaryExpression: {
        const operator = (node as Ast.BinaryExpression).operatorToken.kind;
        // These give one of their operands back; every other operator makes a primitive.
        const passes = [
          k.AmpersandAmpersandToken, k.BarBarToken, k.QuestionQuestionToken, k.CommaToken, k.EqualsToken,
          k.AmpersandAmpersandEqualsToken, k.BarBarEqualsToken, k.QuestionQuestionEqualsToken,
        ];
        return !passes.includes(operator);
      }
      case k.ConditionalExpression: {
        const conditional = node as Ast.ConditionalExpression;
        return this.primitiveOnly(conditional.whenTrue, depth + 1) && this.primitiveOnly(conditional.whenFalse, depth + 1);
      }
      case k.ArrayLiteralExpression:
        return (node as Ast.ArrayLiteralExpression).elements.every(
          (element) => element.kind === k.OmittedExpression || (element.kind !== k.SpreadElement && this.primitiveOnly(element, depth + 1)),
        );
      case k.CallExpression: {
        // A field with arguments, called: `user.avatar({ size: 24 })`.
        let callee = (node as Ast.CallExpression).expression;
        while (this.isWrapper(callee)) callee = (callee as Ast.ParenthesizedExpression).expression;
        return this.primitiveField(callee, true);
      }
      case k.PropertyAccessExpression:
      case k.ElementAccessExpression:
        return this.primitiveField(node, false);
    }
    return false;
  }

  /** A built-in scalar or enum field read off values that are all schema objects. */
  private primitiveField(access: Ast.Node, called: boolean): boolean {
    const k = this.kind;
    if (access.kind !== k.PropertyAccessExpression && access.kind !== k.ElementAccessExpression) return false;
    const name = access.kind === k.PropertyAccessExpression
      ? (access as Ast.PropertyAccessExpression).name.text
      : this.literalKey((access as Ast.ElementAccessExpression).argumentExpression);
    // Only receiver types fetched already: asking for one is what this saves.
    const receiver = this.types.get(keyOf((access as Ast.PropertyAccessExpression).expression));
    if (name === 'length' && !called && receiver && this.isListType(receiver)) return true;
    if (name === undefined || !receiver || !this.facts.onlyObjects(receiver)) return false;
    return this.facts.direct(receiver).every((typename) => {
      const field = this.schema.field(typename, name);
      return !!field && !!field.args.length === called && this.schema.isPrimitiveField(field);
    });
  }

  protected carriedAt(node: Ast.Node): readonly string[] {
    return this.facts.carried(this.typeAt(node));
  }

  protected symbolAt(node: Ast.Node): Sync.Symbol | undefined {
    const key = keyOf(node);
    let symbol = this.symbols.get(key);
    if (symbol === undefined) {
      symbol =
        (node.parent && node.parent.kind === this.kind.ShorthandPropertyAssignment
          ? this.checker.getShorthandAssignmentValueSymbol(node.parent)
          : this.checker.getSymbolAtLocation(node)) ?? null;
      this.symbols.set(key, symbol);
    }
    return symbol ?? undefined;
  }

  protected referencesTo(symbol: Sync.Symbol): readonly Sync.NodeHandle[] {
    let uses = this.referencesBySymbol.get(symbol);
    if (!uses) {
      uses = this.checker.getReferencesToSymbolInFile(this.file, symbol);
      this.referencesBySymbol.set(symbol, uses);
    }
    return uses;
  }

  /** Looks up the symbols of many names in one round trip (see `symbolAt`). */
  protected prefetchSymbols(nodes: readonly Ast.Node[], resolveAliases = false): void {
    const k = this.kind;
    const missing = [...new Set(nodes)].filter((node) =>
      node.kind === k.Identifier && !(node.parent && node.parent.kind === k.ShorthandPropertyAssignment) && !this.symbols.has(keyOf(node)));
    if (!missing.length) return;
    let symbols: (Sync.Symbol | undefined)[];
    try {
      symbols = this.checker.getSymbolAtLocation(missing);
    } catch {
      return; // looked up one by one when needed
    }
    missing.forEach((node, index) => this.symbols.set(keyOf(node), symbols[index] ?? null));
    if (resolveAliases) this.facts.prefetchAliases(symbols);
  }

  /** The name a callee or a value passed by reference is looked up by: `f` in `f`, `g` in `a.g`. */
  protected nameNodeOf(expression: Ast.Node): Ast.Node | undefined {
    const node = this.skipOuter(expression);
    if (node.kind === this.kind.Identifier) return node;
    if (node.kind === this.kind.PropertyAccessExpression) return (node as Ast.PropertyAccessExpression).name;
    return undefined;
  }

  /** The variable a chain of member reads starts from: `todo` in `todo.author!.name`. */
  protected rootOf(expression: Ast.Node): Ast.Node {
    let node = this.skipOuter(expression);
    while (node.kind === this.kind.PropertyAccessExpression || node.kind === this.kind.ElementAccessExpression) {
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    return node;
  }

  protected declarationOf(node: Ast.Node): Ast.Node | undefined {
    let symbol = this.symbolAt(node);
    if (!symbol) return undefined;
    if (symbol.flags & this.host.backend.sync.SymbolFlags.Alias) {
      symbol = this.facts.aliased(symbol);
    }
    const handle = symbol.valueDeclaration ?? symbol.declarations[0];
    return handle?.resolve();
  }
}
