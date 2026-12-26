/**
 * A second oracle for generated and matrix programs that shares nothing with the compiler's analysis: it runs a
 * program's own source (types stripped, JSX compiled, nothing of the compiler's output) against data that records
 * every field read, with where it was read, and judges each read against the documents the compiler gave the module.
 *
 * - The data is every field of the schema: lists of two, nullable fields non-null, each scalar a value of its own, an
 *   interface or union as one member per variant (`variant`, so a program runs once per member it can see).
 * - The API is the generated module's shape (`$Field<T, Args>`: a field with arguments is the value and a call of it),
 *   built from the schema, never from the compiler's analysis.
 * - The expressions the compiler put a TACTIQL1xxx error on (and their related places) are written around
 *   (`instrument`), so the run knows each value that passes one, and what it gives on (`passed`).
 * - A read is judged (`judge`): selected by a document of the module; or the value passed an error's expression
 *   (`passed`); or the read is inside one (`tight`); or only near one (`element`: on the line of a JSX element the run
 *   created), which is too loose to judge and is counted as unjudged; or none of these, a soundness failure, also in a
 *   module with some other error.
 */
import { readFileSync } from 'node:fs';
import { createRequire, SourceMap } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';
import {
  getNamedType,
  getNullableType,
  isAbstractType,
  isEnumType,
  isListType,
  isObjectType,
  isScalarType,
  Kind,
  parse,
  type FragmentDefinitionNode,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from 'graphql';

const repository = fileURLToPath(new URL('../../../', import.meta.url));
// React and the JSX compiler come from the packages that depend on them (the compiler does not).
const fromRuntime = createRequire(join(repository, 'packages', 'runtime', 'package.json'));
const fromUnplugin = createRequire(join(repository, 'packages', 'unplugin', 'package.json'));

/** A place in a module's own source, 1-based. */
export interface Place {
  file: string;
  line: number;
  column: number;
}

/** One read of a field at run time. */
export interface Read {
  /** `query`, `mutation`, `again:Todo` (what `startQuery(todo)` returns), or `prop:todo` (data handed to the program). */
  root: string;
  /** Each field read on the way, with the object type it was read on. */
  path: { type: string; field: string }[];
  /** Read by enumerating the object (a spread, `Object.keys`, `JSON.stringify`), not by its name. */
  whole: boolean;
  /** The calls of the program's modules on the stack at the read, innermost first (the read itself first). */
  stack: Place[];
  /**
   * The value was read after it passed through an expression the compiler put an error on (`passed`), or while a
   * function that passed through one ran.
   */
  passed: boolean;
}

export const pathKey = (read: Pick<Read, 'root' | 'path'>) =>
  `${read.root}/${read.path.map((step) => `${step.type}.${step.field}`).join('/')}`;

interface CallSite {
  getFileName(): string | undefined | null;
  getLineNumber(): number | null;
  getColumnNumber(): number | null;
}

/** The modules a run loaded, by the file name their code runs under, with the map back to their own source. */
const loaded = new Map<
  string,
  { file: string; map: SourceMap; back: (line: number, column: number) => { line: number; column: number } }
>();

function original(name: string, line: number | null, column: number | null): Place | undefined {
  const module = loaded.get(name);
  if (!module || line === null || column === null) return undefined;
  const entry = module.map.findEntry(line - 1, column - 1) as { originalLine?: number; originalColumn?: number };
  if (entry.originalLine === undefined) return undefined;
  return { file: module.file, ...module.back(entry.originalLine + 1, entry.originalColumn! + 1) };
}

/** The program's own calls on the stack here, innermost first. */
function programStack(): Place[] {
  const saved = { prepare: Error.prepareStackTrace, limit: Error.stackTraceLimit };
  Error.prepareStackTrace = (_error, sites) => sites;
  Error.stackTraceLimit = 80;
  const sites = new Error().stack as unknown as CallSite[];
  Error.prepareStackTrace = saved.prepare;
  Error.stackTraceLimit = saved.limit;
  const stack: Place[] = [];
  for (const site of sites) {
    const name = site.getFileName();
    if (!name || !loaded.has(name)) continue;
    const place = original(name, site.getLineNumber(), site.getColumnNumber());
    if (!place) continue;
    stack.push(place);
  }
  return stack;
}

/**
 * How a run's data stands for a response (all optional; without them every field is there, each scalar a new value):
 * - `selected`: whether the documents of the run select a field at a path. Enumerating the data, or freezing it, sees
 *   only those below the first three levels (the schema is cyclic, and a package that walks or freezes the data whole,
 *   recharts' store, would not end); in a `strict` run, only those at any level.
 * - `strict`: a field not `selected` is missing (undefined), as in a real response; reading it is recorded all the same.
 * - `stable`: a scalar's value is its path's, the same in every run, so that two runs' renders can be compared.
 */
export interface RecorderOptions {
  selected?: (root: string, path: Read['path']) => boolean;
  strict?: boolean;
  stable?: boolean;
}

/** Data that records every field read: one per run of a program. */
export class Recorder {
  readonly reads: Read[] = [];
  /** Where the run created JSX elements, innermost program frame first (see `element` in `judge`). */
  readonly elements: Place[] = [];
  private next = 1;
  readonly schema: GraphQLSchema;
  readonly variant: number;
  readonly options: RecorderOptions;

  constructor(schema: GraphQLSchema, variant: number, options: RecorderOptions = {}) {
    this.schema = schema;
    this.variant = variant;
    this.options = options;
  }

  private record(root: string, path: Read['path'], whole: boolean): void {
    this.reads.push({ root, path, whole, stack: programStack(), passed: passing > 0 });
  }

  /** A scalar of its own: no read can hide behind a value another read gave (`stable`: one of its address's). */
  private scalar(type: GraphQLOutputType, field: string, address: string): unknown {
    const named = getNamedType(type);
    let n = 7;
    if (this.options.stable) for (const char of address) n = (n * 31 + char.charCodeAt(0)) % 100003;
    else n = this.next++;
    if (isEnumType(named)) return named.getValues()[n % named.getValues().length]!.value;
    if (isScalarType(named)) {
      if (named.name === 'Int') return n;
      if (named.name === 'Float') return n + 0.5;
      if (named.name === 'Boolean') return n % 2 === 0;
      if (named.name === 'ID') return `id${n}`;
      return `${field}#${n}`;
    }
    return undefined;
  }

  /** The value of a field of the given output type at `path`: a list of two, an object, or a scalar. */
  private valueOf(
    type: GraphQLOutputType,
    root: string,
    path: Read['path'],
    field: string,
    index = 0,
    address = '',
  ): unknown {
    const nullable = getNullableType(type) as GraphQLOutputType;
    if (isListType(nullable))
      return [0, 1].map((at) =>
        this.valueOf(nullable.ofType as GraphQLOutputType, root, path, field, at, `${address}[${at}]`),
      );
    const named = getNamedType(nullable);
    if (isObjectType(named)) return this.object(named, root, path, address);
    if (isAbstractType(named)) {
      const members = this.schema.getPossibleTypes(named);
      return this.object(members[(this.variant + index) % members.length]!, root, path, address);
    }
    return this.scalar(nullable, field, `${root}/${address}`);
  }

  /** An object of `type` whose every field read is recorded under `root` and `path`. */
  object(type: GraphQLObjectType | string, root: string, path: Read['path'] = [], address = ''): object {
    const object = typeof type === 'string' ? (this.schema.getType(type) as GraphQLObjectType) : type;
    const fields = object.getFields();
    const values = new Map<string, unknown>();
    const recorder = this;
    const { selected, strict } = this.options;
    let enumerating = 0;
    const held = (key: string) => !selected || selected(root, [...path, { type: object.name, field: key }]);
    // What enumerating and freezing see (see `RecorderOptions`).
    const listed = (key: string) => !selected || (!strict && path.length < 3) || held(key);
    const valueAt = (key: string, at: Read['path']) => {
      if (!values.has(key)) {
        const field = fields[key]!;
        const value = recorder.valueOf(field.type, root, at, key, 0, `${address}.${key}`);
        values.set(key, field.args.length ? callable(value) : value);
      }
      return values.get(key);
    };
    const target: Record<string, unknown> = {};
    const proxy: object = new Proxy(target, {
      get(_target, key) {
        if (typeof key !== 'string') return undefined;
        if (key === '__typename') return object.name;
        const field = fields[key];
        if (!field) return undefined;
        const at = [...path, { type: object.name, field: key }];
        // A field the documents do not select is missing, as in a response.
        if (strict && !held(key)) {
          recorder.record(root, at, false);
          return undefined;
        }
        const listing = enumerating > 0;
        if (listing) enumerating--;
        // Listed by enumerating this object, or a copy of it (see `copyOf`).
        const whole = listing || copyListing > 0;
        recorder.record(root, at, whole);
        return valueAt(key, at);
      },
      has(_target, key) {
        return typeof key === 'string' && (key === '__typename' || (key in fields && listed(key)));
      },
      // A package that freezes the data (recharts' store): an object of each listed field's value, which reads nothing.
      preventExtensions(frozen) {
        if (!Object.isExtensible(frozen)) return true;
        frozen.__typename = object.name;
        for (const [key, field] of Object.entries(fields)) {
          if (!listed(key)) continue;
          // (The schema is cyclic: below three levels a frozen object's object fields are null.)
          const leaf = isScalarType(getNamedType(field.type)) || isEnumType(getNamedType(field.type));
          frozen[key] =
            !leaf && path.length >= 3 && !values.has(key)
              ? null
              : valueAt(key, [...path, { type: object.name, field: key }]);
        }
        return Reflect.preventExtensions(frozen);
      },
      defineProperty(frozen, key, descriptor) {
        return Object.isExtensible(frozen) ? true : Reflect.defineProperty(frozen, key, descriptor);
      },
      ownKeys(frozen) {
        if (!Object.isExtensible(frozen)) return Reflect.ownKeys(frozen);
        const own = Object.keys(fields).filter(listed);
        enumerating = own.length;
        return ['__typename', ...own];
      },
      getOwnPropertyDescriptor(frozen, key) {
        if (!Object.isExtensible(frozen)) return Reflect.getOwnPropertyDescriptor(frozen, key);
        if (typeof key !== 'string' || (key !== '__typename' && (!(key in fields) || !listed(key)))) return undefined;
        // The value is read by the [[Get]] that follows (a spread, `Object.values`), which records it.
        return { configurable: true, enumerable: true, writable: false, value: undefined };
      },
    });
    proxies.set(proxy, { type: object.name, recorder: this });
    return proxy;
  }

  /** What the generated module exports, recording into this run. */
  api(): Record<string, unknown> {
    const query = this.schema.getQueryType()!;
    const mutation = this.schema.getMutationType();
    const recorder = this;
    return {
      startQuery(again?: object) {
        if (again === undefined) return recorder.object(query, 'query');
        // `startQuery(todo)` asks for the object again by its key: a new object of its type.
        const known = proxies.get(again);
        if (!known) throw new Error('oracle: startQuery() given something that is not schema data');
        // Asking again reads the object's key (`id`; a type's own `keys` in the config are not modelled).
        if ((recorder.schema.getType(known.type) as GraphQLObjectType).getFields().id)
          void (again as Record<string, unknown>).id;
        const object = recorder.object(known.type, `again:${known.type}`);
        // An object whose key passed a mark gives that mark on to what is read again by it.
        return isView.has(again) ? passed(object) : object;
      },
      startMutation() {
        if (!mutation) throw new Error('oracle: the schema has no mutations');
        const fields = mutation.getFields();
        return new Proxy(
          {},
          {
            get(_target, key) {
              if (typeof key !== 'string' || !fields[key]) return undefined;
              return () =>
                Promise.resolve(
                  recorder.valueOf(fields[key]!.type, 'mutation', [{ type: mutation.name, field: key }], key),
                );
            },
          },
        );
      },
      startSubscription() {
        throw new Error('oracle: subscriptions are not run');
      },
      startPages() {
        throw new Error('oracle: pages are not run');
      },
      Later({ children }: { children?: unknown }) {
        return children;
      },
      // Names the generated module does not export (`noExport` cells): a function of unknown behaviour.
      qaPassOn: unknown,
      qaKeep: unknown,
    };
  }
}

const proxies = new WeakMap<object, { type: string; recorder: Recorder }>();

/** Above zero while a value that passed through a diagnosed expression is read, or a function that did runs. */
let passing = 0;
const views = new WeakMap<object, object>();
const isView = new WeakSet<object>();
/** The object each view is of. */
const viewed = new WeakMap<object, object>();
const elementTypes = new Set([Symbol.for('react.transitional.element'), Symbol.for('react.element')]);

/**
 * What a diagnosed expression gives, seen as having passed it: the same value, through which every read is `passed`,
 * as is what it gives on (a field's object, a call's result, an element's component) and every read while it runs (a
 * function). Instances of classes other than arrays (a `Map`, a `Date`) pass as they are: their methods need the
 * object itself.
 */
function passed(value: unknown): unknown {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
  const object = value as object;
  if (isView.has(object)) return object;
  const known = views.get(object);
  if (known) return known;
  if (object instanceof Promise) return object.then(passed);
  const prototype = Object.getPrototypeOf(object) as unknown;
  if (
    typeof object === 'object' &&
    !proxies.has(object) &&
    !Array.isArray(object) &&
    prototype !== Object.prototype &&
    prototype !== null
  )
    return object;
  if (typeof object === 'object' && elementTypes.has((object as { $$typeof?: symbol }).$$typeof!)) {
    const element = object as { type: unknown; key: string | null; props: Record<string, unknown> };
    return React.createElement(
      passed(element.type) as never,
      (element.key === null ? element.props : { ...element.props, key: element.key }) as never,
    );
  }
  const during = <T>(run: () => T): T => {
    passing++;
    try {
      return run();
    } finally {
      passing--;
    }
  };
  const view = new Proxy(object, {
    get(target, key) {
      const value = during(() => Reflect.get(target, key));
      // A property that cannot change must read as itself.
      const own = Reflect.getOwnPropertyDescriptor(target, key);
      return own && !own.configurable && !own.writable ? value : passed(value);
    },
    apply: (target, self, args) =>
      passed(during(() => Reflect.apply(target as (...args: unknown[]) => unknown, self, args))),
    construct: (target, args, newTarget) =>
      passed(during(() => Reflect.construct(target as new (...args: unknown[]) => object, args, newTarget))) as object,
  });
  views.set(object, view);
  isView.add(view);
  viewed.set(view, object);
  const data = proxies.get(object);
  if (data) proxies.set(view, data);
  return view;
}

/**
 * `$Field<T, Args>`: a field with arguments is its value and a call that gives the value. The arguments are not
 * judged yet.
 */
function callable(value: unknown): unknown {
  const target = function field() {
    return value;
  };
  return new Proxy(target, {
    apply: () => value,
    get(_target, key) {
      if (value === null || value === undefined) return undefined;
      const own = Reflect.get(Object(value), key, value);
      return typeof own === 'function' && !proxies.has(own) ? own.bind(value) : own;
    },
    has: (_target, key) => value !== null && typeof value === 'object' && key in value,
    ownKeys: () => (value !== null && typeof value === 'object' ? Reflect.ownKeys(value) : []),
    getOwnPropertyDescriptor: (_target, key) =>
      value !== null && typeof value === 'object' ? Reflect.getOwnPropertyDescriptor(value, key) : undefined,
  });
}

/*
 * Copies of the data (`{ ...todo }`, `{ ...todo, extra: 1 }`, the rest of `const { id, ...rest } = todo`,
 * `Object.assign({}, todo)`, `structuredClone(todo)`, the props of `<Show {...todo} />`). Copied as the engine copies, the
 * spread would read every field there, and what the copy is read for later (`copy.text` in the component it is handed to)
 * would be a plain value no one records. So a copy is lazy: the spread reads nothing, and each field of the copy that came
 * from the data reads it when the copy's field is read, with the stack of that read. A field written over
 * (`{ ...todo, text: draft }`) is the copy's own. Enumerating the copy (`Object.keys`, `for…in`, `JSON.stringify`, a spread
 * into a plain object) reads each field it lists there, as a whole read, as enumerating the data does.
 * `instrument` writes the program's spreads and rests to `__lazy`, `__copy` and `__rest`; `Object.assign` and
 * `structuredClone` are the module's own (`load`).
 */

/** A field of a copy that comes from `source` and is not read yet. */
class Pending {
  readonly source: object;
  readonly key: string | symbol;
  constructor(source: object, key: string | symbol) {
    this.source = source;
    this.key = key;
  }
}
/** A copy's own fields, by the copy. */
const copyStores = new WeakMap<object, object>();
/** Above 0 while a copy is enumerated: what it reads of the data is a whole read. */
let copyListing = 0;

const settle = (value: unknown): unknown => (value instanceof Pending ? Reflect.get(value.source, value.key) : value);

/** The keys a spread of `source` copies, without reading anything. */
function copiedKeys(of: object): (string | symbol)[] {
  // (A view of the data or of a copy, after an error's expression, copies what it is of.)
  let source = of;
  while (viewed.has(source)) source = viewed.get(source)!;
  const data = proxies.get(source);
  if (data)
    return ['__typename', ...Object.keys((data.recorder.schema.getType(data.type) as GraphQLObjectType).getFields())];
  const store = copyStores.get(source);
  if (store) return Reflect.ownKeys(store);
  return Reflect.ownKeys(source).filter((key) => Reflect.getOwnPropertyDescriptor(source, key)?.enumerable);
}

/** What a spread of `source` copies: each field as a `Pending` of it. */
function lazyOf(source: unknown): unknown {
  if (source === null || typeof source !== 'object') return source;
  if (Array.isArray(source)) return source;
  return new Proxy(
    {},
    {
      get: (_target, key) => new Pending(source, key),
      ownKeys: () => copiedKeys(source),
      getOwnPropertyDescriptor: (_target, key) =>
        copiedKeys(source).includes(key)
          ? { configurable: true, enumerable: true, writable: true, value: undefined }
          : undefined,
    },
  );
}

/** The source of a destructuring with a rest: the names it reads are read, the rest is copied lazily. */
function restOf(source: unknown): unknown {
  if (source === null || typeof source !== 'object') return source;
  let listed = false;
  return new Proxy(
    {},
    {
      get: (_target, key) => (listed ? new Pending(source, key) : Reflect.get(source, key)),
      ownKeys: () => {
        listed = true;
        return copiedKeys(source);
      },
      getOwnPropertyDescriptor: (_target, key) =>
        copiedKeys(source).includes(key)
          ? { configurable: true, enumerable: true, writable: true, value: undefined }
          : undefined,
    },
  );
}

/** An object whose fields may be `Pending`, as a copy that reads each of them when it is read. */
function copyOf(store: unknown): unknown {
  if (store === null || typeof store !== 'object' || copyStores.has(store)) return store;
  const copy = new Proxy(
    {},
    {
      get: (_target, key) => settle(Reflect.get(store, key)),
      set: (_target, key, value) => Reflect.set(store, key, value),
      has: (_target, key) => Reflect.has(store, key),
      deleteProperty: (_target, key) => Reflect.deleteProperty(store, key),
      ownKeys: () => Reflect.ownKeys(store),
      getOwnPropertyDescriptor(_target, key) {
        const own = Reflect.getOwnPropertyDescriptor(store, key);
        if (!own) return undefined;
        if (own.value instanceof Pending) {
          // Listed: read here, as a whole read, and kept.
          copyListing++;
          try {
            own.value = settle(own.value);
          } finally {
            copyListing--;
          }
          Reflect.set(store, key, own.value);
        }
        return { ...own, configurable: true };
      },
      defineProperty: (_target, key, descriptor) => Reflect.defineProperty(store, key, descriptor),
      getPrototypeOf: () => Reflect.getPrototypeOf(store),
    },
  );
  copyStores.set(copy, store);
  return copy;
}

const hasPending = (object: object) => Object.values(object).some((value) => value instanceof Pending);

/** `Object` in the program: `Object.assign` copies lazily, and gives the copy. */
const programObject = new Proxy(Object, {
  get: (target, key) =>
    key === 'assign'
      ? (into: object, ...sources: unknown[]) => copyOf(Object.assign(into, ...sources.map(lazyOf)))
      : Reflect.get(target, key),
});

/** `structuredClone` in the program: a lazy copy of each object (data in it stays the data, whose reads are recorded). */
function programClone(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(programClone);
  return copyOf({ ...(lazyOf(value) as object) });
}

/** A component given props with fields not read yet (`<Show {...todo} />`) is given them as a copy. */
const lazyProps = new WeakMap<(...args: unknown[]) => unknown, (...args: unknown[]) => unknown>();
function withLazyProps(type: (...args: unknown[]) => unknown): (...args: unknown[]) => unknown {
  let wrapped = lazyProps.get(type);
  if (!wrapped) {
    wrapped = function (this: unknown, props: unknown, ...rest: unknown[]) {
      return type.call(this, copyOf({ ...(props as object) }), ...rest);
    };
    lazyProps.set(type, wrapped);
  }
  return wrapped;
}

/** A package's module, or what one of its functions makes from nothing: each member a function of unknown behaviour. */
const packageStub: Record<string, unknown> = new Proxy(
  {},
  { get: (_target, key) => (key === 'then' ? undefined : unknown) },
);

/**
 * A function of unknown behaviour (typed any, not resolved, not exported, a package without types): it gives back what
 * it is given (a single function of no parameters it calls, as a hook or `useMemo` would), and calls each callback it is
 * given that takes parameters with the value it was given (`keep(todo, (t) => ...)`). A function called with `new`
 * gives back the value too.
 */
function unknown(this: unknown, ...args: unknown[]): unknown {
  // Given nothing (a factory, `createColumnHelper()`): something whose members are functions of unknown behaviour too.
  if (!args.length) return packageStub;
  // Only arrows are called: a `function` (a component handed on, `memo(A)`) is a value, not a callback.
  const arrow = (arg: unknown): arg is (...args: unknown[]) => unknown =>
    typeof arg === 'function' && !('prototype' in arg) && !proxies.has(arg);
  const value = args.find((arg) => typeof arg !== 'function');
  if (value !== undefined) for (const arg of args) if (arrow(arg) && arg.length > 0) arg(value);
  const [first] = args;
  if (args.length === 1 && arrow(first) && first.length === 0) return first();
  return first;
}

/** What a module imports that is not another module of the program. */
export interface Imports {
  graphql: Record<string, unknown>;
}

const React = fromRuntime('react') as typeof import('react');
const { transformSync: transform, parseSync } = fromUnplugin('rolldown/experimental') as {
  transformSync(name: string, code: string, options: object): { code: string; map: object; errors: unknown[] };
  parseSync(name: string, code: string): { program: AstNode; errors: unknown[] };
};
interface AstNode {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

/**
 * A module of the program, compiled from its own text (types stripped, JSX as `createElement`) and run, its imports
 * given: `../graphql` the recording API, `react` React, a module of unknown behaviour a stub, another module of the
 * program loaded the same way. Its lines and columns map back to its source (`loaded`).
 */
export class ProgramLoader {
  private modules = new Map<string, Record<string, unknown>>();
  private count = 0;
  private readonly api: () => Record<string, unknown>;
  private readonly elements: () => Place[];
  private readonly marked: (file: string) => readonly Marked[];

  /** `marked` gives the expressions of a module the compiler put an error on, which the run sees values pass. */
  constructor(
    api: () => Record<string, unknown>,
    elements: () => Place[],
    marked: (file: string) => readonly Marked[] = () => [],
  ) {
    this.api = api;
    this.elements = elements;
    this.marked = marked;
  }

  load(file: string): Record<string, unknown> {
    const known = this.modules.get(file);
    if (known) return known;
    const { result, back, tags } = instrument(file, readFileSync(file, 'utf8'), this.marked(file));
    const names: string[] = [];
    // Each rewrite keeps the columns of what follows it on its line, so the source map still holds.
    const code = result.code
      .replace(/^import\s+(.+?)\s+from\s+"([^"]+)";?$/gm, (_all, what: string, from: string) => {
        const named = /\{([^}]*)\}/.exec(what)?.[1];
        const namespace = /\*\s+as\s+(\w+)/.exec(what)?.[1];
        const fallback = /^(\w+)/.exec(what)?.[1];
        const parts: string[] = [];
        if (named !== undefined)
          parts.push(
            `const { ${named
              .split(',')
              .map((one) => one.trim())
              .filter(Boolean)
              .map((one) => one.replace(/\s+as\s+/, ': '))
              .join(', ')} } = __import(${JSON.stringify(from)});`,
          );
        if (namespace) parts.push(`const ${namespace} = __import(${JSON.stringify(from)});`);
        else if (fallback && fallback !== 'type')
          parts.push(`const ${fallback} = __import(${JSON.stringify(from)}).default;`);
        return parts.join(' ');
      })
      .replace(
        /^export (?=(?:async\s+)?function\s+(\w+)|const\s+(\w+)|class\s+(\w+))/gm,
        (_all, fn?: string, value?: string, cls?: string) => {
          names.push((fn ?? value ?? cls)!);
          return '       ';
        },
      )
      .replace(/^export default /gm, () => {
        names.push('default:__dflt');
        return 'const __dflt = ';
      })
      .replace(/\bimport\(/g, '__dynamic(')
      .replace(/\bReact\.createElement\(/g, '__h                (');
    const exported = names.map((name) => (name.startsWith('default:') ? `default: __dflt` : name)).join(', ');
    const name = `${file}#oracle${this.count++}`;
    loaded.set(name, { file, map: new SourceMap(result.map as ConstructorParameters<typeof SourceMap>[0]), back });
    const run = runInThisContext(
      `(function (__import, __dynamic, __h, React, __passed, __lazy, __copy, __rest, Object, structuredClone) {\n${code}\nreturn { ${exported} };\n})`,
      { filename: name, lineOffset: -1 },
    ) as (
      imports: (from: string) => unknown,
      dynamic: (from: string) => Promise<unknown>,
      h: unknown,
      react: unknown,
      seen: unknown,
      ...copies: unknown[]
    ) => Record<string, unknown>;
    const module = run(
      (from) => this.resolve(file, from),
      async (from) => this.resolve(file, from),
      (type: unknown, props: unknown, ...children: unknown[]) => {
        const at = programStack()[0];
        if (at) this.elements().push(at);
        // A marked tag name (`<Read`): the component passes the mark.
        const tag = at && at.file === file && tags.has(`${at.line}:${at.column}`);
        // Props spread from the data (`<Show {...todo} />`): a function component reads them as a copy; anything else
        // (a DOM element, `memo()`) reads them all where it is made.
        if (props !== null && typeof props === 'object' && hasPending(props)) {
          if (
            typeof type === 'function' &&
            !(type.prototype as { isReactComponent?: unknown } | undefined)?.isReactComponent
          )
            type = withLazyProps(type as (...args: unknown[]) => unknown);
          else
            props = Object.fromEntries(
              Object.entries(props).map(([key, value]) => {
                copyListing++;
                try {
                  return [key, settle(value)];
                } finally {
                  copyListing--;
                }
              }),
            );
        }
        return React.createElement((tag ? passed(type) : type) as never, props as never, ...(children as never[]));
      },
      React,
      passed,
      lazyOf,
      copyOf,
      restOf,
      programObject,
      programClone,
    );
    this.modules.set(file, module);
    return module;
  }

  private resolve(file: string, from: string): unknown {
    if (from.endsWith('/graphql') || from === 'graphql') return this.api();
    if (from === 'react') return React;
    if (from.startsWith('.')) {
      const base = join(file, '..', from);
      for (const extension of ['.tsx', '.ts']) {
        try {
          readFileSync(base + extension);
          return this.load(base + extension);
        } catch {
          // Not this one.
        }
      }
    }
    // A module that does not resolve, or a package declared without types: functions of unknown behaviour.
    return packageStub;
  }
}

