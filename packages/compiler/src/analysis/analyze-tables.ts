/**
 * The analysis's constant tables: the names compiled code binds, the built-ins and hooks it
 * knows by name, the runtime's paths, its depth limits and its shared empty values. Moved from
 * analyze.ts unchanged; analyze.ts imports them back.
 */
import type { KeyRewrites } from './analysis-results.ts';
import { CONNECT, DEFINE_PAGES, DEFINE_QUERY, START_MUTATION, START_PAGES, START_QUERY, START_SUBSCRIPTION } from '../schema/codegen.ts';
import type { PropertyNames } from '../checker/facts.ts';
import type { PassedValues, SlotDefault } from '../ir.ts';
import type { Target, Throwing, Value } from './analysis-types.ts';

/**
 * The names compiled code introduces, before `ModuleAnalysis.binding` makes them unique
 * in the module: the runtime's `verifyArguments` in development builds, and the
 * variable that holds the receiver of a checked read (see `verifyEdit`), and the copy of
 * `this` an ad-hoc query's read is handed (see `copiedThis`).
 */
export const VERIFY_BINDING = '$tactiqlVerify';
/** What compiled development code calls the runtime's `verifyHeld` with (see `heldEdits`). */
export const HELD_BINDING = '$tactiqlHeld';
/** What compiled development code tells the runtime's guard the app's own optional members with (see `collectOwnFields`). */
export const OWN_BINDING = '$tactiqlOwnFields';
/** The binding a component takes the hidden prop with the keys of its site in (see `keyParameter`). */
export const KEYS_BINDING = '$tactiqlKeys';
/** The runtime's `again` and `isTemporaryKey`, which `startQuery(todo)` compiles to (see `buildKeyedPath`). */
export const AGAIN_BINDING = '$tactiqlAgain';
export const IS_TEMPORARY_BINDING = '$tactiqlIsTemporaryKey';

export const NO_KEYS: KeyRewrites = { edits: [], lookups: new Map() };

export const RECEIVER_BINDING = '$tactiqlReceiver';
export const THIS_BINDING = '$tactiqlThis';

/** The member path segment for what a returned function returns when it is called. */
export const CALLED = '()';
/** The member path segment for properties a returned object has under keys the compiler cannot name (`{ [key]: todo }`). */
export const COMPUTED = '[]';

/** The parameter path segment for any element of a list (`props.columns[i].cell`, `columns.map((column) => column.cell)`). */
export const ELEMENT = '[*]';
/** The index name (`membersNamed`) of what sets an object's prototype: `Object.setPrototypeOf(r, P)`, `r.__proto__ = P`. */
export const PROTOTYPE = '__proto__';
/** The index name of a write of a member whose name the compiler cannot tell (`Object.defineProperty(r, key, ...)`). */
export const ANY_MEMBER = '\0any';
/** React's and Preact's function that copies an element with other props: the index name of its calls (`membersNamed`). */
export const CLONE = 'cloneElement';
/** How many calls deep `callbacksIn` follows what a call returns (`make()` returning `inner()` returning a function). */
export const CALLS_DEEP = 8;
/**
 * The most fields a key typed as a union of them may name before it is said (TACTIQL1343): a union written by
 * hand names the two or three fields a column or a sort reads; past five it is most often `keyof` the type.
 */
export const WIDE_KEY = 5;
/** The built-ins that write members onto their first argument (see `builtinMemberWrites`). */
export const BUILTIN_WRITES = new Set(['defineProperty', 'defineProperties', 'assign', 'setPrototypeOf']);
/** The methods of a `Map` or `WeakMap` that take a key and hand nothing of it out (see `privateMap`). */
export const MAP_KEYED = new Set(['get', 'set', 'has', 'delete']);

/** Which parameters of an array method's callback get an element of the list. */
export const ELEMENT_PARAMETERS: Record<string, readonly number[]> = {
  every: [0], filter: [0], find: [0], findIndex: [0], findLast: [0], findLastIndex: [0], flatMap: [0], forEach: [0], map: [0], some: [0],
  sort: [0, 1], toSorted: [0, 1], reduce: [1], reduceRight: [1],
};

