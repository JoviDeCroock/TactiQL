/**
 * Linking: resolves the fragments an operation spreads, across modules, into documents.
 *
 * Fragment arguments are settled here rather than in the analysis of each module,
 * because which parameters of a function are fragment arguments depends on the
 * functions it passes them on to, which may live in other modules. Analysis records
 * what every call passes (`SpreadNode.passed`); linking matches that against the
 * arguments each fragment turns out to have.
 *
 * Two documents come out of it. The inline one, which the client sends, compiles
 * fragment arguments away by specializing each fragment per distinct set of argument
 * values. The native one keeps them in the syntax of the fragment arguments RFC, except
 * where GraphQL could not tell that two fragments' arguments agree (`specializeNative`).
 */
import {
  parseType,
  typeFromAST,
  type GraphQLInputType,
  type GraphQLSchema,
} from 'graphql';
import type { DirectiveVariable, OperationDirective } from '../schema/directives.ts';
import type { Code, Fix } from '../diagnostics/diagnostics.ts';
import {
  computedKey,
  constant,
  slotKey,
  walkSelectionSets,
  type Argument,
  type ArgValue,
  type FieldNode,
  type FragmentArgument,
  type FragmentIR,
  type JsLiteral,
  type OperationIR,
  type RootIR,
  type SelectionSet,
  type SpreadNode,
  type VariableDef,
  ambientKey,
} from '../ir.ts';
import type { ClonedNames } from '../project/package-clones.ts';
import { literalToValue, truthy } from '../shared/literal.ts';
import { printArguments, type KeyFragment } from '../shared/print.ts';
import { argumentKey, asComputed, bySite, collectVariables, composed, evaluate, hash, leafArgument, leafText, lookup, MAX_PASSED_THROUGH, sameArgument, substitute, substituteArguments, variable, type Env } from './link-functions.ts';
import type { LazySpread } from './lazy-code.ts';
import { OperationLink } from './operation/operation-link.ts';
import { ReadingCache } from '../checker/text-reads.ts';

export type FragmentArgumentsMode = 'inline' | 'native';

export interface LinkHost {
  readonly schema: GraphQLSchema;
  /** The config's operation directives, checked against the schema: written on every operation of the kinds each is declared for. */
  readonly operationDirectives?: readonly OperationDirective[] | undefined;
  /** The fragment a spread refers to, from the analysis of the module defining it. */
  fragmentOf(spread: SpreadNode): FragmentIR | undefined;
  /** The props the installed packages an element reaches may set on it (see `Compiler.clonedByPackages`). */
  clonedByPackages?(spread: SpreadNode, written: boolean): ClonedNames;
  /** Whether a module is part of the TypeScript project, so the compiler analyzes it. */
  inProject?(file: string): boolean;
  /** Whether the analysis of a module of the project reported an error, which says what it could not make. */
  failed?(file: string): boolean;
  /**
   * A fragment that stands in for one whose reads this operation leaves out (a test
   * module's, see `Compiler.appLinker`): it selects nothing, so its name cannot clash with
   * another fragment's (`Foo.test.tsx` and `Foo.tsx` make the same names).
   */
  leftOut?(fragment: FragmentIR): boolean;
  /** `file:line:column` of an offset, for messages that point at a second place. */
  position(file: string, offset: number): string;
  /** A file as messages name it: from the project's root (its absolute path when absent). */
  relative?(file: string): string;
  /** Fields every selection set of a type selects (`id`), for normalized caches. */
  keyFields?(type: string): readonly string[];
  /** For an interface or union: the inline fragments that select the key fields of each type it can be (see `keyFragmentsOf`). */
  keyFragments?(type: string): readonly KeyFragment[];
  /**
   * The fields without arguments that queries, feeds, definitions and fragments of the
   * project select on a type: what a result that shares them (`sharesResult`) also selects
   * on each object of that type with key fields.
   */
  sharedFields?(type: string): readonly string[];
  /** Whether results of this kind select `sharedFields` (`mutationResults`, `subscriptionResults`), or only what their callers read. */
  sharesResult?(kind: 'mutation' | 'subscription'): boolean;
  /**
   * Every field queries and fragments of the project read on a type: by name, and those with
   * arguments as `name(args)` (`reactors(first: 0)`): what an optimistic value written whole
   * selects below it.
   */
  readsOn?(type: string): readonly string[];
  /** The arguments of a `name(args)` entry of `readsOn`. */
  argumentsRead?(type: string, entry: string): readonly Argument[] | undefined;
  /** The operations and fragments of a module of the project, for the keys of its JSX sites (see `KeyPlan`). */
  rootsOf?(file: string): readonly RootIR[];
  /**
   * Why the function owning a fragment cannot take the hidden prop `$tactiql` that names its
   * response keys (a rest parameter, a props object passed on whole); undefined when it can.
   * Without this, no site gets keys of its own.
   */
  keyParameter?(fragment: FragmentIR, keys: ReadonlySet<string>): KeyRefusal | undefined;
  /** The source text of a range of a module, for help that shows code. */
  textOf?(file: string, start: number, end: number): string;
  /** The function a fragment is the data of (`Chip` for `Keys_Chip_user`), for messages. */
  functionOf?(fragment: FragmentIR): string | undefined;
}