/** An expression of a module the compiler put an error on: UTF-16 offsets into its text, as diagnostics give them. */
export interface Marked {
  start: number;
  end: number;
}

type Transformed = ReturnType<typeof transform>;

function compiles(file: string, text: string): Transformed | undefined {
  try {
    const result = transform(file, text, { sourcemap: true, jsx: { runtime: 'classic' } });
    return result.errors.length ? undefined : result;
  } catch {
    return undefined;
  }
}

/** Text written into a module at `at`: the start (`open`) or end of something `width` long, or a prefix (width 0). */
interface Insert {
  at: number;
  text: string;
  width: number;
  open: boolean;
}

/** Where several start or end at one place, ends first, the inner one first; starts the outer one first. */
const inOrder = (a: Insert, b: Insert) =>
  a.at - b.at || Number(a.open) - Number(b.open) || (a.open ? b.width - a.width : a.width - b.width);

/**
 * The program's copies, written lazily (see `copyOf`): an object literal with a spread `{ ...x, a }` as
 * `__copy({ ...__lazy(x), a })`, a JSX spread `{...x}` as `{...__lazy(x)}`, and `const { id, ...rest } = x;` as
 * `const { id, ...__r_rest } = __rest(x);; const rest = __copy(__r_rest);`. A rest in a parameter is copied as the
 * engine copies (read whole there).
 */
