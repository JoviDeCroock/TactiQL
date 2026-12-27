/**
 * What the analysis of a module hands the compiler, the linker and `tactiql why`: the result
 * types other modules read.
 */
import type { Ast } from '../checker/backend.ts';
import type { Argument, OperationIR, RootIR, SelectionSet } from '../ir.ts';
import type { FnNode } from './analysis-types.ts';
import type { Lazy } from '../checker/text-reads.ts';

/** A place in a function's parameters that receives schema data, i.e. a fragment. */
export interface Slot {
  /** Parameter index. */
  readonly index: number;
  /** Property path inside the parameter; empty when the parameter itself is the data. */
  readonly path: readonly string[];
  readonly fragment: string;
  readonly on: string;
}

/** A function that owns fragments: callers spread them where they pass data in. */
export interface Entry {
  readonly file: string;
  readonly name: string;
  readonly slots: readonly Slot[];
}

export interface Edit {
  start: number;
  end: number;
  text: string;
}

/** The keys a site passes for a component's reads (see `KeyPlan` in link.ts): constants of JSX elements, and the functions that take them. */
export interface KeySites {
  readonly constants: ReadonlyMap<number, ReadonlyMap<string, string>>;
  /** By fragment: the keys of its reads that go through the hidden prop, and the elements it passes the prop on at. */
  readonly takers: ReadonlyMap<string, { readonly keys: ReadonlySet<string>; readonly forwards: readonly number[] }>;
}

/** What `keyRewrites` hands `rewrites()`: edits of parameters and elements, and the reads that look their keys up (by node). */
export interface KeyRewrites {
  readonly edits: readonly Edit[];
  readonly lookups: ReadonlyMap<string, string>;
}

/**
 * A member some module of the project writes under a name: a class's method or field
 * (`holder` the class), an object literal's (`holder` the literal), or an assignment
 * `x.name = value` (`holder` the object written to).
 */
export interface Member {
  member: Ast.Node;
  holder: Ast.Node;
  value?: Ast.Node;
  isStatic?: boolean;
  /**
   * Whether this is a write onto an object a binding makes that never leaves it (`const r = new Base(); r.render = f`):
   * no other value sees it. Asked only of the candidates of a call (see `memberImplementations`), answered once.
   */
  local?: Lazy<boolean>;
  /** For a write the index took from a call by how it is spelled (`Object.assign(r, ...)`): whether it is the built-in's. */
  builtin?: Lazy<boolean>;
  /** A dynamic write to an object allocated by Object.create, even if it escapes. */
  created?: Lazy<boolean>;
}

/** The props `cloneElement()` may set on an element: under these names, or under any name (`any`: the call that may). */
export interface ClonedProps {
  readonly names: ReadonlySet<string>;
  readonly any?: Ast.Node | undefined;
  /** The first call that sets each name, for messages. */
  readonly at: ReadonlyMap<string, Ast.Node>;
}

/** Where an element goes once it is written, but for the DOM and React (see `ModuleAnalysis.elementReach`). */
export interface ElementReach {
  /** The files that declare the packages' components it is given to. */
  readonly files: readonly string[];
  /** It may go to code the compiler does not follow it to. */
  readonly unseen: boolean;
}

/** The functions callers bind to a callback parameter, as far as the compiler can find them. */
export interface Binders {
  readonly fns: readonly FnNode[];
  /** The chain of components passing the callback on is longer than the compiler follows. */
  readonly overflow: boolean;
  /** Something passed for it that may be a function the compiler does not find (see `Passed`). */
  readonly unknown?: Ast.Node | undefined;
  /** A value typed any passed for it (see `Passed.untyped`). */
  readonly untyped?: Ast.Node | undefined;
}

/**
 * What is passed for a callback parameter at one call: functions, and parameters of the
 * caller passed on. `unknown`: a value passed that may be another function, which the
 * compiler does not find.
 */
export interface Passed {
  fns: FnNode[];
  params: { fn: FnNode; index: number; path: readonly string[] }[];
  unknown?: Ast.Node | undefined;
  /** Every such value, `unknown` first (`flag ? made() : madeOther()`: both branches). */
  unknowns?: Ast.Node[] | undefined;
  /**
   * A value typed any passed there (`<Show Read={passAny(A)} />`), which `callbacksPassed` does not count as unknown: a
   * call of it is refused where it is passed (`bindCallbacks`), a component rendered by it is not (see `spreadTagged`).
   */
  untyped?: Ast.Node | undefined;
  /** Those of `fns` found by the shape of what holds them alone, with the member they were found at (see `writtenFor`). */
  shaped?: { fn: FnNode; at: Member }[] | undefined;
}

/** A direct call of a function that returns data of its own query, in another module or this one. */
export interface Consumer {
  readonly file: string;
  /** Name of the caller's consumer fragments, before the member path (see `consumerName`). */
  readonly base: string;
  /** Where in its module the call or the context read is (its `pos`). */
  readonly start?: number;
}