/**
 * Response keys of their own for JSX sites that would otherwise put different arguments
 * under one key of one object: `<Chip user={viewer} size={24} />` next to
 * `<Card user={viewer} size={96} />`, both reading `user.avatar({ size })`, whose key
 * (`avatar_8958ccf1`) is a hash of the field and its arguments as the reader writes them.
 * The first site keeps that key; a later one that would put another value there gets
 * the field under an alias of the same form (`avatar_5f0e11aa: avatar(size: 96)`), and
 * compiled code passes it the renames as a constant in a hidden prop
 * (`$tactiql={{ avatar_8958ccf1: 'avatar_5f0e11aa' }}`), which the child reads its keys
 * through and passes on wherever it passes the argument on. The data stays the
 * response's object.
 *
 * Decided per module, from what each root (operation or fragment) passes in its own
 * terms, so the constant is the same in every operation the root is part of. The alias
 * is a hash of the key and the arguments in the root's terms (and of a fragment root's
 * name when they hold its variables): equal values share it, also across the operations
 * of one element (a feed's page one and its later pages). A site is keyed only when
 * compiled code can pass the prop and the child can take it (`refused` says why not);
 * otherwise the collision stays an error.
 */
/**
 * Why a site cannot read under keys of its own, by cause: each cause has its recipes in the
 * registry's TACTIQL2005 (see `KEY_RECIPES`). `call`: rendered by a call, not by name in JSX;
 * `whole`: the component hands its props on as a whole, or does not take them as one
 * destructured or read object (a rest parameter); `helper`: the read is in a function the value
 * is passed to; `feed`: the field is a feed's page; `insert`: the field is named in
 * `insert.into`; `shared`: the read is of data not only the component's; `readers`: two
 * components read one query's data; `element`: one element passes data whose fields
 * would need two keys.
 */
export type KeyRefusalCause = 'call' | 'whole' | 'helper' | 'feed' | 'insert' | 'shared' | 'readers' | 'element';

export interface KeyRefusal {
  cause: KeyRefusalCause;
  why: string;
}

export interface KeyPlan {
  /** Spreads linked under keys of their own: each key their fields have, and the alias it becomes. */
  readonly keyed: ReadonlyMap<SpreadNode, ReadonlyMap<string, string>>;
  /** The constant each JSX element passes as `$tactiql`, by its offset (see `SpreadNode.elements`). */
  readonly elements: ReadonlyMap<number, ReadonlyMap<string, string>>;
  /** Spreads that would need keys of their own and cannot have them: why. */
  readonly refused: ReadonlyMap<SpreadNode, KeyRefusal>;
  /** For each keyed spread, the site whose value it would have collided with, for notes. */
  readonly against: ReadonlyMap<SpreadNode, { start: number; field: string }>;
}

/**
 * A route of a nested feed whose entity has no key lookup (see `OperationIR.derived`):
 * where an operation selects the feed's page one, and the pages operation that walks the
 * same path to read later pages. `bind` maps the variables of `pages` that the path
 * reads to the operation's own, whose values the request was sent with.
 */
