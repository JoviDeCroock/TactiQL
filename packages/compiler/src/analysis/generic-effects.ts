/**
 * What a function of the project does with data it is given at a position of one of its type parameters
 * (`pluck<T, K extends keyof T>(items: readonly T[], key: K)`): the fields it reads of each item, by keys that are
 * literals or other parameters of it, where an item reaches what it returns, and every use the walk cannot account
 * for. The signature only proposes these flows; the body confirms each one (a `T` can be stored, swapped or widened
 * without a cast). The summary is symbolic: a key that is a parameter stays one, so each call binds its own.
 *
 * The analyzer supplies what needs the checker (`Relations`): references, which built-in a call runs (only on
 * evidence from the standard library's declarations), and the summaries of the project functions the body calls.
 * Nothing here asks the checker, so the checker sites stay in analyze.ts (see SOUNDNESS.md).
 */
import type { Ast } from '../checker/backend.ts';

/** Where the data enters: parameter `index`, as the value itself or as the items of a list. */
export interface Flow {
  /** The parameter that supplies the data, or -1 for a use inside this body. */
  readonly index: number;
  readonly items: boolean;
  /**
   * The uses the walk starts from, in place of the parameter's own: where a parameter holds the data below a member
   * (`props.data` of `props: { data: readonly unknown[] }`), found by `holderStarts` (loose-flows.ts).
   */
  readonly starts?: readonly { readonly node: Ast.Node; readonly role: 'item' | 'list' | 'box' }[];
}

/**
 * Where data comes into a function as what a function it is given returns (`make: () => T`, see `calledFlow`): where it
 * calls that function (`make()`), or awaits the call (`await make()` of `make: () => Promise<T>`); after a dot, the member of
 * the parameter that is the function (`call.make`: `source.make()` of `source: { make: () => T }`). Or, `awaited`, as what a
 * promise it is given holds (`x: Promise<T>`): where it awaits the parameter (`await x`). `held.items`: below a member of the
 * parameter (`props.items` of a component's `{ items: readonly T[] }`). `values`: as a value of a record it is given
 * (`byId: Record<string, T>`): where it reads one (`byId[id]`) or all of them (`Object.values(byId)`).
 */
export type Called = 'call' | 'await' | 'awaited' | 'values' | `${'call' | 'await' | 'held'}.${string}`;

/**
 * One step of a read: the literal names it can be, the key a parameter of the function is given, or what a function
 * it is given returns (`item[pick()]`).
 */
/** `each`: every key of a list of keys the parameter is (`...keys: K[]`, `keys: readonly K[]`), one at a time. */
export type EffectKey = { readonly names: readonly string[] } | { readonly parameter: number; readonly each?: true } | { readonly returned: number };

export interface EffectRead {
  /** The keys read one below the other: `item[key].name` is `[{ parameter: 1 }, { names: ['name'] }]`. */
  readonly path: readonly EffectKey[];
  readonly at: Ast.Node;
}

/**
 * What a use the walk cannot account for is: the data leaving the function where the call cannot see it (`escape`: a
 * store outside the function, a container or a function the caller passes), a key the compiler cannot tell (`key`), a
 * value the function puts beside the data that nothing follows (`beside`), the data handed whole to code that reads or
 * lists every field it has (`whole`: `JSON.stringify`, `Object.keys`, `for...in`), a use the walk knows it cannot follow
 * and the rest of the analysis does not see either (`unfollowed`: a function that calls this one back), or a use the
 * walk does not know (`shape`), which leaves the call to the rest of the analysis; handed to a place typed to take any
 * value (`loose`, see `Relations.looseAt`). With `Relations.loose`, the data handed
 * to code out of sight that may read any field of it (`outside`: a package's function or element, `reader` naming it).
 */
export type UnresolvedKind = 'escape' | 'key' | 'beside' | 'whole' | 'loose' | 'unfollowed' | 'shape' | 'outside';

export interface Unresolved {
  readonly at: Ast.Node;
  readonly why: string;
  readonly kind: UnresolvedKind;
  /** An escape's store or callee, by name: a binding outside the function (`previous`), or a function it calls. */
  readonly store?: string;
  /** An escape into a parameter of the function (a container it fills, a function it calls): what the caller passes there. */
  readonly parameter?: number;
  /** The escape is a call of that parameter with the data, not a container it is put into. */
  readonly handed?: boolean;
  /** A `whole` use: the reader (`JSON.stringify()`, `for...in`), and whether it lists the fields rather than reading them. */
  readonly reader?: string;
  readonly lists?: boolean;
  /** A `loose` use: the place of the call it is handed to (`its argument 1`, `"row" of its argument`) and that place's type. */
  readonly place?: string;
  readonly typed?: string;
  /** The walk stopped short here (a chain of calls deeper than it follows, more uses than it visits): a summary that holds this is not kept. */
  readonly capped?: boolean;
}

export interface Effects {
  readonly reads: readonly EffectRead[];
  /** Where an item, or a container the function made that holds items, reaches what it returns. */
  readonly transfers: readonly Ast.Node[];
  /** Other parameters of the function whose values it puts beside the data (`fallback` of `first(items, fallback)`): sources too. */
  readonly sources: readonly number[];
  readonly unresolved: readonly Unresolved[];
  /** What every transfer is, when it is one thing: the item it is given, the list, or a container of them. */
  readonly returns?: 'item' | 'list' | 'box';
  /** Set on what a function being walked gives back to a call of itself (`pick(xs, other, depth - 1)` in `pick`). */
  readonly recursive?: GenericFn;
  /** How many generic functions deep the calls it makes with the data go (0: it hands the data to none). */
  readonly height?: number;
  /**
   * The key each parameter takes when a call leaves it out or passes `undefined`: its default, a literal or another
   * parameter (`key: K = first`); no field (`names: []`) for an optional parameter with none, which no read can reach.
   */
  readonly defaults?: readonly (EffectKey | undefined)[];
}

/** A call the analyzer recognized as a built-in's, by declarations in the standard library. */
export interface Builtin {
  /** The method's name (`map`, `push`), or the function's (`Array.from`, `Boolean`, `Object.values`). */
  readonly name: string;
  /** A method's receiver. */
  readonly receiver?: Ast.Node;
}

export interface Relations {
  readonly kind: typeof Ast.SyntaxKind;
  /** The references to a binding, in its own file. */
  uses(name: Ast.Identifier): readonly Ast.Node[];
  /** The parameter of the function a key expression is, when it is one the function never assigns. */
  keyParameter(fn: GenericFn, key: Ast.Node): number | undefined;
  /**
   * Whether a call runs only functions named where they are declared (`readRow(...)`, a `const` of one, a declared
   * function) whose parameter at `index` no type parameter types: what they read of the data is in no schema type there.
   */
  plainCallee(call: Ast.CallExpression, index: number): boolean;
  /**
   * Where a call takes `use`, the data or an object literal holding it, at a place typed `unknown` or `any`: the callee,
   * the place, and its type. `quiet` for an entry of the generated module that reads no field of what it takes
   * (`refetch(target)`). Undefined anywhere else.
   */
  looseAt(call: Ast.CallExpression, use: Ast.Node): { callee: string; place: string; typed: string } | 'quiet' | undefined;
  /** As `keyParameter`, for a list of keys: also a rest parameter (`...keys: K[]`). */
  keyList(fn: GenericFn, list: Ast.Node): number | undefined;
  /**
   * The parameter of the function a call calls, when it is one the function never assigns, and the parameter of that
   * function at `index` is typed by one of the function's own type parameters (`key: (item: T) => string`): what the
   * caller passes there is followed at the call, with the data handed alongside. With `list`, typed by a list of one
   * (`show: (items: readonly T[]) => unknown`), the function given the list.
   */
  callbackParameter(fn: GenericFn, call: Ast.CallExpression, index: number, list?: boolean): number | undefined;
  /**
   * Whether a function the body calls (or hands to a list's method) with the data at `index` is one the caller gives it, as
   * a member of its props or a parameter, not one of the project the walk follows, and is typed to take the function's own
   * type parameter there (`renderItem: (item: T) => ReactNode`): what the caller passes there is followed at the caller,
   * where it takes the caller's data.
   */
  typedCallback(fn: GenericFn, callee: Ast.Node, index: number, list?: boolean): boolean;
  /** Whether a value holds no object: a string, a number, a boolean, null or undefined. */
  holdsNothing(node: Ast.Node): boolean;
  /** The names a key expression can be by its type (a string literal, a union of them). */
  literalNames(key: Ast.Node): readonly string[] | undefined;
  /** The built-in a call or `new` runs, on evidence from the standard library's declarations. */
  builtin(call: Ast.CallExpression | Ast.NewExpression): Builtin | undefined;
  /** Whether a name is declared `const` (or `using`). */
  isConst(name: Ast.Node): boolean;
  /** Whether an identifier names the built-in function `name` (`Boolean` passed to `filter`). */
  builtinValue(node: Ast.Node, name: string): boolean;
  /** Whether a value is, by its type, one item of the data (typed by the type parameter the data is given as). */
  isItem(node: Ast.Node): boolean;
  /** What a project function the body calls does with its argument at `index` (undefined: not followed). */
  callee(call: Ast.CallExpression, index: number, items: boolean): Effects | undefined;
  /**
   * Set where the data is typed loosely where the function takes it (`unknown`, `object`, `{}`): its type says nothing,
   * so where it goes decides (see loose-flows.ts). Absent for data typed by a type parameter, whose walk is unchanged.
   */
  readonly loose?: LooseRelations;
}

