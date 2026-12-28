/**
 * Where a function that is called may have been put: followed back from the callee to what holds it, a table, a list, a Map, a
 * class or an object of the project, a context, a store, a hook, a prop. For a call by a type written apart from the function
 * (`this.listeners.forEach((listener) => listener(todo))`, `columns[0].cell({ row })`), where `functionsCalled` stops.
 *
 * One module answers for the code it has: what a value is made of (`originsOf`), what a declaration is made with
 * (`originsMade`), what is put in it where a reference names it (`originsGiven`), what a call passes for a parameter
 * (`originsPassed`): the last three by `originsAt`. The compiler goes from one to the next through the project (see `Compiler.functionsKept`).
 */
import type { CallLike, FnNode } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { isExternalPath } from '../builtins.ts';
import { isAssignment } from '../bindings/assignments.ts';
import { declarationOf, primitiveOnly, symbolAt, typeAt } from '../checker-access.ts';
import { same } from '../../shared/node-keys.ts';
import { nameOfProperty } from '../module-syntax.ts';
import { computedNames } from '../places/passed-arguments.ts';
import { isGlobalObject } from '../spreads/held-values.ts';
import { returnedExpressions } from '../spreads/returned-items.ts';
import { calleeMember, isCallLike, isFnNode, isFunctionLiteral, isWrapper, literalKey, makesElement, skipOuter } from '../syntax-helpers.ts';
import { valuesPut } from '../written-places.ts';
import { argumentsAt } from './bound-callbacks.ts';
import { withoutNullish } from './expected-types.ts';
import { mayHoldFunctions } from './functions-in-types.ts';
import { forcedNames, forcesKey, mayHoldKeys } from '../positions/key-types.ts';
import { functionsCalled } from './function-values.ts';

/** Something of the project that holds the function, and the members it is under there, outermost first (what a list or a Map holds has no name). */
export interface Holder {
  readonly declaration: Ast.Node;
  readonly path: readonly string[];
  /** What of it counts: all, what it is made with, what is put in it, what a function gives back (`result`: itself a function, nothing is put in it), what is passed where it is called. */
  readonly only?: 'made' | 'given' | 'returned' | 'result' | 'called' | undefined;
  /** Whether it may hold others too: what a function out of the project is given may be what it gives back. */
  readonly weak: boolean;
  /** Whether what is looked for is a key the code casts (`'imageUrl' as keyof Known`, see positions/cast-keys.ts), not a function. */
  readonly keys: boolean;
}

/** A function another one made: the value, and the members it is under there (`make(todo).get`). */
export interface Made {
  readonly value: Ast.Node;
  readonly path: readonly string[];
}

export interface Origins {
  readonly fns: readonly { readonly fn: FnNode; readonly weak: boolean }[];
  readonly holders: readonly Holder[];
  /** What another function made, which may be a function whose type there says that it returns schema data (`make(todo)`, `new Box(todo).get`). */
  readonly made: readonly Made[];
  /** Whether a key looked for is cast there. */
  readonly cast: boolean;
  /** The names such a cast is written of that its type does not have: `imageUrl` of `'imageUrl' as keyof Known`. */
  readonly names: readonly string[];
  /** Whether it may come from where the compiler does not look. */
  readonly open: boolean;
}

/** The methods that put what they are given in a list, Map or Set. */
const PUTS = new Set(['push', 'unshift', 'splice', 'fill', 'set', 'add']);
/** The methods of lists, Maps and Sets that run what they are given, and keep nothing. */
const RUNS = new Set(['map', 'forEach', 'filter', 'find', 'findIndex', 'findLast', 'some', 'every', 'reduce', 'reduceRight', 'sort', 'toSorted', 'flatMap', 'delete', 'has', 'includes', 'indexOf', 'get', 'then', 'catch', 'finally']);
const DEPTH = 24;

/** A path, a member further out: of one that goes round (`filter = { ...filter.values }`), each name once. */
const under = (name: string, path: readonly string[]): readonly string[] => (path.includes(name) ? path : [name, ...path].slice(0, 5));

class Walk {
  readonly fns: { fn: FnNode; weak: boolean }[] = [];
  readonly holders: Holder[] = [];
  readonly made: Made[] = [];
  open = false;
  cast = false;
  readonly names: string[] = [];

  private readonly mod: ModuleAnalysis;
  private readonly keys: boolean;