export interface DerivedRoute {
  feed: OperationIR;
  /** Response keys from the operation's root to the entity. */
  path: string[];
  pages: OperationIR;
  bind: Record<string, string>;
}

export interface LinkProblem {
  code: Code;
  message: string;
  /** Where the problem is; the operation itself when absent. */
  at?: { file: string; start: number; end: number } | undefined;
  /** Other places that explain it, such as the first of two conflicting spreads. */
  related?: { file: string; start: number; end: number; message: string }[] | undefined;
  /** How to fix it here, in the terms of the code involved; the registry's recipes otherwise. */
  help?: string | undefined;
  /** A machine fix (see `Diagnostic.fix`). */
  fix?: Fix | undefined;
  /** The registry's recipe for this cause (see `Diagnostic.recipe`). */
  recipe?: string | undefined;
  /** For an invalid document: the parts of it the error is about, to find the code they come from. */
  origins?: DocumentOrigin[] | undefined;
}

/**
 * A part of a generated document a validation error names: a field, by the definition
 * (operation or fragment) it is in and its response path there, or a variable.
 */
export type DocumentOrigin = { definition: string; path: string[] } | { definition: string; variable: string };

export interface LinkResult {
  /** Project field reads used to fill the result of a mutation or subscription. */
  sharedReads?: ReadonlyMap<string, readonly string[]> | undefined;
  /** Plain GraphQL with fragment arguments compiled away: what the client sends. */
  document: string;
  /** The document with fragment arguments in RFC syntax, when configured. */
  native: string | undefined;
  /**
   * The documents as they are sent, where a response key would have two shapes: with keys of their own for those
   * fields, and by each key the one the code reads the field by (see own-names.ts).
   */
  named?: { readonly document: string; readonly native: string | undefined; readonly names: Readonly<Record<string, string>> } | undefined;
  /** Operation variables either document uses, in definition order. */
  variables: VariableDef[];
  /**
   * The variables of the config's operation directives, declared after `variables`: their values
   * come from the client, not from the code that starts the operation.
   */
  directiveVariables?: readonly DirectiveVariable[] | undefined;
  /** Fragments the documents are built from (before specialization), by name. */
  fragments: FragmentIR[];
  /**
   * Modules a spread's fragment was to come from that reported an error and did not make it: the
   * spread is left out (that error is the cause), and the operation depends on them as on the others.
   */
  failedModules: string[];
  /** Fragments whose reads were left out (see `LinkHost.leftOut`), by name and module. */
  leftOut: FragmentIR[];
  /** A query's spreads of components loaded with `lazy()` or `dynamic()` (see lazy-code.ts). */
  lazy: readonly LazySpread[];
  /** Names of the fragments whose selections are merged where they are spread, never printed. */
  merged: string[];
  /**
   * Where each merged fragment's fields landed: the operation, or the fragments as
   * printed (specializations by their printed name), whose selection holds them.
   */
  mergedInto: Map<string, string[]>;
  /**
   * The values each fragment's value arguments take in this operation (by fragment and
   * argument name), for fragments that every spread passes the same values to.
   */
  bindings: Map<string, ReadonlyMap<string, ArgValue | undefined>>;
  /**
   * Each specialization of a fragment with arguments, by printed name: the fragment it
   * was made from and the values its arguments take there. When spreads pass different
   * values, `bindings` has none for the fragment, and these tell them apart.
   */
  specialized: Map<string, { fragment: string; env: ReadonlyMap<string, ArgValue | undefined>; keys?: Readonly<Record<string, string>>; site?: string }>;
  /**
   * Every object type the response can contain, sorted. Caches use them to know which
   * results a mutation may change, even when a list came back empty.
   */
  typenames: string[];
  /**
   * For a mutation or subscription: the objects with key fields its result can hold, by
   * typename, with their key fields and the fields without arguments it selects on them
   * (lists of objects left out). The runtime writes them on the same objects on screen; `objects`: a
   * subscription's fields that hold an object without key fields, which it writes whole (see `eventValues`).
   */
  entities: Record<string, { keys: readonly string[]; fields: readonly string[]; objects?: readonly string[] }> | undefined;
  /** The document with comments on what was selected for the cache or for other queries; when anything was. */
  annotated: string | undefined;
  /**
   * A subscription: what queries read of the objects its event holds that the event cannot
   * bring (`User.avatar`, a field with arguments; a list of objects with key fields; an object without key fields it cannot carry whole; what they
   * read on the members of an interface the event does not narrow to), sorted.
   */
  unbrought?: string[] | undefined;
  /** The routes of nested feeds without a key lookup that the operation selects page one of. */
  routes: DerivedRoute[];
  problems: LinkProblem[];
}

