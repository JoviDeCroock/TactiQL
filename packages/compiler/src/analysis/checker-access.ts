/**
 * What the analysis asks the type checker (types, signatures, symbols, references, a callee's
 * declaration), fetched in batches and kept, and the reads that only need those answers (declared
 * members and calls, how far a use narrows a type).
 */
import type { Ast, Sync } from '../checker/backend.ts';
import type { CallLike, Narrowing } from './analysis-types.ts';
import { keyOf } from '../shared/node-keys.ts';
import type { ModuleAnalysis } from './module/module-analysis.ts';
import { listItemTypes } from './packages/row-types.ts';
import { isWrapper, literalKey, skipOuter } from './syntax-helpers.ts';

// ---------------------------------------------------------------------------
// Checker access
// ---------------------------------------------------------------------------

/** An answer about a node: of another file's, the one kept for every module that asks (see `TypeFacts.typesElsewhere`). */
function shared<V extends object | null>(mod: ModuleAnalysis, known: Map<string, V>, node: Ast.Node, key: string, ask: () => V): V {
  if (node.getSourceFile() === mod.sourceFile) return ask();
  let answer = known.get(key);
  if (answer === undefined) known.set(key, (answer = ask()));
  return answer;
}

export function typeAt(mod: ModuleAnalysis, node: Ast.Node): Sync.Type {
  mod.lastAsked = node;
  const key = keyOf(node);
  let type = mod.types.get(key);
  if (!type) {
    type = shared(mod, mod.facts.typesElsewhere, node, key, () => mod.checker.getTypeAtLocation(node));
    mod.types.set(key, type);
  }
  return type;
}

export function prefetchTypes(mod: ModuleAnalysis, nodes: readonly Ast.Node[]): void {
  const missing = nodes.filter((node) => !mod.types.has(keyOf(node)));
  if (!missing.length) return;
  const types = mod.checker.getTypeAtLocation(missing);
  missing.forEach((node, index) => mod.types.set(keyOf(node), types[index]!));
}

/** The signature a call or JSX element resolves to. */
export function signatureOf(mod: ModuleAnalysis, node: CallLike): Sync.Signature {
  mod.lastAsked = node;
  const key = keyOf(node);
  let signature = mod.signatures.get(key);
  if (!signature) {
    signature = shared(mod, mod.facts.signaturesElsewhere, node, key, () => mod.checker.getResolvedSignature(node));
    mod.signatures.set(key, signature);
  }
  return signature;
}