  constructor(mod: ModuleAnalysis, keys: boolean) {
    this.mod = mod;
    this.keys = keys;
  }

  hold(declaration: Ast.Node, path: readonly string[], weak: boolean, only?: Holder['only']): void {
    if (!isExternalPath(declaration.getSourceFile().fileName) && declaration.getSourceFile().fileName !== this.mod.host.generatedPath) this.holders.push({ declaration, path, weak, only, keys: this.keys });
  }

  /** What a value may be, or hold under `path`. */
  walkValue(value: Ast.Node, path: readonly string[], weak: boolean, depth = 0): void {
    const { mod } = this;
    const k = mod.kind;
    const node = skipOuter(mod, value);
    if (depth > DEPTH) {
      this.open = true;
      return;
    }
    if (this.keys) {
      if (!path.length && forcesKey(mod, value)) {
        this.cast = true;
        this.names.push(...forcedNames(mod, value));
        return;
      }
      if (depth && !mayHoldKeys(mod, typeAt(mod, node), path)) return;
    } else if (primitiveOnly(mod, node)) return;
    const next = (each: Ast.Node, at = path, less = weak) => this.walkValue(each, at, less, depth + 1);
    if (isFunctionLiteral(mod, node)) {
      if (!path.length && !this.keys) this.fns.push({ fn: node, weak });
      return;
    }
    const member = calleeMember(mod, node);
    // (The rows beside the columns, an id: nothing to follow.)
    if (!this.keys && depth && (member || node.kind === k.Identifier) && !mayHoldFunctions(mod, typeAt(mod, node))) return;
    if (member) {
      if (madeWith(mod, member.nameNode)) this.noteMade(node, path);
      return this.walkMember(member, path, weak, depth);
    }
    switch (node.kind) {
      case k.Identifier: {
        if (declaredOutside(mod, node)) return;
        const declaration = declarationOf(mod, node);
        if (!declaration) this.open = true;
        else if (isFnNode(mod, declaration)) this.foundFunction(declaration, path, weak);
        else if (declaration.kind !== k.ClassDeclaration) this.hold(declaration, path, weak);
        return;
      }
      case k.ConditionalExpression:
        next((node as Ast.ConditionalExpression).whenTrue);
        return next((node as Ast.ConditionalExpression).whenFalse);
      case k.BinaryExpression:
        next((node as Ast.BinaryExpression).left);
        return next((node as Ast.BinaryExpression).right);
      case k.AwaitExpression:
      case k.SpreadElement:
        return next((node as Ast.AwaitExpression).expression);
      case k.ArrayLiteralExpression: {
        const { elements } = node as Ast.ArrayLiteralExpression;
        // `new Map([['done', showDone]])`: under its key. (Of two entries the first is a list, no key.)
        const key = path.length && elements.length === 2 && elements[0]!.kind !== k.SpreadElement ? elements[0] : undefined;
        if (key && !mod.facts.isList(typeAt(mod, key))) this.walkEntry(key, elements[1]!, path, weak, depth);
        return elements.forEach((item) => next(item));
      }
      case k.ObjectLiteralExpression:
        return this.walkObject(node as Ast.ObjectLiteralExpression, path, weak, depth);
      case k.CallExpression:
        this.noteMade(node, path);
        return this.walkCall(node as Ast.CallExpression, path, weak, depth);
      case k.NewExpression: {
        const { expression, arguments: given = [] } = node as Ast.NewExpression;
        const made = declarationOf(mod, skipOuter(mod, expression));
        if (!made || isExternalPath(made.getSourceFile().fileName)) return given.forEach((each) => next(each));
        if (path.length) this.walkInstance(made, path, weak);
        return;
      }
      case k.ThisKeyword: {
        let made: Ast.Node | undefined = node.parent;
        while (made && made.kind !== k.ClassDeclaration && made.kind !== k.ClassExpression && made.kind !== k.ObjectLiteralExpression) made = made.parent;
        if (made?.kind === k.ObjectLiteralExpression) this.walkObject(made as Ast.ObjectLiteralExpression, path, weak, depth);
        else if (made && path.length) this.walkInstance(made, path, weak);
        else this.open = true;
        return;
      }
      case k.OmittedExpression:
      case k.RegularExpressionLiteral:
      case k.JsxElement:
      case k.JsxSelfClosingElement:
      case k.JsxFragment:
      case k.TemplateExpression:
      case k.ImportKeyword:
        return;
      default:
        this.open = true;
    }
  }