export class Linker {
  readonly host: LinkHost;
  private complete = new ReadingCache<FragmentIR, readonly FragmentArgument[]>();
  private computing = new Set<FragmentIR>();
  /** Fragments that would pass more than `MAX_PASSED_THROUGH` arguments on. */
  readonly overflowing = new Set<FragmentIR>();

  constructor(host: LinkHost) {
    this.host = host;
  }

  inputType(type: string): GraphQLInputType {
    return typeFromAST(this.host.schema, parseType(type)) as GraphQLInputType;
  }

  /**
   * A fragment's arguments: those its own reads use, then one for each slot it passes
   * through to a child's argument (`<Child first={comments} />` makes `comments` an
   * argument of the caller too, bound by whoever calls it).
   */
  argumentsOf(fragment: FragmentIR): readonly FragmentArgument[] {
    if (this.computing.has(fragment) && !this.complete.has(fragment)) return fragment.arguments; // a cycle, reported when linking
    return this.complete.get(fragment, () => {
      this.computing.add(fragment);

      const own = fragment.arguments;
      const args = [...own];
      const keys = new Set(args.map(argumentKey));
      const names = new Set(args.map((arg) => arg.name));
      const valueSlots = new Set(args.flatMap((arg) => (arg.use === 'value' ? [slotKey(arg.slot)] : [])));
      const spreads: SpreadNode[] = [];
      walkSelectionSets(fragment.set, (set) => spreads.push(...bySite(set)));
      for (const spread of spreads) {
        const child = this.host.fragmentOf(spread);
        if (!child) continue;
        for (const original of this.argumentsOf(child)) {
          // A plain value the spread computes from this fragment's slots is computed like one.
          const plain = original.computed ? undefined : lookup(spread, original);
          const arg = original.use === 'value' && plain?.kind === 'computed' ? asComputed(original) : original;
          if (arg.computed) {
            // Computed from slots this fragment passes on: computed from its own slots.
            const passedOn = composed(spread, arg);
            if (!passedOn?.computed) {
              if (!passedOn) continue;
            } else {
              const key = argumentKey({ use: 'value', type: arg.type, slot: passedOn.computed.leaves[0]!.slot, defaults: passedOn.computed.leaves[0]!.defaults, computed: passedOn.computed });
              if (keys.has(key)) continue;
              keys.add(key);
              let name = arg.name;
              for (let suffix = 2; names.has(name); suffix++) name = `${arg.name}_${suffix}`;
              names.add(name);
              const [first] = passedOn.computed.leaves;
              args.push({ name, slot: first!.slot, use: 'value', type: arg.type, default: undefined, defaults: first!.defaults, computed: passedOn.computed });
              continue;
            }
          }
          const passed = arg.computed ? { kind: 'slot' as const, timely: true, ...composed(spread, arg)!.passed! } : plain;
          // Anything else is bound to a constant, or is an error at the spread site.
          if (passed?.kind !== 'slot') continue;
          const leaf = passed.defaults.at(-1)!;
          if (leaf.kind === 'dynamic') continue;
          if (arg.use !== 'value' && !passed.timely) continue;
          // One argument per slot, use, type and defaults: a slot this fragment reads
          // without a default and passes on to a child that has one is two arguments.
          const key = argumentKey({ use: arg.use, type: arg.type, slot: passed.slot, defaults: passed.defaults });
          if (keys.has(key)) continue;
          keys.add(key);

          let fallback: ArgValue | undefined;
          if (arg.use === 'value') {
            if (leaf.kind === 'literal') {
              fallback = literalToValue(leaf.value, this.inputType(arg.type));
              if (!fallback) continue;
            }
          } else {
            const value = leaf.kind === 'literal' && truthy(leaf.value);
            fallback = constant(String(arg.use === 'guard' ? value : !value));
          }
          const hasValue = valueSlots.has(slotKey(passed.slot));
          const base =
            arg.use === 'value' ? passed.label : arg.use === 'not' ? `not_${passed.label}` : hasValue ? `has_${passed.label}` : passed.label;
          let name = base;
          for (let suffix = 2; names.has(name); suffix++) name = `${base}_${suffix}`;
          names.add(name);
          if (arg.use === 'value') valueSlots.add(slotKey(passed.slot));
          args.push({ name, slot: passed.slot, use: arg.use, type: arg.type, default: fallback, defaults: passed.defaults });
        }
      }
      // Each prop path a component passes on is an argument, and paths multiply with
      // every level that passes parts of an object to several children. Past a limit
      // nothing is passed through: the guards bound here widen, values are errors.
      if (args.length - own.length > MAX_PASSED_THROUGH) {
        this.overflowing.add(fragment);
        args.length = own.length;
      }

      // Sorted, so the order the component happens to read its props in changes neither
      // the specialization hashes nor the printed argument lists, nor the persisted id.
      args.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      this.computing.delete(fragment);
      return args;
    });
  }