/** Resolves the signatures of many calls in one round trip to the checker. */
export function prefetchSignatures(mod: ModuleAnalysis, nodes: readonly CallLike[]): void {
  const missing = nodes.filter((node) => !mod.signatures.has(keyOf(node)));
  if (!missing.length) return;
  let signatures: Sync.Signature[];
  try {
    signatures = mod.host.batch(missing.map((node) => mod.checker.getResolvedSignature.gen(node)));
  } catch {
    // A prefetch only saves round trips: calls are asked one by one when needed.
    return;
  }
  missing.forEach((node, index) => mod.signatures.set(keyOf(node), signatures[index]!));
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
export function prefetchReceivers(mod: ModuleAnalysis, nodes: readonly Ast.Node[], otherNames: readonly Ast.Node[]): void {
  const k = mod.kind;
  const pending = nodes.filter((node) => !mod.types.has(keyOf(node)));

  const names = pending.filter((node) => node.kind === k.Identifier && narrowingOf(mod, (node as Ast.Identifier).text) !== 'any');
  prefetchSymbols(mod, [...names, ...otherNames], true);
  const bySymbol = new Map<Sync.Symbol, Ast.Identifier[]>();
  names.forEach((node) => {
    const symbol = symbolAt(mod, node);
    if (!symbol) return;
    const references = bySymbol.get(symbol);
    if (references) references.push(node as Ast.Identifier);
    else bySymbol.set(symbol, [node as Ast.Identifier]);
  });
  const variables = [...bySymbol.keys()].filter((symbol) => isLocalBinding(mod, symbol, bySymbol.get(symbol)![0]!.text));
  const declared = variables.length ? mod.facts.typesOfSymbols(variables) : [];
  variables.forEach((symbol, index) => {
    const references = bySymbol.get(symbol)!;
    const type = declared[index]!;
    const { TypeFlags } = mod.host.backend.sync;
    if (!(type.flags & TypeFlags.Object)) return;
    // (`const rows = []` is declared any[], and has the type of what is put in it by where it is read.)
    if (mod.facts.isList(type) && listItemTypes(mod, type).some((item) => !!(item.flags & TypeFlags.Any))) return;
    // Calling a method on it could narrow it through `this is ...`; generated methods do not.
    if (narrowingOf(mod, references[0]!.text) === 'calls' && !mod.facts.objectName(type)) return;
    for (const reference of references) mod.types.set(keyOf(reference), type);
  });

  // Inner receivers first: each is part of the text of the ones around it.
  const members = pending
    .filter((node) => node.kind === k.PropertyAccessExpression || node.kind === k.CallExpression)
    .sort((a, b) => a.end - a.pos - (b.end - b.pos));
  for (const node of members) {
    const type = node.kind === k.CallExpression ? declaredCall(mod, node as Ast.CallExpression) : declaredMember(mod, node as Ast.PropertyAccessExpression);
    if (type) mod.types.set(keyOf(node), type);
  }

  prefetchTypes(mod, pending);
}

/** `a.b` on a schema object, when nothing narrows it: see `prefetchReceivers`. */
function declaredMember(mod: ModuleAnalysis, access: Ast.PropertyAccessExpression): Sync.Type | undefined {
  const k = mod.kind;
  if (access.name.kind !== k.Identifier) return undefined;
  const receiver = mod.types.get(keyOf(access.expression));
  if (!receiver) return undefined;
  let root: Ast.Node = access;
  while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression || isWrapper(mod, root)) {
    root = (root as Ast.PropertyAccessExpression).expression;
  }
  // Off a call nothing is a reference; otherwise every use of the path counts.
  const path = root.kind === k.CallExpression ? undefined : pathOf(mod, access);
  const narrowing = root.kind === k.CallExpression ? 'none' : path === undefined ? 'any' : narrowingOf(mod, path);
  if (narrowing === 'any') return undefined;
  const type = declaredProperty(mod, receiver, (access.name as Ast.Identifier).text);
  const value = type && withoutNullishType(mod, type);
  if (!value || !(value.flags & mod.host.backend.sync.TypeFlags.Object)) return undefined;
  // An array's `every` narrows it through `this is S[]`; generated methods narrow nothing.
  return narrowing === 'calls' && !mod.facts.objectName(value) ? undefined : type;
}

/** `a.b(args)`, a field with arguments on a schema object: the generated method's return type. */
function declaredCall(mod: ModuleAnalysis, call: Ast.CallExpression): Sync.Type | undefined {
  const k = mod.kind;
  const callee = skipOuter(mod, call.expression);
  if (callee.kind !== k.PropertyAccessExpression || (callee as Ast.PropertyAccessExpression).name.kind !== k.Identifier) return undefined;
  const receiver = mod.types.get(keyOf((callee as Ast.PropertyAccessExpression).expression));
  if (!receiver) return undefined;
  const method = declaredProperty(mod, receiver, ((callee as Ast.PropertyAccessExpression).name as Ast.Identifier).text);
  if (!method) return undefined;
  const key = `call:${method.id}`;
  let type = mod.receiverTypes.get(key);
  if (type === undefined) {
    const signatures = mod.checker.getSignaturesOfType(method, mod.host.backend.sync.SignatureKind.Call);
    const [only] = signatures;
    type = signatures.length === 1 && !only!.typeParameters?.length ? mod.checker.getReturnTypeOfSignature(only!) : null;
    mod.receiverTypes.set(key, type);
  }
  return type ?? undefined;
}

/** Whether a type is an array or a tuple, possibly null: its `length` is a number. Memoized. */
export function isListType(mod: ModuleAnalysis, type: Sync.Type): boolean {
  const key = `list:${type.id}`;
  let list = mod.receiverTypes.get(key);
  if (list === undefined) {
    const value = withoutNullishType(mod, type);
    list = mod.facts.isList(value) ? value : null;
    mod.receiverTypes.set(key, list);
  }
  return list !== null;
}

/** A type without `null` and `undefined`, memoized. */
export function withoutNullishType(mod: ModuleAnalysis, type: Sync.Type): Sync.Type {
  const key = `nonnull:${type.id}`;
  let found = mod.receiverTypes.get(key);
  if (!found) {
    found = mod.checker.getNonNullableType(type);
    mod.receiverTypes.set(key, found);
  }
  return found;
}