  /** A function `value` may be, or hold under `path`, whose type here says what it returns: where it is written, that may be a type parameter's. */
  private noteMade(value: Ast.Node, path: readonly string[]): void {
    if (!this.keys) this.made.push({ value, path });
  }

  /** A value put somewhere under a key: any of what is looked for, where the compiler cannot tell the key. */
  walkEntry(key: Ast.Node, value: Ast.Node, path: readonly string[], weak: boolean, depth: number): void {
    const name = literalKey(this.mod, key);
    const at = name === undefined ? 1 : path.indexOf(name) + 1;
    if (!path.length || at) this.walkValue(value, path.slice(at), weak, depth + 1);
  }

  private foundFunction(fn: FnNode, path: readonly string[], weak: boolean): void {
    if (path.length || this.keys) return;
    // (An overload: the one with the code is what runs.)
    const withCode = fn.body ? fn : (symbolAt(this.mod, (fn as Ast.FunctionDeclaration).name ?? fn)?.declarations ?? []).map((each) => each.resolve() as FnNode | undefined).find((each) => !!each?.body);
    if (withCode && !isExternalPath(withCode.getSourceFile().fileName)) this.fns.push({ fn: withCode, weak });
  }

  /** `box.show`, `shows[kind]`: the member where the project declares it in one place, else what the object holds. */
  private walkMember({ name, nameNode }: NonNullable<ReturnType<typeof calleeMember>>, path: readonly string[], weak: boolean, depth: number): void {
    const { mod } = this;
    const k = mod.kind;
    const declarations = name === undefined ? [] : symbolAt(mod, nameNode)?.declarations ?? [];
    const own = declarations.filter((each) => !isExternalPath(each.path) && each.path !== mod.host.generatedPath);
    for (const handle of own) {
      const declaration = handle.resolve();
      if (!declaration) continue;
      if (declaration.kind === k.MethodDeclaration || declaration.kind === k.FunctionDeclaration) return this.foundFunction(declaration as FnNode, path, weak);
      if (declaration.kind === k.PropertyDeclaration || declaration.kind === k.PropertyAssignment || declaration.kind === k.ShorthandPropertyAssignment || declaration.kind === k.Parameter ||
        declaration.kind === k.VariableDeclaration) return this.hold(declaration, path, weak);
      if (declaration.kind === k.GetAccessor) return this.hold(declaration, path, weak, 'returned');
    }
    // (`ref.current`, the `row` a library's types declare: no name the project gives. An index is no name either.)
    const names = name === undefined ? computedNames(mod, nameNode) : undefined;
    if (names) return names.forEach((each) => this.walkValue(castReceiver(mod, accessOf(mod, nameNode)), under(each, path), weak, depth + 1));
    const said = name !== undefined && !/^\d+$/.test(name) && (own.length > 0 || !declarations.length);
    this.walkValue(castReceiver(mod, accessOf(mod, nameNode)), said ? under(name, path) : path, weak, depth + 1);
  }

  private walkObject(node: Ast.ObjectLiteralExpression, path: readonly string[], weak: boolean, depth: number): void {
    const { mod } = this;
    const k = mod.kind;
    for (const property of node.properties) {
      if (property.kind === k.SpreadAssignment) {
        this.walkValue((property as Ast.SpreadAssignment).expression, path, weak, depth + 1);
        continue;
      }
      const name = nameOfProperty(mod, (property as Ast.PropertyAssignment).name);
      // (Under a name the compiler cannot tell, it may be the one looked for.)
      const at = name === undefined ? 1 : path.indexOf(name) + 1;
      if (path.length && !at) continue;
      const rest = path.slice(at);
      if (property.kind === k.PropertyAssignment) this.walkValue((property as Ast.PropertyAssignment).initializer, rest, weak, depth + 1);
      else if (property.kind === k.ShorthandPropertyAssignment) this.walkValue((property as Ast.ShorthandPropertyAssignment).name, rest, weak, depth + 1);
      else if (property.kind === k.MethodDeclaration) this.foundFunction(property as Ast.MethodDeclaration, rest, weak);
      else if (property.kind === k.GetAccessor) this.walkReturned(property as Ast.GetAccessorDeclaration, rest, weak, depth);
    }
  }