  /**
   * `skip`: labels of `<Later>` parts spread without `@defer`: the first part has every field they select
   * (see `emptyPartsOf` in later.ts), so a part of their own would cost a payload for nothing.
   */
  link(operation: OperationIR, mode: FragmentArgumentsMode, skip?: ReadonlySet<string>): LinkResult {
    return new OperationLink(this, operation, mode, skip).run();
  }

  private plans = new ReadingCache<string, KeyPlan>();
  private planning = new Set<string>();
  private valueNamesOf = new ReadingCache<FragmentIR, ReadonlySet<string>>();

  /** The names of a fragment's value arguments: a field whose arguments use one has a key that depends on who spreads it. */
  valueNames(fragment: FragmentIR): ReadonlySet<string> {
    const names = this.valueNamesOf.get(fragment, () => new Set(this.argumentsOf(fragment).flatMap((arg) => (arg.use === 'value' ? [arg.name] : []))));
    return names;
  }

  /** Whether a field's response key depends on the values of the fragment's arguments it is read in. */
  /** The keys of a fragment's fields whose arguments come from its own (see `dependsOnArguments`). */
  dependentKeys(fragment: FragmentIR): ReadonlySet<string> {
    const keys = new Set<string>();
    const walk = (set: SelectionSet) => {
      for (const field of set.fields.values()) {
        if (this.dependsOnArguments(field, fragment)) keys.add(field.key);
        if (field.set) walk(field.set);
      }
      for (const inline of set.inline.values()) walk(inline);
    };
    walk(fragment.set);
    return keys;
  }

  dependsOnArguments(field: FieldNode, fragment: FragmentIR): boolean {
    if (!field.args.length) return false;
    const names = this.valueNames(fragment);
    if (!names.size) return false;
    const used = new Set<string>();
    for (const arg of field.args) collectVariables(arg.value, used);
    return [...used].some((name) => names.has(name));
  }

  /**
   * Whether a spread inside a fragment passes one of the fragment's value arguments on
   * (`<Chip user={todo.author} size={size} />` in `Line({ todo, size })`): under a site with
   * keys of its own, the child's fields get them too, and compiled code passes them on there.
   */
  forwards(spread: SpreadNode, child: FragmentIR, root: RootIR): boolean {
    if (root.kind !== 'fragment' || child.consumer || spread.merge) return false;
    const names = this.valueNames(root);
    if (!names.size) return false;
    for (const value of this.termsOf(spread, child, root).values()) {
      if (!value) continue;
      const used = new Set<string>();
      collectVariables(value, used);
      if ([...used].some((name) => names.has(name))) return true;
    }
    return false;
  }