function copySites(file: string, text: string): Insert[] {
  const inserts: Insert[] = [];
  const around = (node: AstNode, before: string, after: string) => {
    inserts.push(
      { at: node.start, text: before, width: node.end - node.start, open: true },
      { at: node.end, text: after, width: node.end - node.start, open: false },
    );
  };
  const visit = (node: AstNode, parent: AstNode | undefined) => {
    if (
      node.type === 'ObjectExpression' &&
      (node.properties as AstNode[]).some((property) => property.type === 'SpreadElement')
    ) {
      around(node, '__copy(', ')');
      for (const property of node.properties as AstNode[])
        if (property.type === 'SpreadElement') around(property.argument as AstNode, '__lazy(', ')');
    }
    if (node.type === 'JSXSpreadAttribute') around(node.argument as AstNode, '__lazy(', ')');
    if (
      node.type === 'VariableDeclaration' &&
      !parent?.type.startsWith('For') &&
      (node.declarations as AstNode[]).length === 1
    ) {
      const [declaration] = node.declarations as AstNode[];
      const pattern = declaration!.id as AstNode;
      const rest = pattern.type === 'ObjectPattern' ? (pattern.properties as AstNode[]).at(-1) : undefined;
      const name =
        rest?.type === 'RestElement' && (rest.argument as AstNode).type === 'Identifier'
          ? (rest.argument as AstNode & { name: string }).name
          : undefined;
      if (name && declaration!.init) {
        around(declaration!.init as AstNode, '__rest(', ')');
        inserts.push({ at: (rest!.argument as AstNode).start, text: '__r_', width: 0, open: true });
        inserts.push({
          at: node.end,
          text: `; ${node.kind as string} ${name} = __copy(__r_${name});`,
          width: 0,
          open: false,
        });
      }
    }
    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value]) {
        if (child && typeof child === 'object' && typeof (child as AstNode).type === 'string')
          visit(child as AstNode, node);
      }
    }
  };
  visit(parseSync(file, text).program, undefined);
  return inserts;
}