  /** What a function gives back. */
  walkReturned(fn: FnNode | Ast.GetAccessorDeclaration, path: readonly string[], weak: boolean, depth: number): void {
    for (const value of returnedExpressions(this.mod, fn) ?? []) this.walkValue(value, path, weak, depth + 1);
  }

  /** What an object a class makes holds under `path`. */
  private walkInstance(made: Ast.Node, path: readonly string[], weak: boolean): void {
    const { mod } = this;
    const k = mod.kind;
    const [name, ...rest] = path;
    for (let at: Ast.Node | undefined = made, hops = 0; at && hops < 6; hops++) {
      if (at.kind !== k.ClassDeclaration && at.kind !== k.ClassExpression) break;
      const { members, heritageClauses } = at as Ast.ClassDeclaration;
      const found = members.find((each) => nameOfProperty(mod, (each as Ast.PropertyDeclaration).name) === name);
      if (found?.kind === k.MethodDeclaration) return this.foundFunction(found as Ast.MethodDeclaration, rest, weak);
      if (found) return this.hold(found, rest, weak, found.kind === k.GetAccessor ? 'returned' : undefined);
      const base = heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword)?.types[0] as Ast.ExpressionWithTypeArguments | undefined;
      at = base && declarationOf(mod, skipOuter(mod, base.expression));
    }
    this.open = true;
  }

  private walkCall(node: Ast.CallExpression, path: readonly string[], weak: boolean, depth: number): void {
    const { mod } = this;
    const { expression, arguments: given } = node;
    const callee = skipOuter(mod, expression);
    const member = calleeMember(mod, callee);
    const next = (each: Ast.Node, less = weak) => this.walkValue(each, path, less, depth + 1);
    // `Object.values(shows)`, `Array.from(shows)`, `Object.assign({}, shows)`
    if (member && ['Object', 'Array'].some((name) => isGlobalObject(mod, member.receiver, name))) return given.forEach((each) => this.walkValue(each, path, weak, this.keys ? 0 : depth + 1));
    const run = ranBy(mod, callee);
    if (run.length) {
      // (`make()(todo)`)
      const result = !path.length && mod.facts.callSignaturesOf(withoutNullish(mod, typeAt(mod, node))).length > 0;
      return run.forEach((fn) => this.hold(fn, path, weak, result ? 'result' : 'returned'));
    }
    // Out of the project: what it is given, what is made by a function it is given, what it is a method of.
    // `shows.get('done')`
    const key = member?.name === 'get' && given.length === 1 ? literalKey(mod, given[0]!) : undefined;
    if (member) this.walkValue(castReceiver(mod, callee), key === undefined ? path : under(key, path), weak, depth + 1);
    for (const each of given) this.handedOut(each, path, depth);
    // `const useStore = create((set) => ({ show: ... })); useStore()`
    if (!member && !given.some((each) => isFunctionLiteral(mod, skipOuter(mod, each)))) next(callee, true);
  }

  /** What code out of the project may give back of what it is given. */
  handedOut(value: Ast.Node, path: readonly string[], depth: number): void {
    const plain = skipOuter(this.mod, value);
    this.walkValue(value, path, true, depth + 1);
    if (isFunctionLiteral(this.mod, plain)) this.walkReturned(plain, path, true, depth);
  }

  get origins(): Origins {
    return { fns: this.fns, holders: this.holders, made: this.made, open: this.open, cast: this.cast, names: this.names };
  }
}

/** What the function a value is, or holds under `path`, returns by its type, once awaited. */
export function returnedTypes(mod: ModuleAnalysis, value: Ast.Node, path: readonly string[]): Sync.Type[] {
  let type: Sync.Type | undefined = typeAt(mod, value);
  for (const name of path) type = type && mod.facts.propertyType(withoutNullish(mod, type), name);
  // (What a field of the schema gives when called, `executor[name]`, `todo.badge`, is read where it is called.)
  const signatures = !type ? [] : mod.facts.callSignaturesOf(withoutNullish(mod, type)).filter((each) => each.declaration?.path !== mod.host.generatedPath);
  return signatures.map((signature) => {
    const returns = mod.checker.getReturnTypeOfSignature(signature);
    return withoutNullish(mod, mod.checker.getAwaitedType(returns) ?? returns);
  });
}

