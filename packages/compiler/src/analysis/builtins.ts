/**
 * The language's built-ins as the analysis knows them: which methods of lists, objects, maps and sets
 * copy, change or hand on what they are called on, which built-ins iterate, convert or resolve what
 * they are handed, and the two classifiers over them: `copyOf` (what a copying call makes new) and
 * `builtinLeaves` (whether a built-in's call runs code of the program). Copying never runs the
 * program's code; iterating, converting and resolving may, which the analysis decides (the hooks).
 */
import { isOwnPackagePath } from '../shared/own-packages.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import type { AnalysisHost, CalleeTarget, FnNode } from './analysis-types.ts';
import type { TypeFacts } from '../checker/facts.ts';

/** What `copyOf` asks of the analysis. */
export interface CopyHooks {
  readonly kind: typeof Ast.SyntaxKind;
  readonly host: Pick<AnalysisHost, 'backend'>;
  calleeTarget(callee: Ast.Node): CalleeTarget | undefined;
  mayBeList(node: Ast.Node): boolean;
  literalKey(node: Ast.Node): string | undefined;
  skipOuter(node: Ast.Node): Ast.Node;
  isFunctionLiteral(node: Ast.Node): node is Ast.ArrowFunction | Ast.FunctionExpression;
  typeAt(node: Ast.Node): Sync.Type;
}

/** What `builtinLeaves` asks of the analysis: whether awaiting, iterating or converting a value runs code of the program. */
export interface LeafHooks {
  readonly kind: typeof Ast.SyntaxKind;
  readonly checker: Sync.Checker;
  readonly facts: TypeFacts;
  skipOuter(node: Ast.Node): Ast.Node;
  typeAt(node: Ast.Node): Sync.Type;
  listItemTypes(type: Sync.Type): Sync.Type[];
  awaitRuns(expression: Ast.Node): boolean;
  awaitTypeRuns(awaited: Sync.Type): boolean;
  iterationLeaves(expression: Ast.Node): 'leaves' | 'opaque';
  coercionRuns(expression: Ast.Node): boolean;
}