/**
 * A module's text compiled with each marked expression `e` written `(__passed(e))`, where that still compiles (a mark
 * on a declared name or a type does not), its copies written lazily (`copySites`), and the way from a place in that text
 * back to the module's own.
 */
function instrument(file: string, text: string, marked: readonly Marked[]) {
  const copies = copySites(file, text);
  const open = '(__passed(';
  const close = '))';
  const writes = (kept: readonly Marked[]) => {
    // A mark on the same expression as a copy is outside it (`(__passed(__copy(...)))`).
    const inserts = [
      ...copies,
      ...kept.flatMap((mark): Insert[] => [
        { at: mark.start, text: open, width: mark.end - mark.start + 0.5, open: true },
        { at: mark.end, text: close, width: mark.end - mark.start + 0.5, open: false },
      ]),
    ].sort(inOrder);
    let out = '';
    let from = 0;
    for (const insert of inserts) {
      out += text.slice(from, insert.at) + insert.text;
      from = insert.at;
    }
    return { out: out + text.slice(from), inserts };
  };
  const plain = compiles(file, writes([]).out);
  if (!plain) throw new Error(`oracle: ${file} does not compile`);
  // Marks that nest or are apart, widest first; one that crosses a kept one is left out.
  const kept: Marked[] = [];
  let result = plain;
  // A marked method that is called (`f.call(...)`) is marked on its object, so the call keeps its `this`.
  const callee = (mark: Marked): Marked => {
    const member = /\??\.\s*[\w$]+\s*$/.exec(text.slice(mark.start, mark.end));
    return member && /^\s*(\?\.)?\(/.test(text.slice(mark.end))
      ? { start: mark.start, end: mark.end - member[0].length }
      : mark;
  };
  const sorted = [...marked]
    .map(callee)
    .filter((mark) => mark.end > mark.start)
    .sort((a, b) => a.start - b.start || b.end - a.end);
  for (const mark of sorted) {
    if (
      kept.some(
        (other) =>
          (other.start === mark.start && other.end === mark.end) ||
          (mark.start < other.start && mark.end > other.start && mark.end < other.end) ||
          (other.start < mark.start && mark.start < other.end && other.end < mark.end),
      )
    )
      continue;
    const tried = compiles(file, writes([...kept, mark]).out);
    if (!tried) continue;
    kept.push(mark);
    result = tried;
  }
  const { out, inserts } = writes(kept);
  const starts = (of: string) => [0, ...[...of.matchAll(/\n/g)].map((match) => match.index + 1)];
  const outStarts = starts(out);
  const textStarts = starts(text);
  const back = (line: number, column: number) => {
    let offset = (outStarts[line - 1] ?? 0) + column - 1;
    // Each insert before the place moves it; a place inside an insert is where the insert stands.
    let shift = 0;
    for (const insert of inserts) {
      const at = insert.at + shift;
      if (offset < at) break;
      if (offset < at + insert.text.length) {
        offset = at + insert.text.length;
      }
      shift += insert.text.length;
    }
    offset -= shift;
    let index = textStarts.length - 1;
    while (index > 0 && textStarts[index]! > offset) index--;
    return { line: index + 1, column: offset - textStarts[index]! + 1 };
  };
  // Marks on a JSX tag name cannot be written around; the element made at their `<` passes them (`load`).
  const tags = new Set<string>();
  for (const mark of marked) {
    const before = /<\s*$/.exec(text.slice(0, mark.start));
    if (!before) continue;
    const at = before.index;
    let index = textStarts.length - 1;
    while (index > 0 && textStarts[index]! > at) index--;
    tags.add(`${index + 1}:${at - textStarts[index]! + 1}`);
  }
  return { result, back, tags };
}

/** A React tree rendered to HTML, waiting for what it loads (`lazy()`). */
export async function render(element: unknown): Promise<string> {
  const { prerender } = fromRuntime('react-dom/static') as {
    prerender(element: unknown): Promise<{ prelude: ReadableStream }>;
  };
  const { prelude } = await prerender(element);
  return new Response(prelude).text();
}

export const createElement = React.createElement;

/** A document's operations and fragments, parsed once. */
export function documentsOf(documents: readonly string[]) {
  const operations: OperationDefinitionNode[] = [];
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const text of documents) {
    for (const definition of parse(text).definitions) {
      if (definition.kind === Kind.OPERATION_DEFINITION) operations.push(definition);
      else if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
    }
  }
  return { operations, fragments };
}