/** Whether a function is written in a function or a class that has type parameters: what it returns may be one's, which the call that makes it settles. */
export function madeByGeneric(mod: ModuleAnalysis, fn: Ast.Node): boolean {
  const k = mod.kind;
  for (let at = fn.parent; at; at = at.parent) {
    if ((isFnNode(mod, at) || at.kind === k.ClassDeclaration || at.kind === k.ClassExpression) && (at as FnNode).typeParameters?.length) return true;
  }
  return false;
}

/** Whether a member is a class's that has type parameters (`new Box(todo).get`): what it returns is known by the instance alone. */
function madeWith(mod: ModuleAnalysis, name: Ast.Node): boolean {
  const k = mod.kind;
  return (symbolAt(mod, name)?.declarations ?? []).some((each) => {
    if (each.kind !== k.PropertyDeclaration && each.kind !== k.MethodDeclaration || isExternalPath(each.path) || each.path === mod.host.generatedPath) return false;
    return !!(each.resolve()?.parent as Ast.ClassDeclaration | undefined)?.typeParameters?.length;
  });
}

/** What a member is read of, as it is written: the list a cast makes one of keys (`(['imageUrl'] as (keyof Known)[]).map(...)`). */
function castReceiver(mod: ModuleAnalysis, access: Ast.Node): Ast.Node {
  return (skipOuter(mod, access) as Ast.PropertyAccessExpression).expression;
}

/** The access a name is written in, also a key in parentheses or cast (`shows['add' as Kind]`). */
function accessOf(mod: ModuleAnalysis, name: Ast.Node): Ast.Node {
  let node = name.parent;
  while (isWrapper(mod, node)) node = node.parent;
  return node;
}

/** Whether a name is of a library's or a `.d.ts` file's, which hold no code of the project: known by the path, without reading the file. */
function declaredOutside(mod: ModuleAnalysis, name: Ast.Node): boolean {
  let symbol = symbolAt(mod, name);
  if (symbol && symbol.flags & mod.host.backend.sync.SymbolFlags.Alias) symbol = mod.facts.aliased(symbol);
  return !!symbol?.declarations.length && symbol.declarations.every((each) => isExternalPath(each.path));
}

/**
 * The functions of the project a call runs: none where the callee is made by a library, whatever that is given (`const
 * useStore = create((set) => ({ ... }))`).
 */
function ranBy(mod: ModuleAnalysis, callee: Ast.Node): FnNode[] {
  const k = mod.kind;
  const plain = skipOuter(mod, callee);
  const declaration = plain.kind === k.Identifier ? declarationOf(mod, plain) : undefined;
  const { initializer } = (declaration?.kind === k.VariableDeclaration ? declaration : {}) as Partial<Ast.VariableDeclaration>;
  const made = initializer && skipOuter(mod, initializer);
  if (made?.kind === k.CallExpression && !ranBy(mod, (made as Ast.CallExpression).expression).length) return [];
  return functionsCalled(mod, plain).fns.filter((fn) => !isExternalPath(fn.getSourceFile().fileName));
}

/** What a value of this module may be, or hold under `path`. */
export function originsOf(mod: ModuleAnalysis, value: Ast.Node, keys = false): Origins {
  const walk = new Walk(mod, keys);
  // (`accounts.map(...)`: a method the language or a library declares, whatever it is a method of.)
  const { SymbolFlags } = mod.host.backend.sync;
  const symbol = keys ? undefined : calleeMember(mod, value)?.nameNode;
  const method = symbol && symbolAt(mod, symbol);
  if (method && method.flags & SymbolFlags.Method && method.declarations.length && method.declarations.every((each) => isExternalPath(each.path) || each.path === mod.host.generatedPath)) return walk.origins;
  walk.walkValue(value, [], false);
  return walk.origins;
}