/** What a walk of data typed loosely asks of the analyzer about the code the data is handed to. */
export interface LooseRelations {
  /**
   * A call the data is handed to, other than a project function followed by `callee`: `quiet` where it only compares,
   * keeps or prints it (`String`, `console.log`, `Array.isArray`), else how to name code out of sight that may read any
   * field of it (`"track"`); undefined for a function of the project the walk does not follow.
   */
  handed(call: Ast.CallExpression | Ast.NewExpression): string | undefined;
  /**
   * The element the data is handed to as an attribute (`name`) or in a spread (`name` undefined): `{ outside }` naming a
   * package's element, `{ effects }` of a component of the project whose prop there is typed loosely, `quiet` where the
   * prop is typed so that it reads nothing of it; undefined where the walk does not follow it.
   */
  element(opening: Ast.JsxOpeningLikeElement, name: string | undefined, role: 'item' | 'list' | 'box'): { outside: string } | { effects: Effects } | 'quiet' | undefined;
}

export type GenericFn = Ast.FunctionDeclaration | Ast.FunctionExpression | Ast.ArrowFunction | Ast.MethodDeclaration;

/**
 * What a value in the body is: one item, a list of items, a container the function made with items somewhere in it,
 * a list's `entries()`, or one `[index, item]` entry of them.
 */
type Role = 'item' | 'list' | 'box' | 'pairs' | 'pair';

/** Methods of a list that hand each item to their callback's first parameter. */
const ITEM_CALLBACKS = new Set(['forEach', 'map', 'flatMap', 'filter', 'find', 'findLast', 'findIndex', 'findLastIndex', 'some', 'every', 'sort', 'toSorted']);
/** Methods of a list whose result is a list of its items. */
const LIST_RESULTS = new Set(['filter', 'slice', 'concat', 'toSorted', 'toReversed', 'sort', 'reverse', 'values']);
/** Methods of a list whose result is one of its items. */
const ITEM_RESULTS = new Set(['find', 'findLast', 'at']);
/** Methods of a list that read no item. */
const NO_ITEM = new Set(['some', 'every', 'findIndex', 'findLastIndex', 'forEach', 'keys', 'indexOf', 'lastIndexOf', 'includes', 'join']);
/** Methods that put their arguments into the container they are called on. */
const FILLERS = new Set(['push', 'unshift', 'set', 'add']);
/** Methods of a container whose result holds what it holds. */
const BOX_RESULTS = new Set(['get', 'at', 'values', 'entries', 'keys', 'find', 'findLast', 'filter', 'slice', 'concat', 'flat']);
/** Methods of a container that hand nothing it holds on. */
const BOX_QUIET = new Set(['has', 'delete', 'clear', 'includes', 'indexOf']);
/** Built-ins that make a container of what their first argument iterates. */
const CONTAINER_OF = new Set(['Array.from', 'Set', 'Map', 'Object.values', 'Object.entries']);
/** Built-ins that read every field of the object they are handed, or list its own keys (`lists`). */
const WHOLE: Record<string, { reader: string; lists: boolean }> = {
  'JSON.stringify': { reader: 'JSON.stringify()', lists: false },
  'Response.json': { reader: 'Response.json()', lists: false },
  'Object.keys': { reader: 'Object.keys()', lists: true },
  'Object.values': { reader: 'Object.values()', lists: true },
  'Object.entries': { reader: 'Object.entries()', lists: true },
  'Object.getOwnPropertyNames': { reader: 'Object.getOwnPropertyNames()', lists: true },
  'Object.getOwnPropertyDescriptors': { reader: 'Object.getOwnPropertyDescriptors()', lists: true },
  'Reflect.ownKeys': { reader: 'Reflect.ownKeys()', lists: true },
};
const DEPTH = 6;
/** How many uses of the data one walk visits before it stops and says so. */
const VISITS = 4000;
/** How many generic functions deep a call hands the data on before the compiler stops following and says so. */
export const CALL_DEPTH = 16;