/** Methods of built-in lists that return a new list (`with` and `map` are followed further, see `copyOf`). */
const LIST_COPIES = new Set(['filter', 'slice', 'concat', 'flat', 'flatMap', 'toSorted', 'toReversed', 'toSpliced', 'keys', 'values', 'entries']);
/** Methods of a list that return a new list of items (of it, or of what a callback returns). */
export const NEW_LISTS = new Set(['filter', 'slice', 'concat', 'flat', 'map', 'flatMap', 'toSorted', 'toReversed', 'toSpliced', 'with']);
/** `Object.<name>(x)` that returns a new object or list. */
const OBJECT_COPIES = new Set(['values', 'keys', 'fromEntries', 'getOwnPropertyNames', 'getOwnPropertyDescriptors', 'groupBy', 'create']);
/** `Object.<name>(x, ...)` that returns `x`. */
export const RETURNS_TARGET = new Set(['assign', 'seal', 'freeze', 'preventExtensions', 'defineProperty', 'defineProperties', 'setPrototypeOf']);
/** Built-in methods that return the object they are called on. */
export const RETURNS_RECEIVER = new Set(['sort', 'reverse', 'fill', 'copyWithin', 'set', 'add']);
/** Methods of `Map` and `Set` that change what `size` reads. */
export const COLLECTION_MUTATORS = new Set(['set', 'add', 'delete', 'clear']);
/** Methods that put values into a list or collection (see `withFills`). */
export const FILLERS = new Set(['push', 'unshift', 'splice', 'fill', 'set', 'add']);
/** A filler called on a name (`list.push(`, `m.get(key)!.push(`): the name. */
export const FILLER_CALLS = /([\w$]+)\s*[!?]?\s*\.\s*(?:push|unshift|splice|fill|set|add)\s*\(/g;
/** Methods of a list or collection whose result holds the same items (see `takenOut`). */
export const SAME_ITEMS = new Set(['values', 'entries', 'slice', 'sort', 'reverse', 'toSorted', 'toReversed', 'concat', 'flat', 'filter']);
/** Methods that hand each item to their callback's first parameter, or return one of them. */
export const ITEM_CALLBACKS = new Set(['forEach', 'map', 'flatMap', 'filter', 'find', 'findLast', 'findIndex', 'findLastIndex', 'some', 'every']);
export const ONE_ITEM = new Set(['at', 'pop', 'shift', 'find', 'findLast']);

/** Calls that change their first argument. */
export const OBJECT_MUTATORS = new Set(['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf']);
export const REFLECT_MUTATORS = new Set(['set', 'defineProperty', 'deleteProperty', 'setPrototypeOf']);
/**
 * Members every plain object has that hand it, a member or its keys back (`row.valueOf()`, `row.hasOwnProperty('text')`):
 * a use of a row through them reads it (see `functionReadsRow`).
 */
export const ROW_MEMBERS = new Set(['valueOf', 'toJSON', 'hasOwnProperty', 'propertyIsEnumerable', 'isPrototypeOf', 'constructor', '__proto__',
  '__lookupGetter__', '__lookupSetter__']);
/**
 * Built-ins of the language that take what they are handed as a value: they convert it to a primitive (running at most
 * its `valueOf`, `toString` or `Symbol.toPrimitive`, no field of a row) and give back a primitive or a `Date`, so nothing
 * of it reaches the code after them (`String(v)`, `new Date(v)`, `Math.round(v)`; see `functionReadsRow`).
 * Not `JSON.stringify`, which reads every member.
 */
const VALUE_BUILTINS = new Set([
  'String', 'Number', 'BigInt', 'Boolean', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'Date', 'Date.UTC', 'Number.parseInt', 'Number.parseFloat',
  'encodeURIComponent', 'encodeURI', 'decodeURIComponent', 'decodeURI',
]);
/** Whether a callee written `name` or `owner.name` is one of `VALUE_BUILTINS` or a function of `Math`. */
export const takesAsValue = (owner: string | undefined, name: string): boolean =>
  owner === 'Math' || VALUE_BUILTINS.has(owner ? `${owner}.${name}` : name);
/** The declaration files of the language's own library (`lib.es5.d.ts`, `lib.dom.d.ts`), on either checker. */
export const isLanguageLibPath = (path: string): boolean => /(^|\/)lib\.[\w.]*\.d\.ts$/.test(path);
/** Array methods that change the array they are called on. */
/** Methods a conversion to a primitive may run. */
export const COERCION_METHODS = new Set(['valueOf', 'toString', 'toJSON', 'toLocaleString']);
/** Built-ins that iterate their first argument (see `builtinLeaves`). */
const ITERATING_BUILTINS = new Set([
  'Array.from', 'Array.fromAsync', 'Object.fromEntries', 'Object.groupBy', 'Map.groupBy', 'Set', 'Map', 'WeakSet', 'WeakMap',
  'Promise.all', 'Promise.allSettled', 'Promise.race', 'Promise.any', 'Iterator.from',
]);
/** Built-ins that convert their arguments to primitives (and `Math.*`). */
const COERCING_BUILTINS = new Set([
  'String', 'Number', 'BigInt', 'Symbol', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'Date', 'Date.UTC', 'JSON.stringify',
  'encodeURIComponent', 'encodeURI', 'decodeURIComponent', 'decodeURI', 'Number.parseInt', 'Number.parseFloat', 'String.raw',
]);
/** What reads a `Map` and does not change it (see `mapValues`). */
export const MAP_READS = new Set(['get', 'has', 'size', 'keys', 'values', 'entries', 'forEach']);
export const ARRAY_MUTATORS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);
/** Array methods that do not change the array they are called on (see `unreadUse`). */
export const ARRAY_READS = new Set(['map', 'flatMap', 'forEach', 'some', 'every', 'reduce', 'reduceRight', 'find', 'findLast', 'findIndex', 'findLastIndex',
  'filter', 'includes', 'indexOf', 'lastIndexOf', 'join', 'keys', 'values', 'entries', 'at', 'slice', 'concat', 'flat', 'toSorted', 'toReversed',
  'toSpliced', 'with', 'toString', 'toLocaleString']);
/** Array methods whose result holds items of the array they are called on. */
export const ITEM_RESULTS = new Set(['find', 'findLast', 'filter', 'values', 'entries', 'at', 'slice', 'concat', 'flat', 'toSorted', 'toReversed', 'toSpliced', 'with']);
/** Built-ins that resolve their argument, or each element of it, as `await` does: a thenable's `then` runs. */
const RESOLVING_BUILTINS = new Set(['Promise.resolve', 'Promise.all', 'Promise.allSettled', 'Promise.race', 'Promise.any']);
/** Array methods whose result is elements of the list they are called on, or a list of them. */
export const ELEMENT_KEEPERS = new Set(['filter', 'slice', 'toSorted', 'toReversed', 'sort', 'reverse', 'find', 'findLast', 'at']);
/** Array methods that call the function they are passed right away, with the elements. */
export const ARRAY_CALLBACKS = new Set([
  'every', 'filter', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap', 'forEach', 'map', 'reduce', 'reduceRight', 'some', 'sort', 'toSorted',
]);

/**
 * Declarations in libraries and declaration files: code the compiler cannot see into. A file TactiQL's own packages
 * publish, reached as source (`paths` to the runtime's `src`), is one: the package's code, as its declarations are.
 */
export const isExternalPath = (path: string): boolean => path.includes('/node_modules/') || /\.d\.[cm]?ts$/.test(path) || isOwnPackagePath(path);

/** Whether a callee is declared in the project's own code: not a built-in, a package's, or one nothing declares. */
export function declaredInProject(symbol: Sync.Symbol | undefined): boolean {
  const handle = symbol && (symbol.valueDeclaration ?? symbol.declarations[0]);
  return !!handle && !isExternalPath(handle.path);
}