/** A field read on the way from a parameter's data down to what a function returns. */
export interface ReturnStep {
  readonly name: string;
  readonly key: string;
  /** Constants only: arguments that depend on the function's parameters make it opaque. */
  readonly args: readonly Argument[];
  /** Concrete types the field is read on, narrowed by `__typename` checks. */
  readonly on: readonly string[];
}

/**
 * Where schema data a function returns comes from, so that callers can read from
 * their own data: one of its parameter slots some fields down (`return todo.author`),
 * an object of such things (`return { todos, viewer }`), or somewhere callers cannot
 * follow.
 */
export type Returned =
  | {
      readonly kind: 'slot';
      readonly index: number;
      readonly path: readonly string[];
      readonly steps: readonly ReturnStep[];
      /** The fields a copy of it writes itself (`{ ...run, status: run.other }`, see `Target.over`). */
      readonly over?: readonly string[] | undefined;
      /** It may be what an earlier call passed, kept by a render hook (`useMemo(() => todo, [])`, see `Target.late`). */
      readonly late?: true | undefined;
    }
  /** An object literal, or a list of them (`todos.map((todo) => ({ todo }))`) read like the pages of a feed. */
  | {
      readonly kind: 'object';
      readonly members: ReadonlyMap<string, readonly Returned[]>;
      readonly list?: true | undefined;
      /** The parameter, or what is below it, spread into the object (`({ ...props, wide: true })`): its other members are what the call passes there. */
      readonly from?: { readonly index: number; readonly path: readonly string[]; readonly late?: true | undefined } | undefined;
    }
  /**
   * Data of the function's own operation (a query, a mutation, a subscription): each
   * caller reads it through a consumer fragment.
   */
  | {
      readonly kind: 'query';
      readonly on: string;
      /** The whole of what `startQuery(definition, arg)` returned, which `refetch()` takes. */
      readonly whole?: true | undefined;
      /**
       * One of several types no GraphQL type covers at the same place (`on ? closeIssue() :
       * reopenIssue()`): each has a consumer fragment of its own, named with its type.
       */
      readonly split?: true | undefined;
    }
  /** A function it makes (`return (text) => mutation.addTodo({ text })`): what calling it returns. */
  | { readonly kind: 'function'; readonly returns: readonly Returned[] }
  /**
   * `open`: an object, for what is spread into it that the compiler cannot follow. `data`: schema data of a function around
   * it (`() => todos[0]` in a component given `todos`).
   */
  | { readonly kind: 'opaque'; readonly why: string; readonly lost?: Lost | undefined; readonly open?: true | undefined; readonly data?: true | undefined };

/**
 * Where tracing schema data stops: the expression whose value the compiler can no
 * longer follow although what is inside it is traced (`page.slice(0, 3)` in a hook,
 * `sortBy(todos)`), and why, for TACTIQL1001 to point at it.
 */
export interface Lost {
  readonly file: string;
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** A library call, a project function, a cast, a computed key, or a value that comes from elsewhere. */
  readonly cause: 'library' | 'array' | 'function' | 'cast' | 'key' | 'value';
  /** The name of the callee for a call. */
  readonly callee?: string | undefined;
}

/** A module-level `const` holding `api.live(definition, arg)` (see `ModuleAnalysis.liveOf`). */
export interface LiveQuery {
  readonly declaration: Ast.VariableDeclaration;
  /** The const's name. */
  readonly name: string;
  /** The definition's callback. */
  readonly fn: Ast.ArrowFunction | Ast.FunctionExpression;
  /** The definition's name, which its readers' fragments say they read from. */
  readonly definition: string;
  /** A feed definition's: its data is `pages`, a list of what the page function returns. */
  readonly feed?: boolean;
}

/**
 * A module-level context made with `createContext()` whose value holds schema data: what
 * its readers read is added to the query of every provider (see `contextFragment`).
 */
export interface DataContext {
  readonly declaration: Ast.VariableDeclaration;
  readonly name: string;
  /** Where the value holds schema data, as a summary of what a function returns. */
  readonly shape: readonly Returned[];
}

/**
 * Whether running a function may call code the compiler cannot see into (see
 * `ModuleAnalysis.runsOpaque`). `pending`: functions still being answered, or the depth
 * limit, whose unfinished answer this one used: it is not kept.
 */
export interface OpaqueRun {
  readonly opaque: boolean;
  readonly pending?: ReadonlySet<string>;
  /**
   * The parameters whose objects the function (or what it calls) hands to a library
   * function, which may change them: its callers check what they pass there against what
   * a guard reads, as they check a library call of their own (see `followedOpaque`).
   */
  readonly handed?: ReadonlySet<number>;
}

/**
 * What `tactiql print --fields` and `why` say of a read or a spread's place: the function it is
 * in, and the guards around it the query may not keep (see `ModuleAnalysis.readContext`).
 */
export interface GuardContext {
  function: string | undefined;
  /** `exit`: the condition of an early return before the read (`if (!order || order.lines.length === 0) return ...`). */
  guards: { start: number; end: number; text: string; why: string; positive: boolean; argument?: true; exit?: true }[];
}