export function checkBody(fn: GenericFn, relations: Relations, flow: Flow): Effects {
  const k = relations.kind;
  const reads: EffectRead[] = [];
  const transfers: Ast.Node[] = [];
  const sources: number[] = [];
  const unresolved: Unresolved[] = [];
  const parameter = fn.parameters[flow.index];
  // (A rest parameter is the list of the arguments from there on, `...items: T[]`: followed as a list.)
  if (!fn.body || (!parameter && flow.index !== -1) || (!flow.starts && parameter?.name.kind !== k.Identifier) ||
    (parameter?.dotDotDotToken && !flow.items)) {
    return { reads, transfers, sources: [], unresolved: [{ at: parameter ?? fn, why: 'the parameter is not one name', kind: 'shape' }] };
  }
  const seen = new Set<string>();
  // Callbacks of built-in list methods whose parameters are followed, and the call whose result their return makes.
  const callbacks = new Map<Ast.Node, { call: Ast.CallExpression; method: string }>();
  const work: { node: Ast.Node; role: Role }[] = [];
  const key = (node: Ast.Node) => `${node.pos}:${node.end}:${node.kind}`;
  const push = (node: Ast.Node, role: Role) => {
    // (What a container holds, typed as one item, `[...new Set(items)]`'s elements, `store.get(0)`: an item.)
    // (Not a copy of its fields, `{ ...item }`, which stays a container of it.)
    if (role === 'box' && node.kind !== k.ObjectLiteralExpression && relations.isItem(node)) role = 'item';
    const id = `${key(node)}:${role}`;
    if (seen.has(id)) return;
    seen.add(id);
    work.push({ node, role });
  };
  // Values put into a container this function makes, from the container's side: each is an item, a list or a container
  // of them, a new empty container, or holds no object, checked when the walk is done.
  const putIn: Ast.Node[] = [];
  const transferRoles = new Set<Role>();
  // Calls of this function with the data, as it is walked: the keys they pass are bound when the walk is done.
  const selfCalls: Ast.CallExpression[] = [];
  const fail = (at: Ast.Node, why: string, kind: UnresolvedKind = 'shape',
    where?: { store?: string; parameter?: number; handed?: boolean; reader?: string; lists?: boolean; place?: string; typed?: string }): void => {
    unresolved.push({ at, why, kind, ...where });
  };
  const isWrapper = (node: Ast.Node) => node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression ||
    node.kind === k.AsExpression || node.kind === k.SatisfiesExpression || node.kind === k.TypeAssertionExpression;
  const skipOuter = (node: Ast.Node): Ast.Node => (isWrapper(node) ? skipOuter((node as Ast.ParenthesizedExpression).expression) : node);
  const isFunction = (node: Ast.Node): node is Ast.ArrowFunction | Ast.FunctionExpression =>
    node.kind === k.ArrowFunction || node.kind === k.FunctionExpression;
  /** The binding a name declares: its uses get the role. A pattern is taken apart; anything else is not followed. */
  const bind = (name: Ast.BindingName, role: Role, at: Ast.Node) => {
    if (name.kind === k.Identifier) {
      for (const use of relations.uses(name as Ast.Identifier)) push(use, role);
      return;
    }
    if (name.kind === k.ArrayBindingPattern && (role === 'list' || role === 'pair')) {
      for (const [index, element] of (name as Ast.ArrayBindingPattern).elements.entries()) {
        if (element.kind !== k.BindingElement) continue;
        const binding = element as Ast.BindingElement;
        if (binding.initializer || !binding.name) return fail(binding, 'a default stands in for an item');
        // `const [first, ...rest] = items`; `for (const [index, item] of items.entries())`.
        if (role === 'pair') {
          if (index === 1 && !binding.dotDotDotToken) bind(binding.name, 'item', binding);
          else if (index > 1 || binding.dotDotDotToken) return fail(binding, 'it takes apart an entry of the list');
        } else bind(binding.name, binding.dotDotDotToken ? 'list' : 'item', binding);
      }
      return;
    }
    if ((name.kind === k.ArrayBindingPattern || name.kind === k.ObjectBindingPattern) && role === 'box') {
      // `const [open, closed] = acc`: each part holds what the container holds.
      for (const element of (name as Ast.ArrayBindingPattern | Ast.ObjectBindingPattern).elements) {
        if (element.kind !== k.BindingElement) continue;
        const binding = element as Ast.BindingElement;
        if (binding.initializer || !binding.name) return fail(binding, 'a default stands in for a part of the container');
        bind(binding.name, 'box', binding);
      }
      return;
    }
    if (name.kind === k.ObjectBindingPattern && role === 'item') {
      // `const { text } = item`: a read of text.
      for (const element of (name as Ast.ObjectBindingPattern).elements) {
        const binding = element as Ast.BindingElement;
        // `const { [key]: value } = item`: a read by that key.
        if (binding.propertyName?.kind === k.ComputedPropertyName && !binding.dotDotDotToken && !binding.initializer && binding.name?.kind === k.Identifier) {
          const step = keyOf((binding.propertyName as Ast.ComputedPropertyName).expression);
          if (!step) return fail(binding, 'it takes the item apart by a key the compiler cannot tell', 'key');
          reads.push({ path: [step], at: binding });
          continue;
        }
        const property = binding.propertyName ?? binding.name;
        if (!property || binding.dotDotDotToken || binding.initializer || binding.name?.kind !== k.Identifier ||
            (property.kind !== k.Identifier && property.kind !== k.StringLiteral)) return fail(binding, 'it takes the item apart');
        reads.push({ path: [{ names: [(property as Ast.Identifier | Ast.StringLiteral).text] }], at: binding });
      }
      return;
    }
    fail(at, 'it takes the value apart');
  };
  /** A value made right there that holds no object of its own: a literal of such values, a function that returns none. */
  const inert = (node: Ast.Node, depth = 0): boolean => {
    node = skipOuter(node);
    if (depth > 4) return false;
    if (relations.holdsNothing(node)) return true;
    if (isFunction(node)) return returnsIn(node).every((each) => relations.holdsNothing(each));
    if (node.kind === k.ArrayLiteralExpression) return (node as Ast.ArrayLiteralExpression).elements.every((each) => each.kind !== k.SpreadElement && inert(each, depth + 1));
    if (node.kind === k.ObjectLiteralExpression) {
      return (node as Ast.ObjectLiteralExpression).properties.every((property) => property.kind === k.PropertyAssignment && inert((property as Ast.PropertyAssignment).initializer, depth + 1));
    }
    return false;
  };
  /** The other elements of a list literal the data is put in: values beside it, checked when the walk is done. */
  const besideIn = (literal: Ast.ArrayLiteralExpression, own: Ast.Node): void => {
    for (const element of literal.elements) {
      if (element === own) continue;
      putIn.push(element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element);
    }
  };
  /** A container another value holds in a literal this function makes (`const box = [kept]`, `{ kept }`): by its name. */
  const capturedIn = (literal: Ast.Node): Ast.Identifier | undefined => {
    const values = literal.kind === k.ArrayLiteralExpression ? (literal as Ast.ArrayLiteralExpression).elements
      : (literal as Ast.ObjectLiteralExpression).properties.map((property) => property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : property.kind === k.SpreadAssignment ? (property as Ast.SpreadAssignment).expression : undefined);
    for (const value of values) {
      const node = value && skipOuter(value.kind === k.SpreadElement ? (value as Ast.SpreadElement).expression : value);
      if (node?.kind !== k.Identifier || relations.holdsNothing(node)) continue;
      const index = relations.keyParameter(fn, node);
      if ((index !== undefined && index !== flow.index) || !declaredInside(node as Ast.Identifier)) return node as Ast.Identifier;
    }
    return undefined;
  };
  /** Where an item or a container of items is put into `target` (`out.push(item)`): a container this function makes. */
  const into = (target: Ast.Node, at: Ast.Node, depth = 0): void => {
    const node = skipOuter(target);
    if (depth > DEPTH) return fail(at, 'it puts it into a container too deep to follow');
    if (node.kind === k.Identifier) {
      // A container already followed (the accumulator of `reduce`, started as a new container).
      if (seen.has(`${key(node)}:box`)) return;
      // The accumulator of a built-in `reduce` over another list (`keys.reduce((out, key) => ..., {})`), started as a new
      // container: followed from here.
      const reducer = accumulatorOf(node as Ast.Identifier);
      if (reducer) {
        callbacks.set(reducer.callback, { call: reducer.call, method: 'reduce' });
        return bind(reducer.callback.parameters[0]!.name, 'box', reducer.callback.parameters[0]!);
      }
      const declaration = declarationIn(node as Ast.Identifier);
      if (!declaration) return escapeInto(node as Ast.Identifier, at);
      const initializer = declaration.initializer && skipOuter(declaration.initializer);
      if (!initializer) return fail(at, `it puts it into "${(node as Ast.Identifier).text}"`);
      // `const bucket = out.get(key)`: what `out` holds.
      if (!fresh(initializer)) return into(initializer, at, depth + 1);
      return bind(declaration.name, 'box', declaration);
    }
    // `this.kept = item`: into the object the function is called on, or the `this` a callback is given.
    if (node.kind === k.ThisKeyword) return fail(at, 'it puts it into "this", an object the call does not make', 'escape', { store: 'this' });
    // Into a part of a literal this function makes (`box[0].push(item)`, `box.kept.push(item)`): a container another value
    // holds there is that value's.
    if (node.kind === k.ElementAccessExpression || node.kind === k.PropertyAccessExpression) {
      const root = rootName(node);
      const declaration = root && declarationIn(root);
      const literal = declaration?.initializer && skipOuter(declaration.initializer);
      if (literal && (literal.kind === k.ArrayLiteralExpression || literal.kind === k.ObjectLiteralExpression)) {
        const captured = capturedIn(literal);
        if (captured) return escapeInto(captured, at);
        return into(root!, at, depth + 1);
      }
      let base: Ast.Node = node;
      while (base.kind === k.ElementAccessExpression || base.kind === k.PropertyAccessExpression) base = skipOuter((base as Ast.PropertyAccessExpression).expression);
      if (base.kind === k.ThisKeyword) return fail(at, 'it puts it into a part of "this", an object the call does not make', 'escape', { store: 'this' });
    }
    if (node.kind === k.ElementAccessExpression) return into((node as Ast.ElementAccessExpression).expression, at, depth + 1);
    if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.QuestionQuestionEqualsToken) {
      return into((node as Ast.BinaryExpression).left, at, depth + 1);
    }
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      const builtin = relations.builtin(call);
      if (builtin?.receiver && BOX_RESULTS.has(builtin.name)) return into(builtin.receiver, at, depth + 1);
    }
    // (`row.parent.children.push(row)`, `options.into.push(row)`: a container reached through another value.)
    const root = rootName(node);
    if (root && !declaredInside(root)) return escapeInto(root, at);
    fail(at, 'it puts it into a value this function does not make');
  };
  /**
   * Data put into a container this function does not make, by the name it is reached by: a parameter (what the caller
   * passes there), a binding outside the function (module state, a variable of an enclosing function), or one of this
   * function that can hold another container (a `let`, a parameter's part), which the walk does not follow.
   */
  const escapeInto = (name: Ast.Identifier, at: Ast.Node): void => {
    const index = relations.keyParameter(fn, name);
    // (Into the data itself, `items.push(item)`: a write of the data, not followed.)
    if (index === flow.index) return fail(at, `it puts it into "${name.text}", the data it is given`);
    if (index !== undefined) return fail(at, `it puts it into "${name.text}", a container the caller passes`, 'escape', { parameter: index });
    if (!declaredInside(name)) return fail(at, `it puts it into "${name.text}", which is declared outside the function`, 'escape', { store: name.text });
    fail(at, `it puts it into "${name.text}", which this function does not make`);
  };
  /** The name a chain of property and element reads starts at (`a.b[c].d` is `a`). */
  const rootName = (node: Ast.Node): Ast.Identifier | undefined => {
    node = skipOuter(node);
    if (node.kind === k.Identifier) return node as Ast.Identifier;
    if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      return rootName((node as Ast.PropertyAccessExpression | Ast.ElementAccessExpression).expression);
    }
    return undefined;
  };
  /** Whether a name is declared in this function (a parameter, a variable, a binding of a pattern), by its own declaration. */
  const declaredInside = (name: Ast.Identifier): boolean => {
    for (const use of [name, ...relations.uses(name)]) {
      const parent = use.parent;
      const declares = parent && (parent.kind === k.VariableDeclaration || parent.kind === k.Parameter || parent.kind === k.BindingElement ||
        parent.kind === k.FunctionDeclaration || parent.kind === k.ClassDeclaration) && (parent as Ast.VariableDeclaration).name === use;
      if (!declares) continue;
      for (let up: Ast.Node | undefined = parent; up; up = up.parent) if (up === fn) return true;
      return false;
    }
    // (No declaration in the file: an import, a global.)
    return false;
  };
  /**
   * The nearest function around `name` when it is a function written as the first argument of a built-in `reduce` whose
   * second is a new container, and `name` is its first parameter (the accumulator).
   */
  const accumulatorOf = (name: Ast.Identifier): { callback: Ast.ArrowFunction | Ast.FunctionExpression; call: Ast.CallExpression } | undefined => {
    let owner: Ast.Node | undefined = name.parent;
    while (owner && !isFunction(owner) && owner !== fn) owner = owner.parent;
    if (!owner || owner === fn) return undefined;
    const callback = owner as Ast.ArrowFunction | Ast.FunctionExpression;
    const first = callback.parameters[0];
    if (first?.name.kind !== k.Identifier || (first.name as Ast.Identifier).text !== name.text) return undefined;
    const call = callback.parent;
    if (call?.kind !== k.CallExpression || (call as Ast.CallExpression).arguments[0] !== callback) return undefined;
    const builtin = relations.builtin(call as Ast.CallExpression);
    const start = (call as Ast.CallExpression).arguments[1];
    if ((builtin?.name !== 'reduce' && builtin?.name !== 'reduceRight') || !start || !fresh(skipOuter(start))) return undefined;
    return { callback, call: call as Ast.CallExpression };
  };
  /**
   * The arguments of an item callback gathered by a rest parameter from position `from` (`(...params) => params[0]`): by
   * a literal index, an item below `count`, the index the method gives after them (no object), the list after that.
   */
  const restArguments = (parameter: Ast.ParameterDeclaration, from: number, count: number): void => {
    const apart = 'it takes apart the arguments of the callback';
    // `(...[x]) => x.text`: each element at its position.
    if (parameter.name.kind === k.ArrayBindingPattern) {
      for (const [index, element] of (parameter.name as Ast.ArrayBindingPattern).elements.entries()) {
        if (element.kind !== k.BindingElement) continue;
        const binding = element as Ast.BindingElement;
        if (binding.dotDotDotToken || binding.initializer || !binding.name) return fail(binding, apart, 'unfollowed');
        if (from + index < count) bind(binding.name, 'item', binding);
        else if (from + index > count) return fail(binding, 'the callback is given the list');
      }
      return;
    }
    if (parameter.name.kind !== k.Identifier) return fail(parameter, apart, 'unfollowed');
    for (const use of relations.uses(parameter.name as Ast.Identifier)) {
      const parent = use.parent;
      if (parent?.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).expression === use && (parent as Ast.PropertyAccessExpression).name.text === 'length') continue;
      const names = parent?.kind === k.ElementAccessExpression && (parent as Ast.ElementAccessExpression).expression === use && !written(parent)
        ? relations.literalNames((parent as Ast.ElementAccessExpression).argumentExpression) : undefined;
      if (names?.length !== 1 || !/^\d+$/.test(names[0]!)) {
        fail(use, apart, 'unfollowed');
        continue;
      }
      const at = from + Number(names[0]);
      if (at < count) push(parent!, 'item');
      else if (at > count) fail(parent!, 'the callback is given the list');
    }
  };
  /** A `const` of this function, by a name of it. */
  const declarationIn = (name: Ast.Identifier): Ast.VariableDeclaration | undefined => {
    for (const use of [name, ...relations.uses(name)]) {
      const parent = use.parent;
      if (parent?.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).name === use) {
        // (`const` only: a `let` can be assigned another container.)
        if (!relations.isConst(use)) return undefined;
        for (let up: Ast.Node | undefined = parent; up; up = up.parent) if (up === fn) return parent as Ast.VariableDeclaration;
        return undefined;
      }
    }
    return undefined;
  };
  /** A container made right there, empty or of literals: `[]`, `{}`, `new Map()`, `new Set()`. */
  const fresh = (node: Ast.Node): boolean => {
    node = skipOuter(node);
    if (node.kind === k.ArrayLiteralExpression || node.kind === k.ObjectLiteralExpression) return true;
    if (node.kind === k.NewExpression) {
      const builtin = relations.builtin(node as Ast.NewExpression);
      return (builtin?.name === 'Map' || builtin?.name === 'Set') && !(node as Ast.NewExpression).arguments?.length;
    }
    return false;
  };
  /** A key of a read: literal names, or a parameter the function is given. */
  const keyOf = (expression: Ast.Node): EffectKey | undefined => {
    const names = relations.literalNames(expression);
    if (names) return { names };
    const index = relations.keyParameter(fn, expression);
    if (index !== undefined) return { parameter: index };
    const listed = eachKey(expression);
    if (listed !== undefined) return { parameter: listed, each: true };
    // `item[pick()]`: what the function the caller passes as `pick` returns.
    const node = skipOuter(expression);
    if (node.kind === k.CallExpression && !(node as Ast.CallExpression).arguments.length) {
      const called = relations.keyParameter(fn, (node as Ast.CallExpression).expression);
      if (called !== undefined) return { returned: called };
    }
    return undefined;
  };
  /**
   * The key a call of another generic function gives its parameter `index`: what the call passes there, or, left out or
   * passed `undefined`, that function's default for it (`pick(xs)` of `key: K = 'text'`).
   */
  const keyAt = (call: Ast.CallExpression, index: number, callee: Effects, depth = 0): EffectKey | undefined => {
    const given = call.arguments[index];
    const passed = given && skipOuter(given);
    if (passed && !(passed.kind === k.Identifier && (passed as Ast.Identifier).text === 'undefined')) return keyOf(given!);
    const fallback = callee.defaults?.[index];
    if (!fallback || !('parameter' in fallback)) return fallback;
    return depth < 4 ? keyAt(call, fallback.parameter, callee, depth + 1) : undefined;
  };
  /**
   * The parameter that is a list of keys `expression` is one of (`keys.map((key) => item[key])`, `for (const key of
   * keys)`): a name an item callback of that list takes first, or a loop over it declares.
   */
  const eachKey = (expression: Ast.Node): number | undefined => {
    const node = skipOuter(expression);
    if (node.kind !== k.Identifier) return undefined;
    const text = (node as Ast.Identifier).text;
    for (let up: Ast.Node | undefined = node.parent; up && up !== fn; up = up.parent) {
      let list: Ast.Node | undefined;
      let declared: Ast.Node | undefined;
      if (isFunction(up)) {
        const first = (up as Ast.ArrowFunction).parameters[0];
        if (first?.name.kind !== k.Identifier || (first.name as Ast.Identifier).text !== text) continue;
        declared = first.name;
        const call = up.parent;
        const builtin = call?.kind === k.CallExpression && (call as Ast.CallExpression).arguments[0] === up ? relations.builtin(call as Ast.CallExpression) : undefined;
        if (builtin && ITEM_CALLBACKS.has(builtin.name)) list = builtin.receiver;
      } else if (up.kind === k.ForOfStatement) {
        const declaration = (up as Ast.ForOfStatement).initializer.kind === k.VariableDeclarationList
          ? ((up as Ast.ForOfStatement).initializer as Ast.VariableDeclarationList).declarations[0] : undefined;
        if (declaration?.name.kind !== k.Identifier || (declaration.name as Ast.Identifier).text !== text) continue;
        declared = declaration.name;
        list = (up as Ast.ForOfStatement).expression;
      } else continue;
      // (That name, not another of the same text in between, and never assigned.)
      if (!relations.uses(declared as Ast.Identifier).includes(node) || relations.uses(declared as Ast.Identifier).some((use) => written(use))) return undefined;
      return list ? relations.keyList(fn, list) : undefined;
    }
    return undefined;
  };
  /** Whether `node` is what an assignment or `++` writes. */
  const written = (node: Ast.Node): boolean => {
    const parent = node.parent;
    if (!parent) return false;
    if (parent.kind === k.BinaryExpression) {
      const binary = parent as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      return binary.left === node && operator >= k.FirstAssignment && operator <= k.LastAssignment;
    }
    if (parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression) {
      const operator = (parent as Ast.PrefixUnaryExpression).operator;
      return operator === k.PlusPlusToken || operator === k.MinusMinusToken;
    }
    return parent.kind === k.DeleteExpression;
  };
  /** The function a node is in, nearest first. */
  const functionOf = (node: Ast.Node): Ast.Node | undefined => {
    for (let up = node.parent; up; up = up.parent) {
      if (isFunction(up) || up.kind === k.FunctionDeclaration || up.kind === k.MethodDeclaration ||
          up.kind === k.GetAccessor || up.kind === k.SetAccessor || up.kind === k.Constructor) return up;
    }
    return undefined;
  };
  /** A value returned: from this function, what it gives back; from a followed callback, what its call makes of it. */
  const returned = (use: Ast.Node, role: Role) => {
    const owner = functionOf(use);
    if (owner === fn) {
      transfers.push(use);
      transferRoles.add(role);
      return;
    }
    // A getter or a method of an object literal returning the data (`{ get row() { return item; } }.row`): not followed.
    if (owner && (owner.kind === k.GetAccessor || owner.kind === k.MethodDeclaration) && owner.parent?.kind === k.ObjectLiteralExpression) {
      return fail(use, 'it returns it from a getter or a method of an object it makes', 'unfollowed');
    }
    let callback = owner && callbacks.get(owner);
    // A function written as the callback of a built-in `map` or `flatMap` over another list (`chunks.map((_, i) =>
    // items.slice(...))`): its call holds what it returns.
    if (!callback && owner && isFunction(owner) && owner.parent?.kind === k.CallExpression && (owner.parent as Ast.CallExpression).arguments[0] === owner) {
      const method = relations.builtin(owner.parent as Ast.CallExpression)?.name;
      if (method === 'map' || method === 'flatMap') callbacks.set(owner, callback = { call: owner.parent as Ast.CallExpression, method });
    }
    if (!callback) return fail(use, 'it is returned from a function the compiler does not follow');
    if (callback.method === 'map' || callback.method === 'flatMap' || callback.method === 'reduce') {
      const one = callback.method === 'reduce' && role === 'item';
      push(callback.call, one ? 'item' : role === 'item' ? 'list' : 'box');
      // (Every other value the callback returns is in the result too.)
      putIn.push(...returnsIn(owner!));
      return;
    }
    // (`filter`, `find`, `some`, `sort`: what the callback returns is tested or compared, not kept.)
  };
  /** The functions a callback argument can be: written there, a `const` of this function holding one, either of a conditional. */
  const callbackFns = (arg: Ast.Node | undefined, depth = 0): (Ast.ArrowFunction | Ast.FunctionExpression)[] | undefined => {
    const node = arg && skipOuter(arg);
    if (!node || depth > 4) return undefined;
    if (isFunction(node)) return [node];
    if (node.kind === k.ConditionalExpression) {
      const whenTrue = callbackFns((node as Ast.ConditionalExpression).whenTrue, depth + 1);
      const whenFalse = callbackFns((node as Ast.ConditionalExpression).whenFalse, depth + 1);
      return whenTrue && whenFalse ? [...whenTrue, ...whenFalse] : undefined;
    }
    if (node.kind === k.Identifier) {
      const declaration = declarationIn(node as Ast.Identifier);
      return declaration?.initializer ? callbackFns(declaration.initializer, depth + 1) : undefined;
    }
    return undefined;
  };
  /** The values a function returns: its expression body, or what each `return` in it (not in a function inside it) returns. */
  const returnsIn = (owner: Ast.Node): Ast.Node[] => {
    const body = (owner as Ast.ArrowFunction).body;
    if (!body) return [];
    if (body.kind !== k.Block) return [body];
    const out: Ast.Node[] = [];
    const walk = (node: Ast.Node) => {
      if (node.kind === k.ReturnStatement) {
        const expression = (node as Ast.ReturnStatement).expression;
        if (expression) out.push(expression);
        return;
      }
      if (isFunction(node) || node.kind === k.FunctionDeclaration || node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) return;
      node.forEachChild(walk);
    };
    body.forEachChild(walk);
    return out;
  };
  /** `key in item`, `Object.hasOwn(item, key)`: the field the key names is read, as its presence. */
  const presence = (keyNode: Ast.Node, at: Ast.Node): void => {
    const step = keyOf(keyNode);
    if (!step) return fail(at, 'it tests whether the item has a field by a key the compiler cannot tell', 'key');
    reads.push({ path: [step], at });
  };
  /** A read starting at `access`, followed through more literal reads below it (`item[key].author.name`). */
  const read = (first: EffectKey, access: Ast.Node) => {
    const path: EffectKey[] = [first];
    let node = access;
    for (;;) {
      let up = node;
      while (up.parent && isWrapper(up.parent)) up = up.parent;
      const parent = up.parent;
      if (parent?.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).expression === up && !called(parent)) {
        path.push({ names: [(parent as Ast.PropertyAccessExpression).name.text] });
        node = parent;
        continue;
      }
      if (parent?.kind === k.ElementAccessExpression && (parent as Ast.ElementAccessExpression).expression === up) {
        const next = keyOf((parent as Ast.ElementAccessExpression).argumentExpression);
        if (!next) break;
        path.push(next);
        node = parent;
        continue;
      }
      break;
    }
    if (written(node)) return fail(node, 'it writes a field of the item');
    if (called(node)) return fail(node, 'it calls a method of the item');
    reads.push({ path, at: node });
    // (What it reads is a field that holds no object, or the call is refused where it binds the keys: a value to put anywhere.)
    seen.add(`${key(node)}:read`);
  };
  const called = (node: Ast.Node): boolean => node.parent?.kind === k.CallExpression && (node.parent as Ast.CallExpression).expression === node;

  /** A use of an item, a list or a container: what reads it, where it goes. */
  const visit = (node: Ast.Node, role: Role) => {
    let use = node;
    while (use.parent && isWrapper(use.parent)) use = use.parent;
    const parent = use.parent;
    if (!parent) return fail(use, 'it is used where the compiler cannot see');
    if (written(use)) return fail(use, 'it is assigned');
    switch (parent.kind) {
      case k.PropertyAccessExpression: {
        const access = parent as Ast.PropertyAccessExpression;
        if (access.expression !== use) break;
        const name = access.name.text;
        if (role === 'item') return read({ names: [name] }, access);
        if (!called(access)) {
          if (name === 'length' || name === 'size') return;
          break;
        }
        return method(access.parent as Ast.CallExpression, name, role);
      }
      case k.ElementAccessExpression: {
        const access = parent as Ast.ElementAccessExpression;
        // `acc[item]`: the item as a key, turned into a string by the language, reads none of its fields.
        if (access.argumentExpression === use && role === 'item') return;
        if (access.expression !== use) break;
        if (role === 'item') {
          // (`delete copy[key]` on a copy of the item's fields, typed as the item: it removes a field and reads none.)
          if (access.parent?.kind === k.DeleteExpression) return;
          const step = keyOf(access.argumentExpression);
          if (!step) return fail(access, 'it reads the item by a key the compiler cannot tell', 'key');
          return read(step, access);
        }
        if (role === 'pair') {
          // `entry[1]` is the item, `entry[0]` its index.
          const names = relations.literalNames(access.argumentExpression);
          if (names?.length === 1 && names[0] === '0') return;
          if (names?.length === 1 && names[0] === '1') return push(access, 'item');
          break;
        }
        if (role === 'pairs') break;
        // `items[0]`, `out[key] = [item]`, `(out[key] ??= []).push(item)`.
        if (written(access)) {
          if (role !== 'box') return fail(access, 'it writes into the list');
          if (access.parent?.kind === k.BinaryExpression) putIn.push((access.parent as Ast.BinaryExpression).right);
          const operator = (access.parent as Ast.BinaryExpression).operatorToken?.kind;
          // (The value of `out[key] ??= []` is what `out` holds there.)
          if (operator === k.QuestionQuestionEqualsToken || operator === k.BarBarEqualsToken || operator === k.AmpersandAmpersandEqualsToken) push(access.parent!, 'box');
          return;
        }
        // (A count or a flag kept in the container, `acc[id] ?? 0`, holds no object.)
        if (role === 'box' && relations.holdsNothing(access)) return;
        return push(access, role === 'list' ? 'item' : 'box');
      }
      case k.ReturnStatement:
        return returned(use, role);
      case k.ArrowFunction:
        if ((parent as Ast.ArrowFunction).body === use) return returned(use, role);
        break;
      case k.Parameter: {
        // `list: readonly T[] = items`: another parameter that is the data where the call does not pass it.
        const declared = parent as Ast.ParameterDeclaration;
        if (declared.initializer !== use || declared.name.kind !== k.Identifier || relations.keyParameter(fn, declared.name) === undefined) break;
        return bind(declared.name, role, declared);
      }
      case k.VariableDeclaration: {
        const declaration = parent as Ast.VariableDeclaration;
        if (declaration.initializer !== use) break;
        if (!relations.isConst(declaration.name)) return fail(use, 'it is kept in a variable that can be assigned');
        if (role === 'pairs' && declaration.name.kind !== k.Identifier) break;
        return bind(declaration.name, role, declaration);
      }
      case k.ForOfStatement: {
        const loop = parent as Ast.ForOfStatement;
        if (loop.expression !== use || role === 'item' || role === 'pair') break;
        const initializer = loop.initializer;
        if (initializer.kind !== k.VariableDeclarationList) return fail(use, 'its items are assigned to a variable declared elsewhere');
        const declared = (initializer as Ast.VariableDeclarationList).declarations[0];
        if (!declared) break;
        if (role === 'pairs' && declared.name.kind !== k.ArrayBindingPattern) break;
        return bind(declared.name, role === 'list' ? 'item' : role === 'pairs' ? 'pair' : 'box', declared);
      }
      case k.SpreadElement: {
        // `[...items]`: a new list of the same items; what else it holds is beside them (`[...items, extra]`).
        const literal = parent.parent;
        // `kept.push(...items)` of a `kept` declared outside the function, or of `this`: its items put where the call cannot
        // see them, as `kept.push(item)` puts one. (Into a container of its own, left to the analysis before this one.)
        if (role === 'list' && (literal?.kind === k.CallExpression || literal?.kind === k.NewExpression)) {
          const builtin = relations.builtin(literal as Ast.CallExpression | Ast.NewExpression);
          let base = builtin?.receiver && skipOuter(builtin.receiver);
          while (base && (base.kind === k.PropertyAccessExpression || base.kind === k.ElementAccessExpression)) {
            base = skipOuter((base as Ast.PropertyAccessExpression | Ast.ElementAccessExpression).expression);
          }
          const outside = !!base && (base.kind === k.ThisKeyword || (base.kind === k.Identifier && !declarationIn(base as Ast.Identifier)));
          if (builtin?.receiver && FILLERS.has(builtin.name) && outside) return into(builtin.receiver, parent);
          break;
        }
        if (role === 'item' || role === 'pair' || literal?.kind !== k.ArrayLiteralExpression) break;
        besideIn(literal as Ast.ArrayLiteralExpression, parent);
        return push(literal, role === 'list' ? 'list' : 'box');
      }
      case k.ArrayLiteralExpression:
        // `[item]`: a container of it, followed where it goes.
        return push(parent, 'box');
      case k.SpreadAssignment:
        // `{ ...item }`: a copy of its fields, followed as a container of the item.
        if (role === 'item' && parent.parent?.kind === k.ObjectLiteralExpression) return push(parent.parent, 'box');
        break;
      case k.PropertyAssignment:
      case k.ShorthandPropertyAssignment:
        if (parent.parent?.kind === k.ObjectLiteralExpression) return push(parent.parent, 'box');
        break;
      case k.ConditionalExpression: {
        const conditional = parent as Ast.ConditionalExpression;
        if (conditional.condition === use) return;
        putIn.push(conditional.whenTrue === use ? conditional.whenFalse : conditional.whenTrue);
        return push(conditional, role);
      }
      case k.BinaryExpression: {
        const binary = parent as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if (operator === k.EqualsEqualsEqualsToken || operator === k.ExclamationEqualsEqualsToken ||
            operator === k.EqualsEqualsToken || operator === k.ExclamationEqualsToken) return;
        // `key in item`: whether the field is there, which it is only when it is selected.
        if (operator === k.InKeyword && binary.right === use && role === 'item') return presence(binary.left, binary);
        if (operator === k.InKeyword && binary.right === use) return;
        if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken) {
          if (operator === k.AmpersandAmpersandToken && binary.left === use) return;
          // (`a ?? make()`: the other side is a value too, which has to be one the walk accounts for.)
          putIn.push(binary.left === use ? binary.right : binary.left);
          return push(binary, role);
        }
        if (operator === k.EqualsToken && binary.right === use) {
          const left = skipOuter(binary.left);
          if (left.kind === k.ElementAccessExpression || left.kind === k.PropertyAccessExpression) {
            into((left as Ast.ElementAccessExpression | Ast.PropertyAccessExpression).expression, use);
            return push(binary, role);
          }
          // `previous = row`, with `previous` declared outside the function: a store the call cannot see.
          if (left.kind === k.Identifier && !declaredInside(left as Ast.Identifier)) {
            return fail(use, `it stores it in "${(left as Ast.Identifier).text}", which is declared outside the function`, 'escape', { store: (left as Ast.Identifier).text });
          }
        }
        break;
      }
      case k.PrefixUnaryExpression:
        if ((parent as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) return;
        break;
      case k.TypeOfExpression:
      case k.VoidExpression:
      case k.ExpressionStatement:
        return;
      case k.ForInStatement:
        if ((parent as Ast.ForInStatement).expression !== use) break;
        // (Over a list: its indices, and each item read by one is followed where it is read.)
        if (role === 'list') return;
        if (role === 'item') return fail(use, 'it lists the fields of the item with for...in', 'whole', { reader: 'for...in', lists: true });
        break;
      case k.IfStatement:
      case k.WhileStatement:
      case k.DoStatement:
        if ((parent as Ast.IfStatement).expression === use) return;
        break;
      case k.CallExpression:
      case k.NewExpression:
        return argument(parent as Ast.CallExpression | Ast.NewExpression, use, role);
      case k.JsxExpression:
      case k.JsxSpreadAttribute:
        if (relations.loose && role !== 'pairs' && role !== 'pair') return jsx(parent, use, role);
        break;
    }
    fail(use, 'it is used in a way the compiler does not follow');
  };

  /** `receiver.name(...)` with the receiver a list or a container. */
  const method = (call: Ast.CallExpression, name: string, role: Role) => {
    const builtin = relations.builtin(call);
    if (builtin?.name !== name) return fail(call, `"${name}" is not a built-in method the compiler knows`);
    if (role === 'pairs' || role === 'pair') return fail(call, 'it calls a method of the entries');
    if (role === 'box') {
      if (FILLERS.has(name)) {
        putIn.push(...call.arguments);
        return;
      }
      if (BOX_QUIET.has(name)) return;
      if (name === 'forEach' || name === 'map' || name === 'filter' || name === 'find' || name === 'some' || name === 'every' || name === 'flatMap') {
        const callback = call.arguments[0] && skipOuter(call.arguments[0]);
        if (!callback || !isFunction(callback)) return fail(call, `it hands what the container holds to "${name}"`);
        callbacks.set(callback, { call, method: name });
        for (const [index, each] of callback.parameters.entries()) if (index === 0) bind(each.name, 'box', each);
        if (name === 'filter' || name === 'find') push(call, 'box');
        return;
      }
      if (BOX_RESULTS.has(name)) return push(call, 'box');
      return fail(call, `it calls "${name}" of a container of the items`);
    }
    // A list of the items.
    if (name === 'entries') return push(call, 'pairs');
    if (name === 'reduce' || name === 'reduceRight') {
      // `items.reduce((out, item) => ..., {})`: an accumulator that starts as a new container (or as no object) holds the
      // items put into it; one that starts as the first item is an item.
      const callback = call.arguments[0] && skipOuter(call.arguments[0]);
      if (!callback || !isFunction(callback)) return fail(call, `"${name}" is handed a function the compiler does not follow`);
      const start = call.arguments[1];
      const [accumulator, item, , list] = callback.parameters;
      if (list) return fail(list, 'the callback is given the list');
      if (start && !fresh(skipOuter(start)) && !relations.holdsNothing(start)) return fail(start, 'its accumulator starts as a value the compiler does not follow');
      callbacks.set(callback, { call, method: 'reduce' });
      if (item) bind(item.name, 'item', item);
      if (accumulator && (!start || fresh(skipOuter(start)))) bind(accumulator.name, start ? 'box' : 'item', accumulator);
      return;
    }
    if (ITEM_CALLBACKS.has(name)) {
      const callback = call.arguments[0] && skipOuter(call.arguments[0]);
      const each = callbackFns(call.arguments[0]);
      if (each) {
        for (const one of each) {
          callbacks.set(one, { call, method: name });
          const count = name === 'sort' || name === 'toSorted' ? 2 : 1;
          for (const [index, parameter] of one.parameters.entries()) {
            if (parameter.dotDotDotToken) {
              restArguments(parameter, index, count);
              break;
            }
            if (index < count) bind(parameter.name, 'item', parameter);
            // (The list itself, as the third parameter, is not followed.)
            else if (index === 2) return fail(parameter, 'the callback is given the list');
          }
        }
      } else if (!(name === 'filter' && callback && relations.builtinValue(callback, 'Boolean')) && !((name === 'sort' || name === 'toSorted') && !callback) &&
          !(callback && name !== 'sort' && name !== 'toSorted' && relations.typedCallback(fn, callback, 0))) {
        return fail(call, `"${name}" is handed a function the compiler does not follow`);
      }
      if (LIST_RESULTS.has(name)) push(call, 'list');
      else if (ITEM_RESULTS.has(name)) push(call, 'item');
      return;
    }
    if (name === 'concat') putIn.push(...call.arguments);
    if (LIST_RESULTS.has(name)) return push(call, 'list');
    if (ITEM_RESULTS.has(name)) return push(call, 'item');
    if (NO_ITEM.has(name)) return;
    fail(call, `it calls "${name}" of the list`);
  };

  /** An item, a list or a container handed to a call. */
  const argument = (call: Ast.CallExpression | Ast.NewExpression, use: Ast.Node, role: Role) => {
    const index = (call.arguments ?? []).findIndex((each: Ast.Node) => each === use);
    if (index < 0) return fail(use, 'it is called');
    const builtin = relations.builtin(call);
    if (builtin) {
      if (builtin.receiver && FILLERS.has(builtin.name)) {
        // `out.set(key, item)`: the key of a Map is kept too, but the walk follows only what is put into the container.
        return into(builtin.receiver, use);
      }
      // `keys.reduce((out, key) => ..., { ...item })`: the accumulator starts as the container.
      if ((builtin.name === 'reduce' || builtin.name === 'reduceRight') && builtin.receiver && index === 1 && role === 'box') {
        const callback = call.arguments?.[0] && skipOuter(call.arguments[0]);
        if (!callback || !isFunction(callback) || !callback.parameters[0]) return fail(call, `"${builtin.name}" is handed a function the compiler does not follow`);
        callbacks.set(callback, { call: call as Ast.CallExpression, method: 'reduce' });
        return bind(callback.parameters[0].name, 'box', callback.parameters[0]);
      }
      if (builtin.name === 'Object.hasOwn' && index === 0 && role === 'item' && call.arguments?.[1]) return presence(call.arguments[1], call);
      // `first.concat(second)`, `first.concat(item)`: a list of both, its other parts beside them.
      if (builtin.name === 'concat' && builtin.receiver && role !== 'pairs' && role !== 'pair') {
        putIn.push(builtin.receiver, ...(call.arguments ?? []).filter((each: Ast.Node) => each !== use));
        return push(call, role === 'box' ? 'box' : 'list');
      }
      const whole = WHOLE[builtin.name];
      if (whole && index === 0 && (role === 'item' || (!whole.lists && role !== 'pairs' && role !== 'pair'))) {
        return fail(use, `it hands it to ${whole.reader}`, 'whole', whole);
      }
      if (whole?.lists && index === 0 && role === 'list' && builtin.name === 'Object.keys') return;
      if (CONTAINER_OF.has(builtin.name) && index === 0 && (role === 'list' || role === 'box')) {
        const mapper = call.arguments?.[1] && skipOuter(call.arguments[1]);
        if (builtin.name === 'Array.from' && mapper) return fail(call, '"Array.from" maps the items');
        return push(call, builtin.name === 'Array.from' && role === 'list' ? 'list' : 'box');
      }
      if (relations.loose && role !== 'pairs' && role !== 'pair') {
        // (A copy of what it is given, followed as the data itself.)
        if (builtin.name === 'structuredClone' && index === 0) return push(call, role);
        const handed = relations.loose.handed(call);
        if (handed === 'quiet') return;
        if (handed) return fail(use, `it hands it to ${handed}`, 'outside', { reader: handed });
      }
      return fail(use, `it is handed to "${builtin.name}"`);
    }
    if (relations.loose && role !== 'pairs' && role !== 'pair') {
      const handed = relations.loose.handed(call);
      if (handed === 'quiet') return;
      if (handed) return fail(use, `it hands it to ${handed}`, 'outside', { reader: handed });
    }
    if (call.kind !== k.CallExpression || role === 'pairs' || role === 'pair') return fail(use, 'it is handed to a function the compiler does not follow');
    // `key(item)` with `key: (item: T) => string` a parameter: the caller's function, followed there with the data. So is
    // `show(items)` with `show: (items: readonly T[]) => unknown`, given the list.
    if ((role === 'item' || role === 'list') && relations.callbackParameter(fn, call as Ast.CallExpression, index, role === 'list') !== undefined) return;
    if ((role === 'item' || role === 'list') && relations.typedCallback(fn, (call as Ast.CallExpression).expression, index, role === 'list')) return;
    const effects = role === 'box' ? undefined : relations.callee(call, index, role === 'list');
    if (!effects) return handedOff(call as Ast.CallExpression, use);
    // This function again, with the data where it takes it: what it reads there by the keys this call gives, bound when
    // the walk is done. Another function walked now calls this one back: not followed, and said.
    if (effects.recursive === fn && index === flow.index) {
      selfCalls.push(call as Ast.CallExpression);
      return;
    }
    if (effects.recursive) return fail(use, 'it hands it to a function that calls this one back with it', 'unfollowed');
    // What the callee reads, by keys this call gives it: a literal, or a key this function is given.
    for (const each of effects.reads) {
      const path: EffectKey[] = [];
      for (const step of each.path) {
        if ('names' in step) {
          path.push(step);
          continue;
        }
        if ('returned' in step) return fail(call, 'it hands the item on with a key a function returns', 'key');
        const at = keyAt(call as Ast.CallExpression, step.parameter, effects);
        // (Each key of a list: what this call passes there is a list of keys this function is given, `pick(xs, keys)`.)
        const bound = step.each ? at && 'parameter' in at && !at.each ? { parameter: at.parameter, each: true as const } : undefined : at;
        if (!bound) return fail(call, 'it hands the item on with a key the compiler cannot tell', 'key');
        path.push(bound);
      }
      reads.push({ path, at: call });
    }
    for (const each of effects.unresolved) {
      // An escape into a parameter of the function called: into what this call passes there.
      const given = each.parameter === undefined ? undefined : call.arguments[each.parameter];
      if (each.parameter === undefined) unresolved.push(each);
      else if (!given) fail(call, 'it hands the item on to a parameter this call does not pass');
      else if (!each.handed) into(given, use);
      else handedTo(given, use, each.why);
    }
    // (What it returns: the item handed, the list, or a container of them, `pass(item)[key]` reading the item.)
    if (effects.transfers.length) push(call, effects.returns === 'item' || effects.returns === 'list' ? effects.returns : 'box');
  };
  /**
   * Data typed loosely in JSX: rendered as a child (which reads no field: an object there throws), or handed to an element
   * as an attribute or in a spread, where `LooseRelations.element` says what the element does with it.
   */
  const jsx = (parent: Ast.Node, use: Ast.Node, role: 'item' | 'list' | 'box'): void => {
    let opening: Ast.Node | undefined;
    let name: string | undefined;
    if (parent.kind === k.JsxSpreadAttribute) opening = parent.parent?.parent;
    else {
      const attribute = parent.parent;
      if (attribute?.kind !== k.JsxAttribute) return;
      const written = (attribute as Ast.JsxAttribute).name;
      name = written.kind === k.Identifier ? (written as Ast.Identifier).text : undefined;
      if (name === undefined) return fail(use, 'it is handed to an attribute the compiler does not follow');
      opening = attribute.parent?.parent;
    }
    if (!opening || (opening.kind !== k.JsxOpeningElement && opening.kind !== k.JsxSelfClosingElement)) return fail(use, 'it is used in a way the compiler does not follow');
    const found = relations.loose!.element(opening as Ast.JsxOpeningLikeElement, name, role);
    if (found === 'quiet') return;
    if (!found) return fail(use, 'it is handed to an element the compiler does not follow');
    if ('outside' in found) return fail(use, `it hands it to ${found.outside}`, 'outside', { reader: found.outside });
    for (const each of found.effects.reads) {
      if (each.path.some((step) => !('names' in step))) return fail(use, 'it hands it on to a component that reads it by a key it is given', 'key');
      reads.push({ path: each.path, at: use });
    }
    for (const each of found.effects.unresolved) {
      if (each.parameter === undefined) unresolved.push(each);
      else fail(use, 'it hands it on to a component that puts it where its props are given', 'unfollowed');
    }
  };
  /** Data handed to a call the walk does not follow: a function the caller passes is an escape, any other call is left to the analysis. */
  const handedOff = (call: Ast.CallExpression, use: Ast.Node): void => {
    // (Handed to a place typed to take anything, `opaque(value: unknown)`: what it reads is out of sight, as in plain code.)
    // (Not a function the caller passes: that is said as one, `handedTo`.)
    const passed = relations.keyParameter(fn, call.expression);
    const loose = passed === undefined || passed === flow.index ? relations.looseAt(call, use) : undefined;
    // (`quiet`: a call that reads no field of what it takes, `refetch(target)`.)
    if (loose === 'quiet') return;
    if (loose) return fail(use, 'it hands it to a place typed to take any value', 'loose', { reader: loose.callee, place: loose.place, typed: loose.typed });
    handedTo(call.expression, use, 'it is handed to a function the compiler does not follow',
      relations.plainCallee(call, call.arguments.indexOf(use as Ast.Expression)) ? 'unfollowed' : 'shape');
  };
  const handedTo = (callee: Ast.Node, use: Ast.Node, why: string, kind: UnresolvedKind = 'shape'): void => {
    const index = relations.keyParameter(fn, callee);
    const name = skipOuter(callee);
    if (index !== undefined && index !== flow.index) {
      return fail(use, `it hands it to "${(name as Ast.Identifier).text}", a function the caller passes`, 'escape', { parameter: index, handed: true });
    }
    // (A function no type parameter of its follows the data into, `opaque({ row })`: the body sees no schema type there, and nothing else would say it.)
    fail(use, why, kind);
  };

  if (flow.starts) for (const start of flow.starts) push(start.node, start.role);
  else if (parameter) {
    push(parameter.name, flow.items ? 'list' : 'item');
    bind(parameter.name, flow.items ? 'list' : 'item', parameter);
  }
  let visits = 0;
  for (let next = work.pop(); next; next = work.pop()) {
    // (The declared names themselves are bound above; their uses are visited.)
    if (next.node.parent?.kind === k.Parameter && (next.node.parent as Ast.ParameterDeclaration).name === next.node ||
        next.node.parent?.kind === k.VariableDeclaration && (next.node.parent as Ast.VariableDeclaration).name === next.node) continue;
    if (next.node.parent?.kind === k.BindingElement && (next.node.parent as Ast.BindingElement).name === next.node) continue;
    // (A bound on the walk, said where it stops: a read it has not reached yet is never dropped without a diagnostic.)
    if (++visits > VISITS) {
      unresolved.push({ at: next.node, why: 'it uses the data in more places than the compiler follows', kind: 'unfollowed', capped: true });
      break;
    }
    visit(next.node, next.role);
  }
  // What this function reads by a key parameter, where a call of itself gives another key there (`pick(xs, 'text', 0)`):
  // read by that key too, until no call gives a new one.
  const known = new Set(reads.map((each) => JSON.stringify(each.path)));
  for (let round = 0, grew = selfCalls.length > 0; grew && round < 4; round++) {
    grew = false;
    for (const call of selfCalls) {
      for (const each of [...reads]) {
        const path: EffectKey[] = [];
        for (const step of each.path) {
          const given = 'parameter' in step ? call.arguments[step.parameter] : 'returned' in step ? call.arguments[step.returned] : undefined;
          const same = given && relations.keyParameter(fn, given) === ('parameter' in step ? step.parameter : 'returned' in step ? step.returned : -1);
          if (!given || same || 'names' in step) {
            path.push(step);
            continue;
          }
          const key = 'parameter' in step ? keyOf(given) : undefined;
          const bound = 'parameter' in step && step.each ? key && 'parameter' in key && !key.each ? { parameter: key.parameter, each: true as const } : undefined : key;
          if (!bound) {
            fail(call, 'it calls itself with a key the compiler cannot tell', 'key');
            break;
          }
          path.push(bound);
        }
        if (path.length !== each.path.length) continue;
        const id = JSON.stringify(path);
        if (known.has(id)) continue;
        known.add(id);
        reads.push({ path, at: call });
        grew = true;
      }
    }
  }
  if (known.size > 64) fail(fn, 'it calls itself with too many keys to follow', 'unfollowed');
  for (const value of putIn) {
    const node = skipOuter(value);
    const held = (['item', 'list', 'box', 'read'] as const).some((role) => seen.has(`${key(value)}:${role}`) || seen.has(`${key(node)}:${role}`));
    const empty = (node.kind === k.ArrayLiteralExpression && !(node as Ast.ArrayLiteralExpression).elements.length) ||
      (node.kind === k.ObjectLiteralExpression && !(node as Ast.ObjectLiteralExpression).properties.length);
    if (held || empty || relations.holdsNothing(value) || inert(node)) continue;
    // Another parameter of the function: a source the call passes (or a default it does not).
    const other = relations.keyParameter(fn, value);
    if (other !== undefined && other !== flow.index) {
      if (!sources.includes(other)) sources.push(other);
      continue;
    }
    fail(value, 'it puts a value the compiler does not follow beside the data', 'beside');
  }
  const only = transferRoles.size === 1 ? [...transferRoles][0] : undefined;
  const defaults = fn.parameters.map((each) => each.initializer ? keyOf(each.initializer) : each.questionToken ? { names: [] } : undefined);
  return { reads, transfers, sources, unresolved, returns: only === 'item' || only === 'list' ? only : 'box', defaults };
}