  /**
   * What a spread binds the child's value arguments to, in the terms of the root it is
   * written in, as the key plan compares them: the root's own arguments as variables of
   * their names, literals as GraphQL values; anything else as a variable whose name
   * says what it is (`$@hoist:count`), which no two different values share. No side
   * effects, unlike the bindings of an operation's link.
   */
  termsOf(spread: SpreadNode, child: FragmentIR, root: RootIR): Map<string, ArgValue | undefined> {
    const out = new Map<string, ArgValue | undefined>();
    const rootArgs = root.kind === 'fragment' ? this.argumentsOf(root) : [];
    const opaque = (name: string) => variable(`@?${root.name}:${spread.start}:${name}`);
    for (const arg of this.argumentsOf(child)) {
      if (arg.use !== 'value') continue;
      const plain = arg.computed ? undefined : lookup(spread, arg);
      if (arg.computed || plain?.kind === 'computed') {
        const computed = arg.computed ? arg : asComputed(arg);
        const passedOn = composed(spread, computed);
        if (passedOn?.computed) {
          const own = rootArgs.find((other) => other.computed && other.type === arg.type && computedKey(other.computed) === computedKey(passedOn.computed));
          out.set(arg.name, own ? variable(own.name) : opaque(arg.name));
          continue;
        }
        if (passedOn?.passed) {
          const own = rootArgs.find((other) => sameArgument(other, 'value', arg.type, passedOn.passed));
          out.set(arg.name, own ? variable(own.name) : opaque(arg.name));
          continue;
        }
        const texts = computed.computed!.leaves.map((leaf) => {
          const passed = lookup(spread, leafArgument(computed, leaf));
          return leafText(passed, leaf) ?? (passed?.kind === 'hoist' ? `@hoist(${passed.expr})` : passed?.kind === 'ambient' ? `@ambient(${passed.value.text})` : undefined);
        });
        if (texts.some((text) => text === undefined)) {
          out.set(arg.name, opaque(arg.name));
          continue;
        }
        const text = computed.computed!.template.map((part) => (typeof part === 'number' ? texts[part]! : part)).join('');
        if (texts.some((each) => each!.startsWith('@'))) {
          out.set(arg.name, variable(`@(${text})`));
          continue;
        }
        let value: unknown;
        try {
          value = evaluate(text);
        } catch {
          value = undefined;
        }
        out.set(arg.name, (value === undefined ? undefined : literalToValue(value as JsLiteral, this.inputType(arg.type))) ?? opaque(arg.name));
        continue;
      }
      switch (plain?.kind) {
        case undefined:
          out.set(arg.name, arg.default);
          break;
        case 'literal':
          out.set(arg.name, literalToValue(plain.value, this.inputType(arg.type)) ?? opaque(arg.name));
          break;
        case 'hoist':
          out.set(arg.name, variable(`@hoist(${plain.expr})${plain.when ? ` if ${plain.when}` : ''}`));
          break;
        case 'slot': {
          const own = rootArgs.find((other) => sameArgument(other, 'value', arg.type, plain));
          out.set(arg.name, own ? variable(own.name) : opaque(arg.name));
          break;
        }
        case 'ambient':
          out.set(arg.name, variable(`@ambient(${ambientKey({ ...plain.value, type: arg.type })})`));
          break;
        default:
          out.set(arg.name, opaque(arg.name));
      }
    }
    return out;
  }

  /** The function a fragment is the data of (`Chip`), for messages; the fragment's name without one. */
  nameOf(fragment: FragmentIR): string {
    return this.host.functionOf?.(fragment) ?? fragment.name;
  }

  /** The keys of a module's JSX sites (see `KeyPlan`); none without the host's help. */
  plan(file: string): KeyPlan {
    const empty: KeyPlan = { keyed: new Map(), elements: new Map(), refused: new Map(), against: new Map() };
    if (!this.plans.has(file) && (!this.host.rootsOf || !this.host.keyParameter || this.planning.has(file))) return empty;
    return this.plans.get(file, () => {
      this.planning.add(file);
      try {
        return this.makePlan(file);
      } finally {
        this.planning.delete(file);
      }
    });
  }