/** A variable or parameter declared once, in this module, under `name`. */
function isLocalBinding(mod: ModuleAnalysis, symbol: Sync.Symbol, name: string): boolean {
  const k = mod.kind;
  if (symbol.declarations.length !== 1) return false;
  const declaration = symbol.declarations[0]!.resolve();
  if (!declaration || declaration.getSourceFile().fileName !== mod.file) return false;
  if (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.Parameter && declaration.kind !== k.BindingElement) return false;
  const declared = (declaration as Ast.VariableDeclaration).name;
  return declared.kind === k.Identifier && (declared as Ast.Identifier).text === name;
}

/** The declared type of a property of a schema object type (or of one that may be null). */
function declaredProperty(mod: ModuleAnalysis, receiver: Sync.Type, name: string): Sync.Type | undefined {
  if (!mod.facts.onlyObjects(receiver) || mod.facts.direct(receiver).length !== 1) return undefined;
  return mod.facts.propertyType(withoutNullishType(mod, receiver), name);
}

/** `q`, `q.viewer`, `q['viewer']`: the reference an expression is, as the checker matches them. */
function pathOf(mod: ModuleAnalysis, node: Ast.Node): string | undefined {
  const k = mod.kind;
  switch (node.kind) {
    case k.Identifier:
      return (node as Ast.Identifier).text;
    case k.ParenthesizedExpression:
    case k.NonNullExpression:
      return pathOf(mod, (node as Ast.ParenthesizedExpression).expression);
    case k.PropertyAccessExpression: {
      const access = node as Ast.PropertyAccessExpression;
      const base = access.name.kind === k.Identifier ? pathOf(mod, access.expression) : undefined;
      return base === undefined ? undefined : `${base}.${(access.name as Ast.Identifier).text}`;
    }
    case k.ElementAccessExpression: {
      const access = node as Ast.ElementAccessExpression;
      const key = literalKey(mod, access.argumentExpression);
      const base = key === undefined ? undefined : pathOf(mod, access.expression);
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
function narrowingOf(mod: ModuleAnalysis, path: string): Narrowing {
  if (!mod.narrowings) {
    const narrowings = new Map<string, Narrowing>();
    const order: Narrowing[] = ['none', 'calls', 'any'];
    const visit = (node: Ast.Node) => {
      const k = mod.kind;
      if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
        const path = pathOf(mod, node);
        const use = path === undefined ? undefined : useOf(mod, node);
        if (path !== undefined && use) {
          const known = narrowings.get(path) ?? 'none';
          narrowings.set(path, order.indexOf(use) > order.indexOf(known) ? use : known);
        }
      }
      node.forEachChild(visit);
    };
    mod.sourceFile.forEachChild(visit);
    mod.narrowings = narrowings;
  }
  return mod.narrowings.get(path) ?? 'none';
}

/** How one use of a reference may narrow it; `undefined` where it is not a reference (`x.name`'s `name`). */
function useOf(mod: ModuleAnalysis, node: Ast.Node): Narrowing | undefined {
  const k = mod.kind;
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
  while (outer.parent && isWrapper(mod, outer.parent)) outer = outer.parent;
  const at = outer.parent!;
  const is = (child: Ast.Node | undefined) => child === outer;
  switch (at.kind) {
    case k.PropertyAccessExpression:
    case k.ElementAccessExpression: {
      if (!is((at as Ast.PropertyAccessExpression).expression)) return 'any';
      let call = at;
      while (call.parent && isWrapper(mod, call.parent)) call = call.parent;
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
export function primitiveOnly(mod: ModuleAnalysis, expression: Ast.Node, depth = 0): boolean {
  const k = mod.kind;
  if (depth > 32) return false;
  const node = expression;
  switch (node.kind) {
    case k.ParenthesizedExpression:
    case k.NonNullExpression:
      return primitiveOnly(mod, (node as Ast.ParenthesizedExpression).expression, depth + 1);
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
      return primitiveOnly(mod, conditional.whenTrue, depth + 1) && primitiveOnly(mod, conditional.whenFalse, depth + 1);
    }
    case k.ArrayLiteralExpression:
      return (node as Ast.ArrayLiteralExpression).elements.every(
        (element) => element.kind === k.OmittedExpression || (element.kind !== k.SpreadElement && primitiveOnly(mod, element, depth + 1)),
      );
    case k.CallExpression: {
      // A field with arguments, called: `user.avatar({ size: 24 })`.
      let callee = (node as Ast.CallExpression).expression;
      while (isWrapper(mod, callee)) callee = (callee as Ast.ParenthesizedExpression).expression;
      return primitiveField(mod, callee, true);
    }
    case k.PropertyAccessExpression:
    case k.ElementAccessExpression:
      return primitiveField(mod, node, false);
  }
  return false;
}

/** A built-in scalar or enum field read off values that are all schema objects. */
function primitiveField(mod: ModuleAnalysis, access: Ast.Node, called: boolean): boolean {
  const k = mod.kind;
  if (access.kind !== k.PropertyAccessExpression && access.kind !== k.ElementAccessExpression) return false;
  const name = access.kind === k.PropertyAccessExpression
    ? (access as Ast.PropertyAccessExpression).name.text
    : literalKey(mod, (access as Ast.ElementAccessExpression).argumentExpression);
  // Only receiver types fetched already: asking for one is what this saves.
  const receiver = mod.types.get(keyOf((access as Ast.PropertyAccessExpression).expression));
  if (name === 'length' && !called && receiver && isListType(mod, receiver)) return true;
  if (name === undefined || !receiver || !mod.facts.onlyObjects(receiver)) return false;
  return mod.facts.direct(receiver).every((typename) => {
    const field = mod.schema.field(typename, name);
    return !!field && !!field.args.length === called && mod.schema.isPrimitiveField(field);
  });
}

export function plainCarriedAt(mod: ModuleAnalysis, node: Ast.Node): readonly string[] {
  return mod.facts.carried(typeAt(mod, node));
}

export function symbolAt(mod: ModuleAnalysis, node: Ast.Node): Sync.Symbol | undefined {
  const key = keyOf(node);
  let symbol = mod.symbols.get(key);
  if (symbol === undefined) {
    symbol = shared(mod, mod.facts.symbolsElsewhere, node, key, () =>
      (node.parent && node.parent.kind === mod.kind.ShorthandPropertyAssignment
        ? mod.checker.getShorthandAssignmentValueSymbol(node.parent)
        : mod.checker.getSymbolAtLocation(node)) ?? null);
    mod.symbols.set(key, symbol);
  }
  return symbol ?? undefined;
}

/** The references to a symbol in this module, or in `file` (shared by every module of the snapshot: see `TypeFacts.referencesInFile`). */
export function symbolReferences(mod: ModuleAnalysis, symbol: Sync.Symbol, file = mod.file): readonly Sync.NodeHandle[] {
  return mod.facts.referencesInFile(file, symbol);
}

/** Looks up the symbols of many names in one round trip (see `symbolAt`). */
export function prefetchSymbols(mod: ModuleAnalysis, nodes: readonly Ast.Node[], resolveAliases = false): void {
  const k = mod.kind;
  const missing = [...new Set(nodes)].filter((node) =>
    node.kind === k.Identifier && !(node.parent && node.parent.kind === k.ShorthandPropertyAssignment) && !mod.symbols.has(keyOf(node)));
  if (!missing.length) return;
  let symbols: (Sync.Symbol | undefined)[];
  try {
    symbols = mod.checker.getSymbolAtLocation(missing);
  } catch {
    return; // looked up one by one when needed
  }
  missing.forEach((node, index) => mod.symbols.set(keyOf(node), symbols[index] ?? null));
  if (resolveAliases) mod.facts.prefetchAliases(symbols);
}

/** The name a callee or a value passed by reference is looked up by: `f` in `f`, `g` in `a.g`. */
export function nameNodeOf(mod: ModuleAnalysis, expression: Ast.Node): Ast.Node | undefined {
  const node = skipOuter(mod, expression);
  if (node.kind === mod.kind.Identifier) return node;
  if (node.kind === mod.kind.PropertyAccessExpression) return (node as Ast.PropertyAccessExpression).name;
  return undefined;
}

/** The variable a chain of member reads starts from: `todo` in `todo.author!.name`. */
export function rootOf(mod: ModuleAnalysis, expression: Ast.Node): Ast.Node {
  let node = skipOuter(mod, expression);
  while (node.kind === mod.kind.PropertyAccessExpression || node.kind === mod.kind.ElementAccessExpression) {
    node = skipOuter(mod, (node as Ast.PropertyAccessExpression).expression);
  }
  return node;
}

export function declarationOf(mod: ModuleAnalysis, node: Ast.Node): Ast.Node | undefined {
  let symbol = symbolAt(mod, node);
  if (!symbol) return undefined;
  if (symbol.flags & mod.host.backend.sync.SymbolFlags.Alias) {
    symbol = mod.facts.aliased(symbol);
  }
  const handle = symbol.valueDeclaration ?? symbol.declarations[0];
  return handle?.resolve();
}