/**
 * Whether the documents select the read's path: each field by its name on its type, under any alias and arguments,
 * through inline fragments and spreads whose type the object is. `__typename` is always selected. Undefined for a
 * root this oracle does not judge (data handed to the program, `prop:`).
 */
export function selects(
  schema: GraphQLSchema,
  documents: ReturnType<typeof documentsOf>,
  read: Read,
): boolean | undefined {
  const { operations, fragments } = documents;
  const fits = (condition: string | undefined, type: string) => {
    if (!condition || condition === type) return true;
    const named = schema.getType(condition);
    const object = schema.getType(type);
    return !!named && isAbstractType(named) && isObjectType(object) && schema.isSubType(named, object);
  };
  /** The selection sets of the fields named `field` that the sets select on `type`; undefined when none does. */
  const step = (sets: readonly SelectionSetNode[], type: string, field: string): SelectionSetNode[] | undefined => {
    let found = false;
    const out: SelectionSetNode[] = [];
    const visit = (set: SelectionSetNode, seen: Set<string>) => {
      for (const selection of set.selections) {
        if (selection.kind === Kind.FIELD) {
          if (selection.name.value !== field) continue;
          found = true;
          if (selection.selectionSet) out.push(selection.selectionSet);
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
          if (fits(selection.typeCondition?.name.value, type)) visit(selection.selectionSet, seen);
        } else {
          const fragment = fragments.get(selection.name.value);
          if (fragment && !seen.has(fragment.name.value) && fits(fragment.typeCondition.name.value, type))
            visit(fragment.selectionSet, new Set([...seen, fragment.name.value]));
        }
      }
    };
    for (const set of sets) visit(set, new Set());
    return found ? out : undefined;
  };
  let sets: SelectionSetNode[];
  if (read.root === 'query' || read.root === 'mutation') {
    sets = operations
      .filter((operation) => operation.operation === read.root)
      .map((operation) => operation.selectionSet);
  } else if (read.root.startsWith('again:')) {
    // What `startQuery(object)` gives: any query's root field of a type the object is.
    const type = read.root.slice('again:'.length);
    const query = schema.getQueryType()!;
    sets = operations
      .filter((operation) => operation.operation === 'query')
      .flatMap((operation) =>
        Object.values(query.getFields()).flatMap((field) => {
          const named = getNamedType(field.type);
          return named.name === type || (isAbstractType(named) && fits(named.name, type))
            ? (step([operation.selectionSet], query.name, field.name) ?? [])
            : [];
        }),
      );
  } else {
    return undefined;
  }
  for (const { type, field } of read.path) {
    if (field === '__typename') return true;
    const next = step(sets, type, field);
    if (!next) return false;
    sets = next;
  }
  return true;
}