/** What a declaration of this module is made with: its initializer, what a loop or a pattern takes, the list a callback is given the items of. */
function originsMade(mod: ModuleAnalysis, { declaration, path, weak, only, keys }: Holder): Origins {
  const k = mod.kind;
  const walk = new Walk(mod, keys);
  if (only === 'returned' || only === 'result') {
    walk.walkReturned(declaration as FnNode, path, weak, 0);
    return walk.origins;
  }
  const { initializer } = declaration as Ast.VariableDeclaration;
  switch (declaration.kind) {
    case k.VariableDeclaration: {
      const loop = declaration.parent?.parent;
      if (loop?.kind === k.ForOfStatement) walk.walkValue((loop as Ast.ForOfStatement).expression, path, weak);
      else if (initializer) walk.walkValue(initializer, path, weak);
      break;
    }
    case k.PropertyDeclaration:
    case k.PropertyAssignment:
      if (initializer) walk.walkValue(initializer, path, weak);
      break;
    case k.ShorthandPropertyAssignment:
      walk.walkValue((declaration as Ast.ShorthandPropertyAssignment).name, path, weak);
      break;
    case k.BindingElement: {
      if (initializer) walk.walkValue(initializer, path, weak);
      const { name, propertyName, dotDotDotToken } = declaration as Ast.BindingElement;
      const pattern = declaration.parent;
      const key = pattern.kind === k.ObjectBindingPattern && !dotDotDotToken ? nameOfProperty(mod, propertyName ?? name) : undefined;
      const taken = pattern.parent;
      walk.hold(taken, key === undefined ? path : under(key, path), weak, 'made');
      // `const [show, setShow] = useState(...)`: what the others of the pair are called with.
      if (pattern.kind === k.ArrayBindingPattern) {
        for (const other of (pattern as Ast.ArrayBindingPattern).elements) if (other !== declaration && other.kind === k.BindingElement) walk.hold(other, path, true, 'called');
      }
      break;
    }
    case k.Parameter: {
      if (initializer) walk.walkValue(initializer, path, weak);
      const fn = declaration.parent;
      let given: Ast.Node = fn;
      while (given.parent && isWrapper(mod, given.parent)) given = given.parent;
      const run = isFunctionLiteral(mod, fn) && given.parent?.kind === k.CallExpression ? given.parent as Ast.CallExpression : undefined;
      if (!run?.arguments.some((each) => each === given)) break;
      const member = calleeMember(mod, run.expression);
      // (`Array.from(shows, (show) => ...)`, a hook's callback: from the rest of what is given.)
      const receiver = member && !['Object', 'Array'].some((name) => isGlobalObject(mod, member.receiver, name)) ? member.receiver : undefined;
      if (receiver) walk.walkValue(castReceiver(mod, run.expression), path, weak);
      else if (ranBy(mod, run.expression).length) walk.open = true;
      else {
        if (!member) walk.walkValue(run.expression, path, weak);
        for (const each of run.arguments) if (each !== given) walk.walkValue(each, path, true);
      }
      break;
    }
  }
  return walk.origins;
}

/** Whether a name of this module, found as a reference to a declaration, may be that one, not another member of the same interface. */
export function refersTo(mod: ModuleAnalysis, name: Ast.Node, declaration: Ast.Node): boolean {
  const k = mod.kind;
  if (declaration.parent?.kind !== k.ClassDeclaration && declaration.parent?.kind !== k.ClassExpression && declaration.parent?.kind !== k.ObjectLiteralExpression) return true;
  const declarations = symbolAt(mod, name)?.declarations ?? [];
  return !declarations.length || declarations.some((each) => each.kind === k.PropertySignature || each.kind === k.MethodSignature || same(each.resolve(), declaration)) || declarations.every((each) => each.kind === k.BindingElement || each.kind === k.VariableDeclaration);
}