/** Methods of a list that make a list of the same elements (or some of them). */
export const SAME_ELEMENTS: ReadonlySet<string> = new Set(['filter', 'slice', 'toSorted', 'toReversed', 'sort', 'reverse', 'concat', 'toSpliced']);

/** Methods of a list that return one of its elements. */
export const PICKED_ELEMENT: ReadonlySet<string> = new Set(['find', 'findLast', 'at']);

/** The members a live query has besides its data signal. */
export const LIVE_MEMBERS: ReadonlySet<string> = new Set(['loading', 'error', 'dispose']);
export const FEED_MEMBERS: ReadonlySet<string> = new Set(['hasMore', 'loading', 'error', 'loadMore', 'retry', 'dispose']);

/** How deep `runsOpaque` follows callees: further, a call counts as one it cannot see into. */
export const OPAQUE_DEPTH = 12;

/** Members a promise has, its own and every object's: reading one off a mutation's promise is no mistake (TACTIQL1350). */
export const PROMISE_OWN_MEMBERS = new Set(['then', 'catch', 'finally', 'constructor', 'toString', 'toLocaleString', 'valueOf', 'hasOwnProperty',
  'isPrototypeOf', 'propertyIsEnumerable', '__proto__', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__']);

/** A property name that is an element of a list. */
export const INDEX_NAME = /^(?:0|[1-9]\d*)$/;
export const NO_NAMES: PropertyNames = { names: new Set() };
/** What changing a list's elements writes: any element, and its length. */
export const LIST_NAMES: PropertyNames = { names: new Set(['length']), index: true };
export const NO_ROOTS: ReadonlySet<string> = new Set();
/** How many components or functions a callback may be passed on through before it is called. */
export const MAX_CALLBACK_HOPS = 8;

/**
 * Built-ins (by name, or method name) that keep a function they are given to call later,
 * after the code around the call has run, or never call it: handing them one changes
 * nothing while a component renders (see `ModuleAnalysis.handsHidden`).
 */
export const LATER_BUILTINS = new Set([
  'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame', 'requestIdleCallback', 'addEventListener',
  'removeEventListener', 'then', 'catch', 'finally', 'defineProperty', 'defineProperties', 'bind', 'MutationObserver',
  'IntersectionObserver', 'ResizeObserver', 'PerformanceObserver', 'FinalizationRegistry', 'Proxy',
]);
/** Hooks that keep the function they are given for after rendering, or never call it (a context is a component type). */
export const LATER_HOOKS = new Set([
  'useEffect', 'useLayoutEffect', 'useInsertionEffect', 'useCallback', 'useImperativeHandle', 'useEffectEvent', 'useActionState',
  'useContext', 'use', 'useRef', 'useDebugValue',
]);
/** The generated module's exports compiled code imports differently (see `importEdits`). */
export const WATCHED_IMPORTS = new Set([DEFINE_QUERY, DEFINE_PAGES, CONNECT]);

export const NO_DEFAULT: SlotDefault = Object.freeze({ kind: 'none' });

export const EMPTY: Value = Object.freeze({ targets: Object.freeze([]) as readonly Target[] });

/** Library hooks whose result is computed from the current render: they pass data through. */
export const RENDER_HOOKS = new Set(['useMemo', 'useCallback', 'useDeferredValue']);
/** The packages whose declarations of `RENDER_HOOKS` are React's and Preact's (see `isRenderHook`), by their package.json's name. */
export const RENDER_HOOK_PACKAGES = new Set(['react', '@types/react', 'preact', 'preact-hooks', 'preact-compat']);
/** React's hooks whose second argument is a list of dependencies. */
export const DEPENDENCY_HOOKS = new Set(['useEffect', 'useLayoutEffect', 'useInsertionEffect', 'useMemo', 'useCallback']);

/** Hooks and functions whose callback runs after rendering, never while it runs. */
export const EFFECT_HOOKS = new Set(['useEffect', 'useLayoutEffect', 'useInsertionEffect', 'useSignalEffect', 'effect']);

/** The classes and interfaces of `@preact/signals-core` whose `value` and `peek()` read a signal. */
export const SIGNAL_TYPES = new Set(['Signal', 'ReadonlySignal', 'Computed']);
export const SIGNAL_MODULE = /^@preact\/signals(?:-core|-react)?$/;
export const SIGNAL_PATH = /\/@preact\/signals(?:-core|-react)?\//;

/** Where `mock()` for tests comes from (see `isMock`). */
export const MOCK_MODULE = /^@tactiql\/runtime\/testing$/;
/** The entries of the generated module that start or define operations: a module that imports one is compiled by them. */
export const OPERATION_ENTRIES: ReadonlySet<string> = new Set([START_QUERY, START_PAGES, START_MUTATION, START_SUBSCRIPTION, DEFINE_QUERY, DEFINE_PAGES, CONNECT]);
/** The module of `mock()` within the runtime's files (installed, or its published `dist` or `src`: see `tactiqlPackageOf`). */
export const MOCK_FILE = /[\\/](?:dist|src)[\\/]testing\.(?:d\.)?ts$/;

/** `why` of a value whose error was reported where it comes from; reads stay quiet. */
export const REPORTED = 'reported';
/** Argument names that cannot name a variable. */
export const RESERVED = new Set(['break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'let', 'static', 'await']);
/** The page parameter in the function compiled code passes to compute a page's variables. */
export const PAGE_PARAM = '$tactiql_param';

/** What a value that is still being resolved contributes to itself: nothing. */
export const CYCLE: Value = Object.freeze({ targets: EMPTY.targets });

export const NOTHING_PASSED: PassedValues = Object.freeze({
  values: new Map(),
  literal: new Set<number>(),
  open: new Set<number>(),
  restFrom: undefined,
});

/** Nothing is known about what is passed: a function handed over by reference. */
export const UNKNOWN_PASSED: PassedValues = Object.freeze({ ...NOTHING_PASSED, restFrom: 0 });

/**
 * The names a package reads its items by where a map of names to keys beside them leaves a key out, or is not given
 * (chart.js's `x`, `y` and `r`; see `recordKeys` in `libraryKeys`): an item type with a field by one of these names that
 * the map does not name may be read there, out of sight, so that is said. Not a table per package: one list, because a
 * field with one of these names is what makes a default read matter, whichever package reads by it.
 */
export const DEFAULT_KEY_NAMES: readonly string[] = ['x', 'y', 'r'];
/**
 * A test's assertion packages, by the package or `declare module` their declarations are in (see `consumedWhole` and
 * `libraryReadsAnything`, where a parameter is typed any or unknown): an assertion compares what is there and asks for
 * nothing more. One that compares the whole value cannot hide a missing field: a field the expected value has and the
 * fetched one lacks fails the assertion out loud, in the test, not the app. Every entry point a test file commonly
 * asserts with, so the rules do not depend on an app's runner. Nothing else goes here: a package that renders,
 * serialises, stores or sends the data is what the rules are for.
 */
export const ASSERTION_PACKAGES: ReadonlySet<string> = new Set([
  'vitest', '@vitest/expect', 'expect', '@jest/expect', '@jest/globals', 'jest', 'chai', 'assert', 'assert/strict', 'node:assert',
  'node:assert/strict',
]);
/** Path segments of `capturedCopy`: a key tested with `in`, and a computed key (an expression). */
export const PRESENCE = '\u0001';
export const COMPUTED_KEY = '\u0000';

/** A call whose returned functions are being found (see `returnedFunctions`). */
export const FOLLOWING = Symbol('following');
export const THROWS: Throwing = { throws: true, low: Infinity };
export const QUIET: Throwing = { throws: false, low: Infinity };
/** A library's iterables whose iterator does not throw (see `codeMayThrow`): what spreads and `for...of` may take as a list. */
/** React's and Preact's own hooks that do not suspend (not `use()`): see `libraryHook`. */
export const HOOKS_THAT_DO_NOT_THROW = new Set(['useState', 'useReducer', 'useRef', 'useMemo', 'useCallback', 'useContext', 'useId', 'useEffect',
  'useLayoutEffect', 'useInsertionEffect', 'useDeferredValue', 'useTransition', 'useSyncExternalStore', 'useImperativeHandle', 'useDebugValue']);
export const HOOK_MODULES = new Set(['react', 'preact/hooks', 'preact/compat']);
/**
 * Built-ins of the language that take `any` or `object` and only compare, keep or convert the reference, or print it
 * (see `libraryReadsAnything`). `String(todo)` gives "[object Object]", which reads no field.
 */
export const QUIET_ANY_CALLEES = new Set([
  'Object.is', 'Array.isArray', 'Object.freeze', 'Object.isFrozen', 'Object.seal', 'Object.isSealed', 'Object.preventExtensions',
  'Object.isExtensible', 'Object.getPrototypeOf', 'String', 'Number', 'Boolean', 'isNaN', 'isFinite', 'alert', 'confirm',
  'queueMicrotask', 'register', 'unregister',
]);
/**
 * The language's global functions that run no code of the program on primitives, so that a call in an argument is
 * computed where the query starts (see `pureCall`): `quiet` cannot throw on a primitive that is not a bigint or a
 * symbol, `throws` may (`BigInt('x')`, `encodeURIComponent('\ud800')`, `decodeURI('%')`).
 */
export const PURE_GLOBALS: ReadonlyMap<string, 'quiet' | 'throws'> = new Map([
  ['Number', 'quiet'], ['String', 'quiet'], ['Boolean', 'quiet'], ['parseInt', 'quiet'], ['parseFloat', 'quiet'], ['isNaN', 'quiet'],
  ['isFinite', 'quiet'], ['BigInt', 'throws'], ['encodeURI', 'throws'], ['encodeURIComponent', 'throws'], ['decodeURI', 'throws'],
  ['decodeURIComponent', 'throws'],
]);
/** `Number`'s functions of `PURE_GLOBALS`' kind (`Math`'s are all but `random`), none of which throws. */
export const PURE_NUMBER_FUNCTIONS: ReadonlySet<string> = new Set(['isNaN', 'isInteger', 'isFinite', 'isSafeInteger', 'parseInt', 'parseFloat']);
/**
 * Methods of a string, number, boolean or bigint that cannot throw on primitive arguments (not a bigint or a symbol);
 * any other method the language declares for them may (`repeat(-1)`, `padStart(2 ** 40)`, `match('(')`, `localeCompare`'s
 * options), and these with arguments too (`toFixed(200)`, `toString(1)`, `toLocaleString('?')`, `normalize('x')`).
 */
export const QUIET_PRIMITIVE_METHODS: ReadonlySet<string> = new Set([
  'at', 'charAt', 'charCodeAt', 'codePointAt', 'concat', 'endsWith', 'includes', 'indexOf', 'lastIndexOf', 'slice', 'substring', 'substr',
  'startsWith', 'toLowerCase', 'toUpperCase', 'trim', 'trimStart', 'trimEnd', 'trimLeft', 'trimRight', 'split', 'replace', 'replaceAll',
  'isWellFormed', 'toWellFormed', 'valueOf',
]);
export const QUIET_WITHOUT_ARGUMENTS: ReadonlySet<string> = new Set([
  'toString', 'toFixed', 'toPrecision', 'toExponential', 'toLocaleString', 'toLocaleLowerCase', 'toLocaleUpperCase', 'normalize',
]);
/** What TACTIQL1351 says of instead (see `checkWholeReads`). */
export const WHOLE_READERS = new Set([
  'JSON.stringify', 'Response.json', 'Reflect.ownKeys', 'Object.keys', 'Object.values', 'Object.entries', 'Object.getOwnPropertyNames',
  'Object.getOwnPropertyDescriptors', 'Object.assign',
]);
export const QUIET_ITERABLES = new Set(['Set', 'ReadonlySet', 'Map', 'ReadonlyMap', 'SetIterator', 'MapIterator', 'ArrayIterator', 'StringIterator', 'NodeList', 'NodeListOf', 'HTMLCollection', 'HTMLCollectionOf', 'URLSearchParams', 'Headers', 'FormData', 'DOMTokenList', 'FileList']);
