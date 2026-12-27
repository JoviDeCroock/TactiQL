/**
 * What a function of the project does with data it is given at a position of one of its type parameters
 * (`pluck<T, K extends keyof T>(items: readonly T[], key: K)`): the fields it reads of each item, by keys that are
 * literals or other parameters of it, where an item reaches what it returns, and every use the walk cannot account
 * for. The signature only proposes these flows; the body confirms each one (a `T` can be stored, swapped or widened
 * without a cast). The summary is symbolic: a key that is a parameter stays one, so each call binds its own.
 *
 * The analyzer supplies what needs the checker (`Relations`): references, which built-in a call runs (only on
 * evidence from the standard library's declarations), and the summaries of the project functions the body calls.
 * Nothing here asks the checker.
 */
import type { Ast } from '../checker/backend.ts';
import { GenericWalk } from './generic-walk.ts';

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
 * (`byId: Record<string, T>`): where it reads one (`byId[id]`) or all of them (`Object.values(byId)`). `inside.T`: at the
 * places of its type parameter `T` in a structure it is given (`{ edges: { node: T }[] }`, see `structuredEffects`).
 */
export type Called = 'call' | 'await' | 'awaited' | 'values' | `${'call' | 'await' | 'held' | 'inside'}.${string}`;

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
  /** A use of the function that makes the data (`make` of `make: () => T`), not of what it returns. */
  readonly maker?: boolean;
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
  /** The members of objects the function writes it into (`{ pathname, state }`), see `unnamed-members.ts`. */
  readonly kept?: readonly Ast.Node[];
  /** Of data typed loosely held in an object: whether the function hands the object on whole. */
  readonly handsHolder?: boolean;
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
  /**
   * A function of the caller handed on by name (`items.map(render)`) whose parameter at one of `places` is typed `unknown`
   * or `any` (`render: (item: any) => ReactNode`): its name, that argument, and the type, as `looseAt` gives them.
   */
  looseCallback(callback: Ast.Node, places: readonly number[]): { callee: string; place: string; typed: string } | undefined;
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
   * What functions of the project handed to a list's method by name (`items.map(label)`) do with an item, given at each of
   * `places`: undefined where one is not followed, or its type says what it reads.
   */
  runs(callback: Ast.Node, places: readonly number[]): readonly Effects[] | undefined;
  /**
   * Set where the data is typed loosely where the function takes it (`unknown`, `object`, `{}`): its type says nothing,
   * so where it goes decides (see loose-flows.ts). Absent for data typed by a type parameter, whose walk is unchanged.
   */
  readonly loose?: LooseRelations;
  /** Whether JSX takes the value at a place typed `any` or loosely (`<Table.Provider value={{ row }}>` of a `createContext<any>`), so that its type says nothing of what is read there. */
  looseInJsx(place: Ast.Node, use: Ast.Node): boolean;
  /**
   * The element the data is handed to as an attribute (`name`) or in a spread (`name` undefined): `{ outside }` naming a
   * package's element, `{ effects }` of a component of the project whose prop there is typed loosely, `quiet` where the
   * prop is typed so that it reads nothing of it; undefined where the walk does not follow it.
   */
  element(opening: Ast.JsxOpeningLikeElement, name: string | undefined, role: 'item' | 'list' | 'box'): { outside: string } | { effects: Effects } | 'quiet' | undefined;
}

/** What a walk of data typed loosely asks of the analyzer about the code the data is handed to. */
export interface LooseRelations {
  /**
   * A call the data is handed to, other than a project function followed by `callee`: `quiet` where it only compares,
   * keeps or prints it (`String`, `console.log`, `Array.isArray`), else how to name code out of sight that may read any
   * field of it (`"track"`); undefined for a function of the project the walk does not follow.
   */
  handed(call: Ast.CallExpression | Ast.NewExpression): string | undefined;
}

export type GenericFn = Ast.FunctionDeclaration | Ast.FunctionExpression | Ast.ArrowFunction | Ast.MethodDeclaration;

/** How many generic functions deep a call hands the data on before the compiler stops following and says so. */
export const CALL_DEPTH = 16;

export function checkBody(fn: GenericFn, relations: Relations, flow: Flow): Effects {
  const k = relations.kind;
  const parameter = fn.parameters[flow.index];
  // (A rest parameter is the list of the arguments from there on, `...items: T[]`: followed as a list.)
  if (!fn.body || (!parameter && flow.index !== -1) || (!flow.starts && parameter?.name.kind !== k.Identifier) ||
    (parameter?.dotDotDotToken && !flow.items)) {
    return { reads: [], transfers: [], sources: [], unresolved: [{ at: parameter ?? fn, why: 'the parameter is not one name', kind: 'shape' }] };
  }
  return new GenericWalk(fn, relations, flow).effects();
}