/** What is put in what a declaration names, at a reference to it in this module: `shows.push(show)`, `this.shows[kind] = show`, `<Ctx.Provider value={show}>`. */
function originsGiven(mod: ModuleAnalysis, name: Ast.Node, { declaration, path, only, keys }: Holder): Origins {
  const k = mod.kind;
  const walk = new Walk(mod, keys);
  let place: Ast.Node = name;
  // (The `shows` of `this.shows`.)
  if (place.parent?.kind === k.PropertyAccessExpression && (place.parent as Ast.PropertyAccessExpression).name === place) place = place.parent;
  const wrapped = () => {
    while (place.parent && isWrapper(mod, place.parent)) place = place.parent;
  };
  wrapped();
  if (only === 'returned' && isFnNode(mod, declaration)) {
    // (What the function gives back: `shows().push(show)`.)
    if (place.parent?.kind !== k.CallExpression || (place.parent as Ast.CallExpression).expression !== place) return walk.origins;
    place = place.parent;
    wrapped();
  }
  const at: string[] = [];
  let method: string | undefined;
  for (;;) {
    const member = place.parent && calleeMember(mod, place.parent);
    if (!member || member.receiver !== skipOuter(mod, place)) break;
    place = place.parent;
    wrapped();
    method = member.name;
    at.push(member.name ?? '');
  }
  const { parent } = place;
  if (!parent) return walk.origins;
  /** What is under `path` of a value put at the members `into`: undefined where it is another member's. */
  const inside = (into: readonly string[]): readonly string[] | undefined => {
    let rest = path;
    for (const each of into) {
      if (!rest.length || /^\d+$/.test(each) || each === 'current') continue;
      const index = each ? rest.indexOf(each) : 0;
      if (index < 0) return undefined;
      rest = rest.slice(index + 1);
    }
    return rest;
  };
  if (parent.kind === k.CallExpression && (parent as Ast.CallExpression).expression === place) {
    const given = (parent as Ast.CallExpression).arguments;
    if (only === 'called') for (const each of given) walk.handedOut(each, path, 0);
    else if (method !== undefined && !RUNS.has(method)) {
      const into = inside(at.slice(0, -1));
      if (!into) return walk.origins;
      if (method === 'set' && given.length === 2) walk.walkEntry(given[0]!, given[1]!, into, false, 0);
      else if (PUTS.has(method)) for (const each of given) walk.walkValue(each, into, false);
      // (A method of the project's own puts what it is given somewhere itself.)
      else if (!ranBy(mod, place).length) {
        for (const each of given) walk.handedOut(each, into, 0);
        // `formats.register('done', showDone)`
        if (into.length && given.length === 2) walk.walkEntry(given[0]!, given[1]!, into, true, 0);
      }
    }
    return walk.origins;
  }
  if (only === 'called') {
    // The setter handed on (`<Pick set={setKey} />`, `const { set } = props`): what it is called with by that name.
    const named = parent.kind === k.BindingElement ? parent : at.length ? undefined : namedBy(mod, place);
    if (named) walk.hold(named, path, true, 'called');
    return walk.origins;
  }
  // (`Provider` is no member the value is put at.)
  if (parent.kind === k.JsxOpeningElement || parent.kind === k.JsxSelfClosingElement) {
    for (const attribute of (parent as Ast.JsxOpeningElement).attributes.properties) {
      if (attribute.kind === k.JsxSpreadAttribute) walk.walkValue((attribute as Ast.JsxSpreadAttribute).expression, path, false);
      else if (((attribute as Ast.JsxAttribute).name as Ast.Identifier).text === 'value') attributeValue(mod, walk, attribute as Ast.JsxAttribute, path);
    }
    return walk.origins;
  }
  const into = inside(at);
  if (!into) return walk.origins;
  if (parent.kind === k.CallExpression) {
    const call = parent as Ast.CallExpression;
    const assigns = call.arguments[0] === place ? calleeMember(mod, call.expression) : undefined;
    // `Object.assign(shows, { done: showDone })`
    if (assigns?.name === 'assign' && isGlobalObject(mod, assigns.receiver, 'Object')) for (const each of call.arguments.slice(1)) walk.walkValue(each, into, false);
    else {
      // `fill(shows)`: what the function puts in its parameter.
      const index = call.arguments.indexOf(place as Ast.Expression);
      for (const fn of index < 0 ? [] : ranBy(mod, call.expression)) if (fn.parameters[index]) walk.hold(fn.parameters[index], into, false, 'given');
    }
  } else if (parent.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).initializer === place) {
    // `const { shows } = this`, `const all = shows`: what is put in it by that name.
    if ((parent as Ast.VariableDeclaration).name.kind === k.Identifier) walk.hold(parent, into, false, 'given');
  } else for (const value of valuesPut(mod, skipOuter(mod, place)) ?? []) walk.walkValue(value, into, false);
  return walk.origins;
}

function attributeValue(mod: ModuleAnalysis, walk: Walk, { initializer }: Ast.JsxAttribute, path: readonly string[]): void {
  const value = initializer?.kind === mod.kind.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
  if (value) walk.walkValue(value, path, false);
}