  private makePlan(file: string): KeyPlan {
    const roots = this.host.rootsOf!(file);
    const keyed = new Map<SpreadNode, ReadonlyMap<string, string>>();
    const refused = new Map<SpreadNode, KeyRefusal>();
    const against = new Map<SpreadNode, { start: number; field: string }>();
    /** Each spread's renames, and what keeps it from taking them (asked only when needed). */
    const sites = new Map<SpreadNode, { renames: Map<string, string>; refusal: () => KeyRefusal | undefined }>();
    for (const root of roots) this.planRoot(root, sites, keyed, refused, against);

    // One element passes one constant, which every spread it makes is linked with: all
    // keyed, with renames that agree, or none.
    const byElement = new Map<number, SpreadNode[]>();
    for (const root of roots) {
      walkSelectionSets(root.set, (set) => {
        for (const spread of set.spreads.values()) {
          for (const element of spread.elements ?? []) {
            const list = byElement.get(element) ?? [];
            if (!list.includes(spread)) list.push(spread);
            byElement.set(element, list);
          }
        }
      });
    }
    const union = (spreads: readonly SpreadNode[]): Map<string, string> | KeyRefusal => {
      const out = new Map<string, string>();
      for (const spread of spreads) {
        const site = sites.get(spread);
        if (!site) return { cause: 'element', why: 'the element hands data to a part of the component the compiler cannot give keys of its own' };
        const refusal = site.refusal();
        if (refusal) return refusal;
        for (const [key, alias] of site.renames) {
          if (out.has(key) && out.get(key) !== alias) return { cause: 'element', why: `the element reads ${key.replace(/_[0-9a-f]{8}$/, '')} on two objects with different arguments` };
          out.set(key, alias);
        }
      }
      return out;
    };
    for (let changed = true; changed; ) {
      changed = false;
      for (const spreads of byElement.values()) {
        if (!spreads.some((spread) => keyed.has(spread))) continue;
        const renames = union(spreads);
        for (const spread of spreads) {
          if (!(renames instanceof Map)) {
            if (keyed.delete(spread)) changed = true;
            if (!refused.has(spread)) refused.set(spread, renames);
          } else if (!keyed.has(spread)) {
            keyed.set(spread, sites.get(spread)!.renames);
            changed = true;
          }
        }
      }
    }
    const elements = new Map<number, ReadonlyMap<string, string>>();
    for (const [element, spreads] of byElement) {
      if (!spreads.every((spread) => keyed.has(spread))) continue;
      const renames = union(spreads);
      if (renames instanceof Map && renames.size) elements.set(element, renames);
    }
    // A keyed spread whose element passes nothing (it reads nothing under a key of its own) is linked as it is.
    for (const spread of [...keyed.keys()]) if (!keyed.get(spread)!.size) keyed.delete(spread);
    return { keyed, elements, refused, against };
  }