/** A diagnostic's place (or one of its related places) as the judge needs it: where it starts and ends, 1-based. */
export interface Said {
  code: string;
  file: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

/** The places of an error, its own and its related ones, in `text`, the module it is in. */
export function saidOf(
  error: {
    code: string;
    file: string;
    start: number;
    end: number;
    related?: readonly { file: string; start: number; end: number }[] | undefined;
  },
  textOf: (file: string) => string,
): Said[] {
  return [error, ...(error.related ?? [])].map((place) => {
    const text = textOf(place.file);
    const at = (offset: number) => {
      const before = text.slice(0, offset).split('\n');
      return { line: before.length, column: before.at(-1)!.length + 1 };
    };
    const start = at(place.start);
    const end = at(place.end);
    return {
      code: error.code,
      file: place.file,
      line: start.line,
      column: start.column,
      endLine: end.line,
      endColumn: end.column,
    };
  });
}

export type Verdict = 'selected' | 'passed' | 'tight' | 'element' | 'unselected' | 'unjudged-root';

/**
 * One read's verdict: `selected`; its value passed an error's expression (`passed`); the read, or a call on its stack, is
 * inside an error's range (`tight`); an error is only on the line of a JSX element the run created (`element`), too loose
 * to judge; or `unselected`, a soundness failure whatever else the module says: an error earlier in the same function
 * excuses nothing. Reads of data handed to the program (`prop:`) are not judged (`unjudged-root`).
 */
export function judge(
  read: Read,
  selected: boolean | undefined,
  errors: readonly Said[],
  elements: readonly Place[],
): Verdict {
  if (selected === undefined) return 'unjudged-root';
  if (selected) return 'selected';
  if (read.passed) return 'passed';
  const before = (a: { line: number; column: number }, b: { line: number; column: number }) =>
    a.line < b.line || (a.line === b.line && a.column <= b.column);
  const inside = (place: Place) =>
    errors.some(
      (error) =>
        error.file === place.file &&
        before(error, place) &&
        before(place, { line: error.endLine, column: error.endColumn }),
    );
  if (read.stack.some(inside)) return 'tight';
  const on = (place: Place) => errors.some((error) => error.file === place.file && error.line === place.line);
  return elements.some(on) ? 'element' : 'unselected';
}