/** What a call or an element of this module passes for a parameter of the function it runs. */
function originsPassed(mod: ModuleAnalysis, site: CallLike, { declaration, path, keys }: Holder): Origins {
  const k = mod.kind;
  const walk = new Walk(mod, keys);
  const parameters = (declaration.parent as FnNode).parameters.filter((each) => (each.name as Ast.Identifier).text !== 'this');
  const index = parameters.findIndex((each) => same(each, declaration));
  if (site.kind === k.JsxOpeningElement || site.kind === k.JsxSelfClosingElement) {
    const [prop, ...rest] = path;
    const { attributes, parent } = site as Ast.JsxOpeningElement;
    if (index) return walk.origins;
    for (const attribute of attributes.properties) {
      if (attribute.kind === k.JsxSpreadAttribute) walk.walkValue((attribute as Ast.JsxSpreadAttribute).expression, path, false);
      else if (prop === undefined || ((attribute as Ast.JsxAttribute).name as Ast.Identifier).text === prop) attributeValue(mod, walk, attribute as Ast.JsxAttribute, rest);
    }
    if (prop === 'children' && parent.kind === k.JsxElement) {
      for (const child of (parent as Ast.JsxElement).children) if (child.kind === k.JsxExpression && (child as Ast.JsxExpression).expression) walk.walkValue((child as Ast.JsxExpression).expression!, rest, false);
    }
    return walk.origins;
  }
  const call = site as Ast.CallExpression;
  if (makesElement(k, call)) {
    const [, props, ...children] = call.arguments;
    if (!index && props) walk.walkValue(props, path, false);
    if (!index && path[0] === 'children') for (const each of children) walk.walkValue(each, path.slice(1), false);
    return walk.origins;
  }
  const passed = (declaration as Ast.ParameterDeclaration).dotDotDotToken ? (call.arguments ?? []).slice(index) : argumentsAt(mod, call, index);
  for (const each of passed) walk.walkValue(each, path, false);
  return walk.origins;
}

/**
 * The declaration a function is called by: the function itself, or what it is put in as it is written (`const add = (show) =>
 * ...`, also through a library's wrapper, `{ add: (show) => ... }`, `add = (show) => ...` of a class, `<Row onAdd={(show) => ...}>`).
 * For the member `{ add }` of an object: the one the type of the place declares.
 */
export function namedBy(mod: ModuleAnalysis, value: Ast.Node): Ast.Node | undefined {
  const k = mod.kind;
  if (value.kind === k.ShorthandPropertyAssignment) {
    const place = mod.checker.getContextualType(value.parent as Ast.Expression);
    return place && mod.facts.propertySymbol(withoutNullish(mod, place), ((value as Ast.ShorthandPropertyAssignment).name as Ast.Identifier).text)?.declarations.find((each) => !isExternalPath(each.path))?.resolve();
  }
  if (value.kind === k.FunctionDeclaration || value.kind === k.MethodDeclaration) return value;
  if (value.kind === k.Constructor) return value.parent;
  let child = value;
  let node = value.parent;
  while (node && (isWrapper(mod, node) || node.kind === k.CallExpression)) {
    // `wire(add)`: called by the name of the parameter there.
    const index = node.kind === k.CallExpression ? (node as Ast.CallExpression).arguments.indexOf(child as Ast.Expression) : -1;
    const taken = index < 0 ? undefined : ranBy(mod, (node as Ast.CallExpression).expression)[0]?.parameters[index];
    if (taken) return taken;
    child = node;
    node = node.parent;
  }
  if (node?.kind === k.VariableDeclaration || node?.kind === k.PropertyAssignment || node?.kind === k.PropertyDeclaration || node?.kind === k.ShorthandPropertyAssignment) return node;
  if (node?.kind === k.JsxExpression && node.parent.kind === k.JsxAttribute) {
    const place = mod.checker.getContextualType(node.parent.parent as Ast.Expression);
    const name = ((node.parent as Ast.JsxAttribute).name as Ast.Identifier).text;
    return place && mod.facts.propertySymbol(withoutNullish(mod, place), name)?.declarations.find((each) => !isExternalPath(each.path))?.resolve();
  }
  if (node && isAssignment(mod, node)) {
    const member = calleeMember(mod, node.left);
    return member && symbolAt(mod, member.nameNode)?.declarations.find((each) => !isExternalPath(each.path))?.resolve();
  }
  return undefined;
}

/**
 * What a holder of this module may hold: by a reference that names it there, what is put in it (`originsGiven`), by a call or
 * an element, what that passes for it (`originsPassed`), else what it is made with (`originsMade`).
 */
export function originsAt(mod: ModuleAnalysis, holder: Holder, at?: Ast.Node): Origins {
  if (!at) return originsMade(mod, holder);
  const passes = isCallLike(mod, at) || at.kind === mod.kind.JsxSelfClosingElement || at.kind === mod.kind.JsxOpeningElement;
  return passes ? originsPassed(mod, at as CallLike, holder) : originsGiven(mod, at, holder);
}