/** A package's file: under `node_modules`, or published by one of TactiQL's own packages (see `isOwnPackagePath`). */
export const isPackagePath = (path: string): boolean => path.includes('/node_modules/') || isOwnPackagePath(path);

/**
 * What a built-in of the language runs of what it is handed: the iterator of an
 * iterable (`Array.from(it)`, `new Set(it)`, `Promise.all(it)`, `Object.fromEntries(it)`,
 * see `iterationLeaves`), or a conversion to a primitive (`String(v)`, `Math.max(v)`,
 * `JSON.stringify(v)`, see `coercionRuns`). Any other built-in runs nothing of the program's.
 */
export function builtinLeaves(callee: Ast.Node, args: readonly Ast.Node[], hooks: LeafHooks): 'leaves' | 'opaque' {
  const k = hooks.kind;
  const node = hooks.skipOuter(callee);
  const name = node.kind === k.Identifier ? (node as Ast.Identifier).text
    : node.kind === k.PropertyAccessExpression ? (node as Ast.PropertyAccessExpression).name.text : undefined;
  const owner = node.kind === k.PropertyAccessExpression ? hooks.skipOuter((node as Ast.PropertyAccessExpression).expression) : undefined;
  const ownerName = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
  const qualified = ownerName ? `${ownerName}.${name}` : name;
  if (qualified === undefined) return 'leaves';
  const values = args.map((arg) => (arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg));
  // Every listener of the event runs, wherever it was added.
  if (name === 'dispatchEvent') return 'opaque';
  if (RESOLVING_BUILTINS.has(qualified)) {
    const first = values[0] && hooks.skipOuter(values[0]);
    const resolved = !first ? [] : qualified === 'Promise.resolve' ? [first]
      : first.kind === k.ArrayLiteralExpression ? (first as Ast.ArrayLiteralExpression).elements.map((element) => element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element)
      : [];
    if (resolved.some((value) => hooks.awaitRuns(value))) return 'opaque';
    if (first && qualified !== 'Promise.resolve' && first.kind !== k.ArrayLiteralExpression && hooks.facts.isList(hooks.checker.getNonNullableType(hooks.typeAt(first)))) {
      const [element] = hooks.listItemTypes(hooks.checker.getNonNullableType(hooks.typeAt(first)));
      if (element && hooks.awaitTypeRuns(element)) return 'opaque';
    }
  }
  if (ITERATING_BUILTINS.has(qualified)) {
    const first = values[0];
    return first && hooks.iterationLeaves(first) === 'opaque' ? 'opaque' : 'leaves';
  }
  if (COERCING_BUILTINS.has(qualified) || ownerName === 'Math') {
    return values.some((value) => hooks.coercionRuns(value)) ? 'opaque' : 'leaves';
  }
  return 'leaves';
}

/**
 * A built-in that returns a new object or list: `deep` copies everything in it
 * (`structuredClone`, `JSON.parse`); `entries` makes each `[key, value]` pair new too;
 * `with` puts the value given at its index; `map` holds what its callback returns;
 * `assign` returns its target; any other makes only the container.
 */
export function copyOf(call: Ast.CallExpression, hooks: CopyHooks):
  | { kind: 'deep' | 'entries' | 'container' | 'assign' }
  | { kind: 'with'; index: string | undefined; value: Ast.Node | undefined }
  | { kind: 'map'; callback: FnNode | undefined }
  | undefined {
  const k = hooks.kind;
  const target = hooks.calleeTarget(call.expression);
  if (!target) return undefined;
  const handle = target.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
  if (handle && !isExternalPath(handle.path)) return undefined;
  const name = target.text;
  if (!target.receiver) return name === 'structuredClone' ? { kind: 'deep' } : undefined;
  const owner = target.receiver.kind === k.Identifier ? (target.receiver as Ast.Identifier).text : undefined;
  if (owner === 'JSON') return name === 'parse' ? { kind: 'deep' } : undefined;
  if (owner === 'Object') {
    if (name === 'entries') return { kind: 'entries' };
    if (name === 'assign') return call.arguments[0] ? { kind: 'assign' } : undefined;
    return OBJECT_COPIES.has(name) ? { kind: 'container' } : undefined;
  }
  if (owner === 'Array') return name === 'from' || name === 'of' ? { kind: 'container' } : undefined;
  if (owner === 'Map') return name === 'groupBy' ? { kind: 'container' } : undefined;
  if (hooks.mayBeList(target.receiver)) {
    if (name === 'with') return { kind: 'with', index: call.arguments[0] && hooks.literalKey(call.arguments[0]), value: call.arguments[1] };
    if (name === 'map') {
      const callback = call.arguments[0] && hooks.skipOuter(call.arguments[0]);
      return { kind: 'map', callback: callback && hooks.isFunctionLiteral(callback) ? callback as FnNode : undefined };
    }
    if (LIST_COPIES.has(name)) return { kind: 'container' };
  }
  if (name === 'split' && hooks.typeAt(target.receiver).flags & hooks.host.backend.sync.TypeFlags.StringLike) return { kind: 'container' };
  return undefined;
}