  /**
   * The sites of one root, in source order: the root's own reads hold their keys, and so
   * does the first site to put a value under a key; a later site that would put another
   * value there takes keys of its own when it can.
   */
  private planRoot(
    root: RootIR,
    sites: Map<SpreadNode, { renames: Map<string, string>; refusal: () => KeyRefusal | undefined }>,
    keyed: Map<SpreadNode, ReadonlyMap<string, string>>,
    refused: Map<SpreadNode, KeyRefusal>,
    against: Map<SpreadNode, { start: number; field: string }>,
  ): void {
    const held = new Map<string, { text: string; start: number; field: string }>();
    const spreads: { spread: SpreadNode; path: readonly string[] }[] = [];
    const at = (path: readonly string[], key: string) => [...path, key].join('.');
    const walk = (set: SelectionSet, path: readonly string[]) => {
      for (const field of set.fields.values()) {
        if (field.args.length && !held.has(at(path, field.key))) {
          held.set(at(path, field.key), { text: printArguments(field.args), start: root.start, field: `${field.name}${printArguments(field.args)}` });
        }
        if (field.set) walk(field.set, [...path, field.key]);
      }
      for (const inline of set.inline.values()) walk(inline, path);
      for (const spread of set.spreads.values()) spreads.push({ spread, path });
    };
    walk(root.set, []);
    spreads.sort((a, b) => a.spread.start - b.spread.start);
    for (const { spread, path } of spreads) {
      const child = this.host.fragmentOf(spread);
      if (!child || child.consumer || spread.merge) continue;
      const entries: { at: string; key: string; name: string; text: string }[] = [];
      const problems: (() => KeyRefusal | undefined)[] = [];
      this.entriesOf(child, this.termsOf(spread, child, root), path, entries, problems, [child.name]);
      if (!entries.length && !spread.elements?.length) continue;
      const renames = new Map<string, string>();
      for (const entry of entries) {
        // A fragment's values are its own variables, which mean another thing in another fragment;
        // an operation is never part of another, so a feed's page one and later pages agree.
        const scope = root.kind === 'fragment' && entry.text.includes('$') ? `|${root.name}` : '';
        const alias = `${entry.name}_${hash(`${entry.key}${scope}|${entry.text}`).slice(0, 8)}`;
        const known = renames.get(entry.key);
        if (known !== undefined && known !== alias) {
          problems.push(() => ({ cause: 'element', why: `it reads ${entry.name} with two different sets of arguments under one key` }));
          continue;
        }
        renames.set(entry.key, alias);
      }
      let refusal: KeyRefusal | undefined | null = null;
      const site = {
        renames,
        refusal: () => {
          if (refusal !== null) return refusal;
          refusal = undefined;
          if (!spread.elements?.length) refusal = { cause: 'call', why: `${this.nameOf(child)} is not rendered by name in JSX here, so the compiler cannot pass it keys of its own` };
          refusal ??= this.host.keyParameter!(child, this.dependentKeys(child));
          for (const problem of problems) refusal ??= problem();
          return refusal;
        },
      };
      sites.set(spread, site);
      const collision = entries.find((entry) => {
        const holder = held.get(entry.at);
        return holder !== undefined && holder.text !== entry.text;
      });
      if (!collision) {
        for (const entry of entries) if (!held.has(entry.at)) held.set(entry.at, { text: entry.text, start: spread.start, field: `${entry.name}${entry.text}` });
        continue;
      }
      const why = site.refusal();
      if (why) refused.set(spread, why);
      else {
        keyed.set(spread, renames);
        const holder = held.get(collision.at)!;
        against.set(spread, { start: holder.start, field: holder.field });
      }
    }
  }

  /**
   * The fields of a fragment spread with the values `env` (in the spreading root's terms)
   * whose keys depend on those values, at their response paths from the root: what a site
   * of its own would alias. Followed into the fragments it passes the values on to.
   */
  private entriesOf(
    fragment: FragmentIR,
    env: Env,
    path: readonly string[],
    out: { at: string; key: string; name: string; text: string }[],
    problems: (() => KeyRefusal | undefined)[],
    stack: readonly string[],
  ): void {
    const walk = (set: SelectionSet, at: readonly string[]) => {
      for (const field of set.fields.values()) {
        if (this.dependsOnArguments(field, fragment)) {
          out.push({ at: [...at, field.key].join('.'), key: field.key, name: field.name, text: printArguments(substituteArguments(field.args, env)) });
        }
        if (field.set) walk(field.set, [...at, field.key]);
      }
      for (const inline of set.inline.values()) walk(inline, at);
      for (const spread of set.spreads.values()) {
        const child = this.host.fragmentOf(spread);
        if (!child || stack.includes(child.name) || !this.forwards(spread, child, fragment)) continue;
        if (!spread.elements?.length) {
          problems.push(() => ({ cause: 'helper', why: `${this.nameOf(fragment)} passes the value on to ${this.nameOf(child)} in a call, not a JSX element, so the compiler cannot pass the keys on` }));
        } else {
          problems.push(() => this.host.keyParameter!(child, this.dependentKeys(child)));
        }
        const terms = new Map<string, ArgValue | undefined>();
        for (const [name, value] of this.termsOf(spread, child, fragment)) terms.set(name, value && substitute(value, env));
        this.entriesOf(child, terms, at, out, problems, [...stack, child.name]);
      }
    };
    walk(fragment.set, path);
  }
}