/** A `startQuery(todo)` of a module: the operation it starts, the function it is in, the fragments of the object. */
export interface KeyedQuery {
  readonly operation: OperationIR;
  readonly component: string;
  readonly text: string;
  readonly fragments: readonly string[];
  /** The key fields it asks by (`id`), read off the object in `fragments`. */
  readonly keys: readonly string[];
}

/** Where the fields of one read ended up, or which hop could not be followed: for `tactiql why`. */
/**
 * Data made in the code (a test fixture) passed where a fragment is expected: it selects
 * nothing. A plain object cannot answer the compiled read of a field with arguments
 * (`todo.comments_253c1bf9`); `mock()` can. The compiler checks the fragment once linked.
 */
/**
 * A fragment spread at a JSX site inside `<Later>`: a part of the response (`@defer`). The compiled
 * `<Later>` is handed, for each, the objects the part arrives on (`$parts`, see `laterParts`).
 */
export interface LaterSite {
  /** The `<Later>` element: its range, and where its attributes end. */
  readonly later: { readonly start: number; readonly end: number; readonly attributes: number };
  /** The `@defer(label:)`: `<Function>_<Component>`, `_2`, `_3` for further sites of the pair in one function. */
  readonly label: string;
  /** The fragment spread there, and the module that defines it. */
  readonly fragment: string;
  readonly file: string;
  /** The JSX element that spreads it, and the expression it gives the fragment. */
  readonly element: { readonly start: number; readonly end: number };
  readonly value: { readonly start: number; readonly end: number };
  /**
   * What `$parts` gives as `of` (a range of this module, evaluated where `<Later>` is) and the
   * path from it to the objects (`*`: every item); or why it cannot be written there.
   */
  readonly of: { readonly start: number; readonly end: number; readonly path: readonly string[] } | { readonly reason: string };
}

export interface FixtureSite {
  start: number;
  end: number;
  /** The fragment of the parameter it is passed to, and the module that defines it. */
  fragment: string;
  file: string;
  /** The schema type it stands for. */
  on: string;
  /** The component or function it is passed to. */
  callee: string;
  /** Made by `mock()`, which answers such reads. */
  mock: boolean;
}

/** What an argument expression becomes (`tactiql why` on it): a variable of an operation, or a literal. */
export interface ArgumentSite {
  start: number;
  end: number;
  root: { kind: 'operation' | 'fragment'; name: string };
  /** Where it is written: the argument, then the input fields down to it (`filter.done`). */
  argument: string;
  /** The variable it is sent as, and the expression computing it where the query starts. */
  variable?: { name: string; type: string; expr: string };
  /** The literal it is printed as, when it is a constant. */
  literal?: string;
  /**
   * A value of a fragment that every operation computes for itself where its query starts
   * (a module-level const or signal, a context): the fragment's variable and the expression.
   */
  ambient?: { name: string; type: string; expr: string };
}

export interface ReadProvenance {
  /** Range of the read: a property access or a destructured binding. */
  start: number;
  end: number;
  /** Start of the name the read is written with (`name` in `user.name`). */
  at: number;
  /** End of the argument list when the read is called (`avatar({ size: 48 })`): positions in it mean this read. */
  callEnd: number | undefined;
  /** The field read here; undefined when the expression only hands data to a structural type. */
  field: string | undefined;
  /**
   * Each selection set a field was added to, under which response key. `structural`
   * lands are fields a structural type the data is passed to selects, not the read itself.
   */
  lands: { root: RootIR; set: SelectionSet; key: string; field: string; structural?: boolean }[];
  /** The expression whose source the compiler lost, when the read is untraceable. */
  untraced?: {
    start: number;
    end: number;
    text: string;
    /** Where the compiler lost the data, when that is an expression inside or before it (see `Lost`). */
    lost?: { file: string; start: number; end: number; text: string };
  } | undefined;
}

/**
 * A field a structural type selects where schema data is passed to it, keyed by the
 * declarations of the type's property: `why` inside the callee, where the read is
 * of a plain object type, finds the call sites through them.
 */
export interface StructuralSelection {
  /** `path:index` of each declaration of the property (see `declarationKeys`). */
  declarations: readonly string[];
  /** The expression passed: the call site. */
  start: number;
  end: number;
  field: string;
  root: RootIR;
  set: SelectionSet;
  key: string;
}

/** A call on a line that is not a read of schema data, for `tactiql why` (see `callsIn`). */
export interface LineCall {
  start: number;
  end: number;
  /** Where its name starts. */
  at: number;
  text: string;
  /** An array method, a function of the project, or code outside it. */
  kind: 'array' | 'function' | 'library';
  /** Whether schema data goes in or comes out. */
  data: boolean;
  /** Whether the compiler follows the schema data it returns. */
  traced: boolean;
  /** What it does with schema data, in a sentence. */
  note: string;
}
