/**
 * Layer 18 of the chain listed at the top of analyze.ts, the section "Resolution: where
 * does the data in an expression come from?" of a module's analysis: where the data in an
 * expression comes from (`resolve`): merged and lost values, members, keys, casts, and why a
 * read cannot be followed. What it calls further up the chain is declared as abstract members
 * in the layers below, or here when no other layer calls it.
 */
import { getNamedType, getNullableType, isCompositeType, isListType, isNonNullType } from 'graphql';
import { basename } from 'node:path';
import type { Lost } from './analysis-results.ts';
import { ANY_FIELD, type CallLike, type ComputedMember, type FnNode, type FormKey, type KeptHolder, type NestedMeta, type PagesMeta, type ParamPath, type Target, type Value } from './analysis-types.ts';
import { dedupeTargets, lateTargets, lazyValue, oneOfEach, within, writtenAs } from './analyze-functions.ts';
import { KEPT_CODES, LOSS_CAUSES, LOSS_HELP, LOSS_RECIPE, UNFOLLOWED_SOURCE, whyRecipe, WRITE_IN_SIGHT } from './analyze-messages.ts';
import { CYCLE, EMPTY, MOCK_FILE, MOCK_MODULE, RENDER_HOOKS, REPORTED, WIDE_KEY } from './analyze-tables.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { ELEMENT_KEEPERS, isExternalPath } from './builtins.ts';

/** Methods of a Map, Set, list or iterator that give back what it holds (`Array.from` what it is given). */
const HANDS_BACK = new Set(['get', 'values', 'keys', 'entries', 'at', 'find', 'findLast', 'pop', 'shift', 'next', 'from', 'slice', 'filter', 'toReversed', 'toSorted']);
import { DEFINE_QUERY, START_MUTATION, START_PAGES, START_QUERY, START_SUBSCRIPTION } from '../schema/codegen.ts';
import { ContextData } from './context-data.ts';
import { codes, type Diagnostic, type RecipeId } from '../diagnostics/diagnostics.ts';
import type { FragmentIR, OperationIR } from '../ir.ts';
import { keyOf, same } from '../shared/node-keys.ts';
import { tactiqlPackageOf } from '../shared/own-packages.ts';
import { framed, type Lazy } from '../checker/text-reads.ts';

/** What React and Preact call on a class component with its props or its state (React's `render` takes nothing). */
const CLASS_METHODS: ReadonlySet<string> = new Set(['render', 'shouldComponentUpdate', 'getSnapshotBeforeUpdate', 'componentDidUpdate', 'getDerivedStateFromProps',
  'componentWillReceiveProps', 'componentWillUpdate', 'UNSAFE_componentWillReceiveProps', 'UNSAFE_componentWillUpdate']);

export abstract class Resolution extends ContextData {
  /**
   * For a fix that hands code out of sight plain data in place of `input`: the paths of the data's fields the code names
   * around `at`, so the plain object keeps what is read through it. They are the keys written in the call
   * (`get(todo, 'author.name')`, `['author', 'name']` or a const of them), in the call that made its function
   * (`fp.get('author.name')(todo)`, `const name = fp.get('author.name')`), and what is read of its result
   * (`defaultsDeep({}, todo).author.name`, `get(omitBy(todo, f), 'author.name')`). Each path ends where it leaves the
   * schema, at a list or at a field that takes arguments. Empty where nothing names a field.
   */
  protected namedPaths(at: Ast.Node, input: Ast.Node, typenames: readonly string[]): string[] {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const raw: string[][] = [];
    const inside = (node: Ast.Node) => input.getStart(this.sourceFile) >= node.getStart(this.sourceFile) && input.end <= node.end;
    const keys = (node: Ast.Node): void => {
      const value = this.skipOuter(node);
      if (inside(value)) return;
      const literal = this.literalKey(value);
      if (literal !== undefined) {
        raw.push(literal.split('.'));
        return;
      }
      if (value.kind === k.ArrayLiteralExpression) {
        const steps = (value as Ast.ArrayLiteralExpression).elements.map((element) => this.literalKey(element));
        if (steps.length && steps.every((step) => step !== undefined)) raw.push(steps as string[]);
        return;
      }
      const type = this.withoutNullish(this.typeAt(value));
      if (type.flags & TypeFlags.StringLiteral) raw.push((type as Sync.StringLiteralType).value.split('.'));
      else if (this.checker.isTupleType(type) && type.isTypeReference()) {
        const steps = this.checker.getTypeArguments(type).map((step) => step.flags & TypeFlags.StringLiteral ? (step as Sync.StringLiteralType).value : undefined);
        if (steps.length && steps.every((step) => step !== undefined)) raw.push(steps as string[]);
      }
    };
    if (at.kind === k.CallExpression) {
      for (const argument of (at as Ast.CallExpression).arguments) keys(argument);
      // The calls that made the function called: `fp.get('author.name')(todo)`, or one kept in a const and called by its name.
      let callee: Ast.Node = this.skipOuter((at as Ast.CallExpression).expression);
      for (let depth = 0; depth < 4; depth++) {
        if (callee.kind === k.Identifier) {
          const declaration = this.declarationOf(callee as Ast.Identifier);
          const initializer = declaration?.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
            ? (declaration as Ast.VariableDeclaration).initializer : undefined;
          if (!initializer) break;
          callee = this.skipOuter(initializer);
        }
        if (callee.kind !== k.CallExpression) break;
        for (const argument of (callee as Ast.CallExpression).arguments) keys(argument);
        callee = this.skipOuter((callee as Ast.CallExpression).expression);
      }
    }
    // What is read of the result: names read off it, or keys of a call it is handed to.
    let outer: Ast.Node = at;
    while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
    const read: string[] = [];
    let access: Ast.Node = outer;
    while (access.parent?.kind === k.PropertyAccessExpression && same((access.parent as Ast.PropertyAccessExpression).expression, access)) {
      access = access.parent;
      read.push((access as Ast.PropertyAccessExpression).name.text);
      while (access.parent && this.isWrapper(access.parent)) access = access.parent;
    }
    if (read.length) raw.push(read);
    else if (outer.parent?.kind === k.CallExpression && (outer.parent as Ast.CallExpression).arguments.some((argument) => same(argument, outer))) {
      for (const argument of (outer.parent as Ast.CallExpression).arguments) if (!same(argument, outer)) keys(argument);
    }
    const out: string[] = [];
    for (const steps of raw) {
      const kept: string[] = [];
      let types = typenames;
      for (const step of steps) {
        const field = types.map((typename) => this.schema.field(typename, step)).find((each) => !!each);
        if (!field) break;
        kept.push(step);
        const nullable = getNullableType(field.type);
        const named = getNamedType(field.type);
        if (field.args.length || isListType(nullable) || !isCompositeType(named)) break;
        types = [named.name];
      }
      const path = kept.join('.');
      if (kept.length && !out.includes(path)) out.push(path);
    }
    return out;
  }

  /**
   * The properties of a plain object that keeps each of `paths` of data of `typenames` where it is (`author: { name:
   * todo.author.name }`), so what reads a path of it finds it: one that moved a field (`author: todo.author.name`) would
   * read undefined there. A field that may be null stays null (`author: todo.author && { name: todo.author.name }`).
   * `operand` is the data as written in the fix (`todo`, `(row.author ?? {})`).
   */
  protected plainFields(typenames: readonly string[], operand: string, paths: readonly string[]): string[] {
    const build = (types: readonly string[], at: string, of: readonly string[]): string[] => {
      const firsts = [...new Set(of.map((path) => path.split('.')[0]!))];
      return firsts.map((first) => {
        const value = `${operand}${at}.${first}`;
        const deeper = of.filter((path) => path.startsWith(`${first}.`)).map((path) => path.slice(first.length + 1));
        const field = types.map((typename) => this.schema.field(typename, first)).find((each) => !!each);
        if (of.includes(first) || !deeper.length || !field) return `${first}: ${value}`;
        const inner = `{ ${build([getNamedType(field.type).name], `${at}.${first}`, deeper).join(', ')} }`;
        return `${first}: ${isNonNullType(field.type) ? inner : `${value} && ${inner}`}`;
      });
    };
    return build(typenames, '', paths);
  }

  /** The paths a library call names of data the compiler cannot trace (`get(row, 'author.name')`), by the data's start: said with its TACTIQL1001, in the plain rows of the fix (`libraryCallbackMessage`). */
  protected readonly untracedNames = new Map<number, readonly string[]>();

  /**
   * Whether what this module compiles to depends on modules it need not reach through imports: a call runs what every
   * implementation of the project a type admits does (see `memberImplementations`), or a computed key is what the calls of
   * its function pass (see `keysPassed`).
   */
  typeDispatched = false;
  protected values = new Map<string, Value>();
  /** `heldTypenames` by type id: lists and collections of the same types recur in a module. */
  private held = new Map<number, readonly string[]>();
  private withUnknown = new Set<number>();
  private sealed = new Map<string, boolean>();
  protected resolving = new Set<string>();
  /** Why the state of a `useState` is not followed, by its holder's key (see `heldState`). */
  protected stateRefusals = new Map<string, string>();
  /** Bumped whenever a cycle cuts resolution short; values computed meanwhile are not cached. */
  protected cycles = 0;
  /** Bumped whenever a binding is read for its own value while nothing is known of it: what is read of it is not known either. */
  protected unknownYet = 0;
  /** Bumped whenever a state still being worked out is read before all of it is known (see `heldState`). */
  protected heldPartials = 0;
  /** The states of `useState` whose values are being worked out (see `heldState`). */
  protected statesResolving = new Map<string, Value>();
  /** Whether bindings set from their own value are being resolved in rounds (see `resolveDeclaration`). */
  protected inRounds = false;
  /** TACTIQL1001 diagnostics by the origin of the data they lost (see `groupUntraced`). */
  private untracedOrigins = new Map<Diagnostic, string>();

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** Why a value that lives across renders is not traced, and what to do instead. */ /** `const [items, setItems] = useState(...)` where the setter appends to the list (`setItems((previous) => [...previous, ...more])`): pages kept in state (in `ReturnSummaries`). */
  protected abstract accumulates(call: Ast.CallExpression): boolean;
  /** `ref.current` of a `const ref = useRef(...)` set and read in one component: one more name for what it is given (in `BindingWrites`). */
  protected abstract heldRef(variable: Ast.VariableDeclaration): Value | undefined;
  protected abstract refChangedInPlace(variable: Ast.VariableDeclaration): boolean;
  /** The functions given to `useAction(fn)` that `expression` may run (see `actionOf`): also one of several, as a conditional, `??` or `||` holds them, or a hook returns them (`return flag ? remove : archive`, an early `return` of another), with what a hook returns of its parameters taken from what its call passes (`own ?? fallback` with `own` not passed is `fallback`). Undefined when any of them cannot be followed; empty when none runs (`undefined`) (in `FragmentSpreads`). */
  protected abstract actionsOf(expression: Ast.Node, path?: readonly (string | number)[], depth?: number, calls?: readonly Ast.CallExpression[]): FnNode[] | undefined;
  /** What calling a callback parameter returns (`const picked = props.pick(todos)`): what each function bound to it returns of its parameters, replayed on what this call passes. Data a bound function gets from elsewhere cannot be added to, so it is an error. With no function bound in the project, the result can only be checked by the development guard: it reads from what this call passes, as a library function's would (in `Callbacks`). */
  protected abstract callbackResult(call: Ast.CallExpression, param: ParamPath): Value;
  /** A call of a callback parameter with schema data of fixed types: `onSelect(todo)`, `props.renderItem(item)` (in `Callbacks`). */
  protected abstract callbackSlot(node: CallLike): { param: ParamPath; fixed: readonly number[] } | undefined;
  /** The functions a callee runs, followed through bindings that cannot change: a `const` initialized with one (`const useData = useViewer`), a property of a `const` object literal the module does not write (`const hooks = { useViewer }`, `hooks.useViewer`), and both branches of a conditional. Undefined when any of them cannot be followed. Only syntax the hook's module follows back from the function is accepted, so both agree on which calls read its data (in `ReturnSummaries`). */
  abstract calledFunctions(expression: Ast.Node, depth?: number): FnNode[] | undefined;
  /** What a call of a project function gives back: a result its body confirms (held or beside the data), else from its return summary (in `ReturnSummaries`). */
  protected abstract callResult(call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode, args?: readonly Ast.Node[]): Value | undefined;
  /** The result of calling a project function: its summary replayed on what this call passes, so reads of the result select on the caller's own data. / /** What a method call returns when the method that runs may be one of several of the project (`functionsRun`): each one's result together. Undefined when it is the one declared, or not a method of the project (in `ReturnSummaries`). */
  protected abstract dispatchedMethods(call: Ast.CallExpression): Value | undefined;
  /** What a field read selects; nothing, already reported, when its arguments were rejected (in `BindingWrites`). */
  protected abstract fieldValue(targets: readonly Target[], access: Ast.Node): Value;
  /** What the code puts into a container it makes (`list.push(todo)`, `list[i] = todo`, `map.set(key, todo)`), through its name, a `const` that names it again, or, with `member`, a property of the object it is made in (`acc.open.push(todo)`). Undefined when nothing put in may be schema data; why not, when it is handed to code that may put other data in (in `BindingWrites`). */
  protected abstract fillsOf(name: Ast.Identifier, label: string, member?: string, force?: boolean, typedBy?: readonly Sync.Type[]): Ast.Node[] | string | undefined;
  /** The functions of the project a value is, each with its code, when the compiler follows it to all of them (in `Callbacks`). */
  protected abstract followedFunctions(value: Ast.Node): FnNode[] | undefined;
  /** The form a call or element is a method or hook of, and the paths it is given; undefined when it is none (in `PackageForms`). */
  protected abstract formSite(site: Ast.Node): { made: Ast.CallExpression; keys: FormKey[]; runtime: Ast.Node[] } | undefined;
  /** What a form gives back, typed `type` (a method's result, a parameter of a function it is given, a member of either): the data at the one path the call names (`getValues('author')`, `useFieldArray({ control, name: 'author.todos' })`), where it is typed as what is there; the data it was given, where typed as that; the members of an object around them (`{ field: { value } }`), each the same way. Where it holds schema data that is none of these (a list of values of several paths, a loose type), reading it is said (TACTIQL1001) (in `PackageForms`). */
  protected abstract formValue(type: Sync.Type, made: Ast.CallExpression, keys: readonly FormKey[], at: Ast.Node, depth: number): Value;
  /** Whether a function declares its own `this: T`, which comes first in its parameters and gets no argument (in `Callbacks`). */
  protected abstract hasOwnThis(fn: FnNode): boolean;
  /** `{ [key: \`item-${number}\`]: Todo }` (an object literal with a computed key): schema data under an index signature. Of a library's types, only a type literal that is nothing but index signatures (`{ [k: string]: T }`, what `Object.fromEntries` returns): its members are the data. (Not `Record<K, T>`, a mapped type.) (in `ReturnSummaries`) */
  protected abstract indexHolds(type: Sync.Type): boolean;
  /** Whether a callee may be a function another call returned: that call itself, a binding it initializes (`const add = useAddTodo()`, `const { add } = useActions()`), or a property of one (in `ReturnSummaries`). */
  protected abstract isCallResult(callee: Ast.Node, depth?: number): boolean;
  /** `[]`, `[a, b]`, `new Map(...)`, `new Set(...)`, `new Array()`: a list or collection the code makes (in `BindingWrites`). */
  protected abstract isContainer(node: Ast.Node): boolean;
  /** `[]`, `{}`, `new Map()`: a container the code makes empty (in `BindingWrites`). */
  protected abstract isEmptyContainer(inner: Ast.Node): boolean;
  /** A library's copy of schema data whose type the library computes from the data's (`merge(todo, { done: true })`, ramda's `mergeRight`, remeda's `set(todo, 'done', true)`, typed `Merge<T, S>`, `O.Assign<L, [R]>`, a mapped type): the declared result is built from a type parameter that an argument of one schema type fills, and the result the call gets is an object whose properties are fields of that type, at least one, or properties of what the call is handed beside it. Its fields are the argument's, read where they are read (`libraryResult`), and listing or serializing it reads every one (`wholePart`). `'unrelated'` where the result is built from the data but the checker reduces it to `any` or to an index signature, so nothing ties what is read of it to the data's fields (TACTIQL1352 at the call, see `checkWholeReads`). Undefined for any other call. The data itself or a list of it (`clone`, `sortBy`), `Pick<T, K>` and `Omit<T, K>` are `heldTypenames`' (in `Callbacks`). */
  protected abstract libraryCopy(call: Ast.CallExpression): readonly string[] | 'unrelated' | undefined;
  /** Where the value of a variable, binding element or parameter comes from, with the writes to it after its declaration (in `ReturnSummaries`). */
  protected abstract resolveDeclaration(declaration: Ast.Node): Value;
  /** What a tagged template evaluates to: what its tag returns, as a call's result (QA13 #7, #8: `tag\`${generic\`${todo}\`}\`` selected only `__typename`): each function the tag may be, given the strings and then each substitution. A tag the compiler cannot follow to its functions returns what it cannot trace (in `ReturnSummaries`). */
  protected abstract resolveTagged(node: Ast.TaggedTemplateExpression): Value;
  /** Whether a call returns schema data, or a list, promise or other container of it (`loadTodo()`, `getRows()`), and not a value that holds something else (`makeColumns()`'s columns). From what `carriedAt` asked of the call's type: its union's members, and each reference's type arguments (in `ReturnSummaries`). */
  protected abstract returnsSchemaData(call: Ast.CallExpression): boolean;
  /** The name of a library hook that keeps a value across renders (`useState`, `useRef`, `useContext`, a store's hook). Hooks that recompute from the current render's values are not among them (in `ReturnSummaries`). */
  protected abstract stateHook(callee: Ast.Node): string | undefined;

  // ---------------------------------------------------------------------------
  // Resolution: where does the data in an expression come from?
  // ---------------------------------------------------------------------------

  protected resolve(node: Ast.Node): Value {
    const key = keyOf(node);
    const known = this.values.get(key);
    if (known) return known;
    if (this.resolving.has(key)) {
      // A value that depends on itself (`t = t.done ? t : other`): this path adds
      // nothing new, but what was computed meanwhile is incomplete.
      this.cycles++;
      return CYCLE;
    }
    this.resolving.add(key);
    const { cycles, unknownYet } = this;
    let value = this.resolveUncached(node);
    this.resolving.delete(key);
    // `t.author.todos[0]` in `t = t.author.todos[0]`, read before anything is known of `t`: not a value that cannot be traced.
    if (this.unknownYet !== unknownYet && this.saysNothingYet(value)) value = CYCLE;
    // (One a field written anew reads itself through, worked out meanwhile: as it was found there, see `anewValue`.)
    if (this.anewSettled.has(key)) return this.values.get(key)!;
    if (this.cycles === cycles || !this.resolving.size) this.values.set(key, value);
    return value;
  }

  /** Whether a value found from a binding nothing is known of yet says nothing itself. */
  protected saysNothingYet(value: Value): boolean {
    return !value.targets.length && !value.why && !value.members && !value.lazy && !value.param && !value.result && !value.feed && !value.open &&
      !value.sealed && !value.computed?.length;
  }

  /**
   * Where a value that may be one of several expressions comes from. When one of them
   * carries schema data that cannot be traced, neither can the whole: reads on it
   * would be attributed to the others only.
   */
  protected union(nodes: readonly (Ast.Node | undefined)[], chosen = false): Value {
    const present = nodes.filter((node): node is Ast.Node => !!node);
    // Made of a binding nothing is known of yet (`{ ...row, text }` in `rows = rows.map(...)`): not lost, known in the next round.
    const pending = new Set<Value>();
    const values = present.map((node) => {
      const { unknownYet } = this;
      const value = this.resolve(node);
      if (this.unknownYet !== unknownYet) pending.add(value);
      return value;
    });
    // An object or a list the code made (`todos.map((todo) => ({ todo }))`) is followed by its members.
    // (A feed, `[feed, remove]`, also as a function returns it, is followed by its pages.)
    const lost = (value: Value) => value !== CYCLE && !pending.has(value) && !value.targets.length && !value.param && !value.feed && !value.lazy?.has('pages') && !value.sealed;
    this.prefetchTypes(present.filter((_, index) => lost(values[index]!)));
    for (let index = 0; index < present.length; index++) {
      const value = values[index]!;
      // (Data in a box it is lost with, `Record<string, Todo>`, too.)
      // (A fixture of `mock()`, in a list or not, holds no data of a query: it selects nothing.)
      if (lost(value) && !this.isEmptyLiteral(present[index]!) && !value.why && this.isMockValue(present[index]!)) continue;
      // (Nor, for a branch of a `?:` (`chosen`), a list or object written in this module that nothing puts into,
      // `wide ? fullColumns : compactColumns`: as when it is given alone, see `sink`.)
      if (chosen && lost(value) && !value.why && this.madeHere(present[index]!, 0, true)) continue;
      if (lost(value) && !this.isEmptyLiteral(present[index]!) && !this.sealedHelper(present[index]!) &&
          (this.carriedAt(present[index]!).length || (!!value.why && this.heldTypenames(this.typeAt(present[index]!)).length > 0))) {
        // (Nor such a list beside the data where a library hands a callback what it was given, `useReactTable({ data: todos,
        // columns })` of a module's `const columns: ColumnDef<Todo>[] = [{ accessorKey: 'text' }]`: it holds no data of a
        // query, and the rows are the data's. Asked only here, where it would lose the rest: it asks who writes the list.)
        // (A list or an object written out, not a collection made empty, `new Map()`, whose loss is said where it is read.)
        if (!chosen && present.length > 1 && !value.why && [this.kind.ArrayLiteralExpression, this.kind.ObjectLiteralExpression]
          .includes(this.skipOuter(this.writtenValue(present[index]!)).kind) && this.madeHere(present[index]!, 0, true)) continue;
        return { targets: EMPTY.targets, why: value.why ?? this.untracedStep(present[index]!) };
      }
    }
    // A list of objects the code makes, or nothing (`todos?.map((todo) => ({ todo })) ?? []`), is still that list.
    const merged = this.mergeValues(values);
    // What the value is being resolved from, or nothing (`m.get(key) ?? []` in what is put into `m`): no more than that.
    if (merged !== CYCLE && values.includes(CYCLE) && !merged.targets.length && !merged.why && !merged.members && !merged.lazy && !merged.param &&
        !merged.result && !merged.computed?.length) return CYCLE;
    const made = values.filter((value, index) => value !== CYCLE && !this.isEmptyLiteral(present[index]!));
    return made.length && made.every((value) => value.page) && !merged.page ? { ...merged, page: true } : merged;
  }

  /**
   * Why a value that may hold schema data cannot be traced, named by the step that
   * stops the compiler: a field of a class, a list or collection kept at module level,
   * or else the expression itself.
   */
  private untracedStep(node: Ast.Node): string {
    const k = this.kind;
    const inner = this.skipOuter(node);
    const text = this.text(node);
    if (inner.kind === k.PropertyAccessExpression || inner.kind === k.ElementAccessExpression) {
      const receiver = this.skipOuter((inner as Ast.PropertyAccessExpression).expression);
      const symbol = receiver.kind === k.ThisKeyword ? undefined : this.checker.getTypeAtLocation(receiver).getSymbol?.();
      const isClass = receiver.kind === k.ThisKeyword || (!!symbol && !!(symbol.flags & this.host.backend.sync.SymbolFlags.Class) && !isExternalPath(symbol.declarations[0]?.path ?? ''));
      if (isClass) {
        return `"${text}" is a field of a class instance, and what its methods put into it is not followed. ` +
          'Keep the data in a local of the function that reads it (const list: Todo[] = [], filled with list.push(todo)), or pass it as an argument';
      }
      const held = receiver.kind === k.Identifier ? this.moduleLevelWhy(text, receiver) : undefined;
      if (held) return held;
    }
    // `Object.assign(draft, todo.details)` onto an object made before it: not a list to fill, the data to copy.
    let call: Ast.Node = node;
    while (call.parent && this.isWrapper(call.parent)) call = call.parent;
    const assigned = call.parent?.kind === k.CallExpression ? call.parent as Ast.CallExpression : undefined;
    const member = assigned && same(assigned.arguments[0], call) && assigned.arguments.length === 2 ? this.calleeMember(assigned.expression) : undefined;
    if (member?.name === 'assign' && this.isGlobalObject(member.receiver, 'Object')) {
      return `"${text}" is an object made before Object.assign() puts data into it, and reads of what it holds cannot be followed back to that data. ` +
        this.copyHint(assigned!.arguments[1]!);
    }
    if (inner.kind === k.Identifier) {
      const declaration = this.declarationOf(inner);
      const elsewhere = declaration && declaration.getSourceFile().fileName !== this.file;
      const moduleLevel = declaration?.kind === k.VariableDeclaration && declaration.parent?.parent?.kind === k.VariableStatement &&
        declaration.parent.parent.parent?.kind === k.SourceFile;
      if (declaration?.kind === k.VariableDeclaration && (elsewhere || moduleLevel)) {
        return `"${text}" is ${elsewhere ? `declared in ${basename(declaration.getSourceFile().fileName)}` : 'declared at module level'}, and what is put into it is not followed: ` +
          'it keeps data across renders and queries. Make the list in the function that reads it (const list: Todo[] = [], filled with list.push(todo))';
      }
    }
    const filled = this.containerStep(inner);
    if (filled) return filled;
    // `[...new Bag(todos)]`: what an iterator of the project's yields is not followed (only a list's items are).
    if (inner.kind === k.SpreadElement && !this.facts.isList(this.withoutNullish(this.typeAt((inner as Ast.SpreadElement).expression)))) {
      return `"${this.text((inner as Ast.SpreadElement).expression)}" is spread by its iterator, and the compiler does not follow what an ` +
        'iterator yields to where it is read (it follows the items of a list). Spread or map the list of data itself instead';
    }
    // `const { promise, resolve } = Promise.withResolvers<Todo>()`: what `resolve` is given is not followed to the promise.
    const made = inner.kind === k.Identifier ? this.declarationOf(inner) : undefined;
    const holder = made?.kind === k.BindingElement ? made.parent?.parent : undefined;
    const init = holder?.kind === k.VariableDeclaration ? (holder as Ast.VariableDeclaration).initializer : undefined;
    if (init && this.skipOuter(init).kind === k.CallExpression && /^Promise\.withResolvers\b/.test(this.text((this.skipOuter(init) as Ast.CallExpression).expression))) {
      return `"${text}" is made by Promise.withResolvers(), and the compiler does not follow what its "resolve" is given to where the ` +
        'promise is read. Make the promise of the data itself (`Promise.resolve(todo)`), or read the fields where it is resolved';
    }
    // `Object.values(byId)` of a parameter typed `Record<string, Todo>`: no fragment is made for the values of a record.
    const values = inner.kind === k.CallExpression && /^Object\.(values|entries)$/.test(this.text((inner as Ast.CallExpression).expression))
      ? (inner as Ast.CallExpression).arguments[0] : undefined;
    const record = values && this.skipOuter(values);
    const parameter = record?.kind === k.Identifier ? this.declarationOf(record) : undefined;
    if (parameter?.kind === k.Parameter && parameter.parent && this.isFnNode(parameter.parent)) {
      const of = this.facts.carried(this.typeAt(inner));
      const fn = this.functionName(parameter.parent as FnNode);
      if (of.length && fn) {
        return `"${this.text(record!)}" is a parameter of "${fn}" typed ${this.checker.typeToString(this.typeAt(record!))}, and the compiler makes a fragment ` +
          `for a parameter that is a schema type or a list of one, not for the values of a record. Take a list ` +
          `(${this.text(record!)}: readonly ${of.join(' | ')}[]) and pass Object.values(...) where "${fn}" is called`;
      }
    }
    return `"${text}" may be the value here, and it cannot be traced`;
  }

  /**
   * A member of an object declared at module level or in another module (`store.opened` of `const store = { opened: [], open(t)
   * { this.opened.push(t); } }`): it keeps data across renders and queries, what is put into it is not followed, and only ids
   * can be kept there. Undefined for any other receiver.
   */
  /** `store.opened` read where it is, of an object declared at module level (see `moduleLevelWhy`). */
  private moduleMemberWhy(node: Ast.Node): string | undefined {
    const inner = this.skipOuter(node);
    if (inner.kind !== this.kind.PropertyAccessExpression) return undefined;
    const receiver = this.skipOuter((inner as Ast.PropertyAccessExpression).expression);
    return receiver.kind === this.kind.Identifier ? this.moduleLevelWhy(this.text(node), receiver) : undefined;
  }

  private moduleLevelWhy(text: string, receiver: Ast.Node): string | undefined {
    const k = this.kind;
    const declaration = this.declarationOf(receiver);
    if (declaration?.kind !== k.VariableDeclaration) return undefined;
    const elsewhere = declaration.getSourceFile().fileName !== this.file;
    const moduleLevel = declaration.parent?.parent?.kind === k.VariableStatement && declaration.parent.parent.parent?.kind === k.SourceFile;
    if (!elsewhere && !moduleLevel) return undefined;
    const one = this.facts.isList(this.withoutNullish(this.typeAt(receiver.parent!))) ? 'each one' : 'it';
    return `"${text}" belongs to "${this.text(receiver)}", declared ${elsewhere ? `in ${basename(declaration.getSourceFile().fileName)}` : 'at module level'}, ` +
      'and what is put into it is not followed: it keeps data across renders and queries. Keep ids there instead (todo.id in place of todo), ' +
      `and look ${one} up in the query's current data where it is read (todos.find((todo) => todo.id === id))`;
  }

  /**
   * Why a list or collection the code makes holds data that cannot be traced, read
   * directly or through what reads it (`Object.values(rec)`, `m.values()`): it is handed on,
   * or filled in a step that is not followed (a list taken out of it by iteration, a
   * method of it). Says the forms that are.
   */
  private containerStep(node: Ast.Node, depth = 0): string | undefined {
    const k = this.kind;
    const inner = this.skipOuter(node);
    if (inner.kind === k.CallExpression && depth < 2) {
      const call = inner as Ast.CallExpression;
      const member = this.calleeMember(call.expression);
      for (const candidate of [...(member ? [member.receiver] : []), ...call.arguments]) {
        const step = this.containerStep(candidate, depth + 1);
        if (step) return step;
      }
      return undefined;
    }
    if (inner.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(inner);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return undefined;
    const { name, initializer } = declaration as Ast.VariableDeclaration;
    if (name.kind !== k.Identifier || !initializer || !this.isContainer(initializer)) return undefined;
    const label = (name as Ast.Identifier).text;
    const handed = this.fillsOf(name as Ast.Identifier, label, undefined, true);
    if (typeof handed === 'string') return handed;
    const made = this.skipOuter(initializer);
    const callee = made.kind === k.NewExpression ? this.text(this.skipOuter((made as Ast.NewExpression).expression)) : undefined;
    const form = callee === 'Map' || callee === 'WeakMap'
      ? `${label}.set(key, [...(${label}.get(key) ?? []), todo]), or group with Map.groupBy(todos, (todo) => key)`
      : callee === 'Set' || callee === 'WeakSet' ? `${label}.add(todo)`
      : made.kind === k.ObjectLiteralExpression ? `(${label}[key] ??= []).push(todo), or group with Object.groupBy(todos, (todo) => key)`
      : `${label}.push(todo)`;
    return `"${label}" is filled in a step the compiler does not follow: it follows set, add, push and assignments by key on "${label}" itself, ` +
      `or on a list read from it by key (${label}${callee === 'Map' || callee === 'WeakMap' ? '.get(key)!' : '[key]!'}.push(todo)), not a list taken out of it otherwise ` +
      `(by iteration, values() or a callback). Fill it with ${form}`;
  }

  /** For data handed whole to `Object.assign(target, data)` onto an object made before it: the copy that is followed. */
  protected copyHint(data: Ast.Node): string {
    const text = this.text(data);
    return `Copy it into an object made where it is used instead, Object.assign({}, ${text}) or { ...${text} }, and read the copy: ` +
      'the compiler follows that to the fields read from it';
  }

  /** `[]`, `Array<Todo>()` or `{}`, cast or not (`[] as Todo[]`, the seed of a `reduce`): typed to hold schema data, it holds none. */
  protected isEmptyLiteral(node: Ast.Node): boolean {
    const inner = this.skipOuter(node);
    return this.isEmptyArray(inner) || inner.kind === this.kind.ObjectLiteralExpression && !(inner as Ast.ObjectLiteralExpression).properties.length;
  }

  /** `new Map()` or `new Set()` of the standard library, given nothing or an empty list. */
  protected isEmptyCollection(node: Ast.Node): boolean {
    const k = this.kind;
    const inner = this.skipOuter(node);
    if (inner.kind !== k.NewExpression) return false;
    const created = inner as Ast.NewExpression;
    const callee = this.skipOuter(created.expression);
    if (callee.kind !== k.Identifier || !['Map', 'Set', 'WeakMap', 'WeakSet'].includes((callee as Ast.Identifier).text)) return false;
    const declarations = this.symbolAt(callee)?.declarations ?? [];
    if (!this.outOfSight(declarations)) return false;
    const args = created.arguments ?? [];
    return !args.length || (args.length === 1 && (this.isEmptyLiteral(args[0]!) || this.isNullish(args[0]!)));
  }

  /** A value that may be any of several, none of which is untraceable schema data. */
  protected mergeValues(values: readonly Value[]): Value {
    if (values.length === 1) return values[0]!;
    // Values that each hold no data of a query (see `sealedHelper`): so does what they make together.
    if (values.length && values.every((value) => value !== CYCLE && value.sealed && !value.targets.length)) return { targets: EMPTY.targets, sealed: true };
    const targets: Target[] = [];
    let members: Map<string, Ast.Node[]> | undefined;
    let lazy: Map<string, (() => Value)[]> | undefined;
    let open = false;
    const results: (() => Value)[] = [];
    const computed: ComputedMember[] = [];
    for (const value of values) {
      targets.push(...value.targets);
      if (value.computed) computed.push(...value.computed);
      if (value.result) results.push(value.result);
      if (value.members) {
        members ??= new Map();
        for (const [name, nodes] of value.members) members.set(name, [...(members.get(name) ?? []), ...nodes]);
      }
      if (value.lazy) {
        lazy ??= new Map();
        for (const [name, get] of value.lazy) lazy.set(name, [...(lazy.get(name) ?? []), get]);
      }
      open ||= !!value.open || !!value.param;
    }
    if (results.length) {
      const result = lazyValue(() => this.mergeLost(results.map((get) => get())));
      return { ...this.mergeValues(values.map(({ result: _, ...value }) => value)), result };
    }
    if (lazy && members) {
      // Rare (an object literal or a call's result): read through both.
      for (const [name, nodes] of members) lazy.set(name, [...(lazy.get(name) ?? []), () => this.union(nodes)]);
      members = undefined;
    }
    const withComputed = computed.length ? { computed } : {};
    if (lazy) {
      const merged = new Map<string, Lazy<Value>>();
      for (const [name, gets] of lazy) merged.set(name, lazyValue(() => this.mergeLost(gets.map((get) => get()))));
      return { targets: this.withWritten(dedupeTargets(targets), undefined, merged, computed), lazy: merged, open, ...withComputed };
    }
    if (members) return { targets: this.withWritten(dedupeTargets(targets), members, undefined, computed), members, open, ...withComputed };
    return targets.length ? { targets: dedupeTargets(targets) } : EMPTY;
  }

  /** `mergeValues` for values that may be untraceable: then so is the whole. */
  protected mergeLost(values: readonly Value[]): Value {
    const lost = values.find((value) => value.why && !value.targets.length && !value.param && !value.members && !value.lazy);
    return lost ?? this.mergeValues(values);
  }

  /**
   * A plain object literal. Reads of its properties resolve to what they are written
   * as (`const view = { todo }; view.todo.text`); schema objects spread into it
   * (`{ ...todo, extra }`) are its targets, so other reads select on them.
   */
  private resolveObjectLiteral(literal: Ast.ObjectLiteralExpression): Value {
    const k = this.kind;
    const members = new Map<string, Ast.Node[]>();
    const lazy = new Map<string, Lazy<Value>>();
    const targets: Target[] = [];
    let param: ParamPath | undefined;
    let open = false;
    const computed: ComputedMember[] = [];
    for (const property of literal.properties) {
      if (property.kind === k.SpreadAssignment) {
        const spread = this.resolve((property as Ast.SpreadAssignment).expression);
        targets.push(...spread.targets);
        computed.push(...(spread.computed ?? []));
        for (const [name, nodes] of spread.members ?? []) members.set(name, [...nodes]);
        for (const [name, get] of spread.lazy ?? []) {
          lazy.set(name, get);
          members.delete(name);
        }
        if (spread.param && !param) param = spread.param;
        else if (spread.param) open = true;
        // A spread of an object that can hold no schema data (`{ ...readFilters(url) }`) adds none.
        else if (!spread.members && !spread.targets.length) open ||= !!spread.why || this.spreadMayHold((property as Ast.SpreadAssignment).expression);
        else open ||= !!spread.open;
        continue;
      }
      const key = (property as Ast.PropertyAssignment).name;
      const name = this.nameOfProperty(key);
      if (name === undefined) {
        if (key?.kind !== k.ComputedPropertyName || property.kind !== k.PropertyAssignment) {
          open = true;
          continue;
        }
        // `{ [key]: todo }`: a key the checker knows (`const key = 'a'`, `[-2]`) names the
        // property; one of several names may be any of them.
        const expression = (key as Ast.ComputedPropertyName).expression;
        const initializer = (property as Ast.PropertyAssignment).initializer;
        const names = this.computedNames(expression);
        if (names?.length === 1) {
          lazy.delete(names[0]!);
          members.set(names[0]!, [initializer]);
        } else computed.push({ key: expression, get: lazyValue(() => this.union([initializer])) });
        continue;
      }
      lazy.delete(name);
      if (property.kind === k.PropertyAssignment) members.set(name, [(property as Ast.PropertyAssignment).initializer]);
      else if (property.kind === k.ShorthandPropertyAssignment) members.set(name, [(property as Ast.ShorthandPropertyAssignment).name]);
      else {
        // A getter gives what it returns (`{ ...todo, get author() { return other.author; } }`); a method is code, not data.
        const returned = property.kind === k.GetAccessor ? this.returnedExpressions(property as Ast.GetAccessorDeclaration) : undefined;
        if (returned) members.set(name, returned);
        else members.delete(name);
      }
    }
    return {
      targets: this.withWritten(dedupeTargets(targets), members, lazy, computed), members, param, open, lazy: lazy.size ? lazy : undefined,
      computed: computed.length ? computed : undefined,
    };
  }

  /**
   * Whether a value provably did not come from a query: an object or array literal
   * whose parts that are typed as schema data are such values too, a `const` holding
   * one, or what `mock()` of `@tactiql/runtime/testing` returns. Passed where a fragment
   * is expected, it selects nothing. With `kept`, a `const` counts only where no module
   * puts anything into it (`listWriter`).
   */
  protected madeHere(expression: Ast.Node, depth = 0, kept = false): boolean {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (depth > 8) return false;
    const part = (value: Ast.Node) => !this.carriedAt(value).length || this.madeHere(value, depth + 1, kept);
    // `Array<Todo>()`, `new Array<Todo>()`: an empty list, as `[] as Todo[]` is.
    if ((node.kind === k.CallExpression || node.kind === k.NewExpression) && this.isEmptyArray(node)) return true;
    switch (node.kind) {
      case k.NullKeyword:
        return true;
      case k.Identifier: {
        if ((node as Ast.Identifier).text === 'undefined') return true;
        const declaration = this.declarationOf(node);
        if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return false;
        const variable = declaration as Ast.VariableDeclaration;
        if (!variable.initializer || !this.isConstName(variable.name)) return false;
        if (kept && this.host.listWriter(variable)) return false;
        // A collection made empty that nothing is put into or handed on from (`new Map<string, Todo[]>()`, copied by `new Map(empty)`).
        const initializer = this.skipOuter(variable.initializer);
        if (initializer.kind === k.NewExpression && this.isEmptyContainer(initializer) && variable.name.kind === k.Identifier) {
          return this.fillsOf(variable.name as Ast.Identifier, (variable.name as Ast.Identifier).text, undefined, true) === undefined;
        }
        return this.madeHere(variable.initializer, depth + 1, kept);
      }
      case k.ArrayLiteralExpression:
        return (node as Ast.ArrayLiteralExpression).elements.every((element) =>
          element.kind === k.SpreadElement ? this.madeHere((element as Ast.SpreadElement).expression, depth + 1, kept) : part(element));
      case k.ObjectLiteralExpression:
        return (node as Ast.ObjectLiteralExpression).properties.every((property) => {
          if (property.kind === k.SpreadAssignment) return this.madeHere((property as Ast.SpreadAssignment).expression, depth + 1, kept);
          if (property.kind === k.PropertyAssignment) return part((property as Ast.PropertyAssignment).initializer);
          if (property.kind === k.ShorthandPropertyAssignment) return part((property as Ast.ShorthandPropertyAssignment).name);
          return true; // methods and accessors: code
        });
      case k.CallExpression: {
        // A fixture in a signal, for a component that takes the signal of its data.
        const held = this.signalHeld(node);
        return held ? this.madeHere(held, depth + 1, kept) : this.isMockValue(node, depth);
      }
      case k.ConditionalExpression: {
        const conditional = node as Ast.ConditionalExpression;
        return this.madeHere(conditional.whenTrue, depth + 1, kept) && this.madeHere(conditional.whenFalse, depth + 1, kept);
      }
    }
    return this.isFunctionLiteral(node);
  }

  /**
   * An object the code writes of plain values and annotates with a schema type (`const start: PageInfo = { __typename:
   * 'PageInfo', hasNextPage: true }`, or `make(3)` of a function of this module that returns only such objects): it holds no
   * data of a query, so nothing is fetched for what is read of it. True when the receiver is one: each value of the object is
   * a string, number, boolean, null or undefined, and the const that holds it is only read by member (`start.endCursor`), so
   * nothing hands it on or writes data into it. A reason when it is such an object but that is not so, for the message;
   * undefined for any other value.
   */
  protected ownObject(receiver: Ast.Node): true | string | undefined {
    const k = this.kind;
    const parens = (node: Ast.Node): Ast.Node => {
      while (node.kind === k.ParenthesizedExpression) node = (node as Ast.ParenthesizedExpression).expression;
      return node;
    };
    const { TypeFlags } = this.host.backend.sync;
    const flags = TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.EnumLike |
      TypeFlags.Null | TypeFlags.Undefined;
    /** Why an object literal is not one of plain values; undefined when it is. */
    const plain = (object: Ast.ObjectLiteralExpression): string | undefined => {
      for (const property of object.properties) {
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
        if (!value) return `it has \`${this.shortText(property)}\`, which is no plain value`;
        const type = this.typeAt(value);
        const parts = type.flags & TypeFlags.Union ? (type as Sync.UnionType).getTypes() : [type];
        if (!parts.every((part) => part.flags & flags)) return `\`${this.shortText(property)}\` is no string, number or boolean`;
      }
      return undefined;
    };
    /** `make(3)`: a function of this module, with a declared return type, that returns objects written in its returns. */
    const made = (call: Ast.Node): { fn: FnNode; why: string | undefined } | undefined => {
      if (call.kind !== k.CallExpression || (call as Ast.CallExpression).arguments.some((argument) => argument.kind === k.SpreadElement)) return undefined;
      const callee = parens((call as Ast.CallExpression).expression);
      const declaration = callee.kind === k.Identifier ? this.declarationOf(callee) : undefined;
      if (!declaration || declaration.getSourceFile().fileName !== this.file) return undefined;
      const initializer = declaration.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
        ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      const fn = declaration.kind === k.FunctionDeclaration ? declaration as FnNode
        : initializer && this.isFunctionLiteral(parens(initializer)) ? parens(initializer) as FnNode : undefined;
      if (!fn?.type || !fn.body || (fn as Ast.FunctionDeclaration).asteriskToken ||
        fn.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword)) return undefined;
      const returns = this.returnsOf(fn).map(parens);
      if (!returns.length || returns.some((returned) => returned.kind !== k.ObjectLiteralExpression)) return undefined;
      return { fn, why: returns.map((returned) => plain(returned as Ast.ObjectLiteralExpression)).find((why) => why !== undefined) };
    };
    const node = parens(receiver);
    const direct = made(node);
    if (direct) {
      return direct.why === undefined ? true : `"${this.shortText(node)}" returns an object it writes, annotated as ${this.text(direct.fn.type!)}, ` +
        `but ${direct.why}, so it may hold data of a query. Drop the return type of "${this.text((node as Ast.CallExpression).expression)}": ` +
        'an object of the code\'s own is followed through each value written in it';
    }
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !variable.initializer) return undefined;
    const initializer = parens(variable.initializer);
    const call = initializer.kind === k.ObjectLiteralExpression ? undefined : made(initializer);
    if (!call && !(initializer.kind === k.ObjectLiteralExpression && variable.type)) return undefined;
    const name = (variable.name as Ast.Identifier).text;
    const what = call ? `what "${this.shortText(initializer)}" returns, annotated as ${this.text(call.fn.type!)}` : `annotated as ${this.text(variable.type!)}`;
    const drop = call ? `Drop the return type of "${this.text((initializer as Ast.CallExpression).expression)}"` : 'Drop the annotation';
    const refuse = (why: string) => `"${name}" is an object this code writes, ${what}, but ${why}, so it may hold data of a query. ${drop}: ` +
      'an object of the code\'s own is followed through each value written in it';
    if (!this.isConstName(variable.name)) return refuse('it is not a const');
    const why = call ? call.why : plain(initializer as Ast.ObjectLiteralExpression);
    if (why) return refuse(why);
    // Only read by member (`start.endCursor`), so nothing hands it on or writes into it. (By name: a use of the name in an inner
    // scope that declares it again is taken for a use of it, which refuses more, never less.)
    let scope: Ast.Node | undefined = variable.parent;
    while (scope && scope.kind !== k.Block && scope.kind !== k.SourceFile && !this.isFnNode(scope)) scope = scope.parent;
    let use: Ast.Node | undefined;
    const visit = (child: Ast.Node): void => {
      if (use) return;
      if (child.kind === k.Identifier && (child as Ast.Identifier).text === name && !same(child, variable.name) && !this.isDeclarationName(child)) {
        const access = child.parent;
        const read = access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, child);
        const written = read && !!access.parent && ((this.isAssignment(access.parent) && same(access.parent.left, access)) ||
          access.parent.kind === k.PrefixUnaryExpression || access.parent.kind === k.PostfixUnaryExpression || access.parent.kind === k.DeleteExpression);
        if (!read || written) use = written ? access! : child;
        return;
      }
      child.forEachChild(visit);
    };
    scope?.forEachChild(visit);
    if (!use) return true;
    const at = use.parent ?? use;
    return refuse(`it is ${use.kind === k.PropertyAccessExpression ? 'written' : 'handed on'} at ${this.host.position(use)} (\`${this.shortText(at)}\`)`);
  }

  /** What `signal(x)` of `@preact/signals` holds: `x`, directly or through a `const` of this module. */
  protected signalHeld(expression: Ast.Node, depth = 0): Ast.Node | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind === k.Identifier && depth < 8) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return undefined;
      const variable = declaration as Ast.VariableDeclaration;
      return variable.initializer && this.isConstName(variable.name) ? this.signalHeld(variable.initializer, depth + 1) : undefined;
    }
    if (node.kind !== k.CallExpression) return undefined;
    const call = node as Ast.CallExpression;
    if (this.branchName(call.expression) !== 'signal' || call.arguments.length !== 1) return undefined;
    const target = this.calleeTarget(call.expression, 'literal');
    return target?.symbol && this.fromSignals(target.symbol) ? call.arguments[0] : undefined;
  }

  /**
   * What `mock()` returned: the call, or a `const` of this module holding it, a list of
   * them (also spread), or what a function of the project that returns only such values
   * returns (a test's helper, `makeTodo('x')`), also for each item (`Array.from({ length: 2 }, () => makeTodo())`).
   */
  protected isMockValue(expression: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    const node = this.skipOuter(expression.kind === k.SpreadElement ? (expression as Ast.SpreadElement).expression : expression);
    if (node.kind === k.CallExpression) {
      const held = this.signalHeld(node);
      if (held) return this.isMockValue(held, depth + 1);
      if (this.isMock(node as Ast.CallExpression)) return true;
      if (depth > 6) return false;
      const call = node as Ast.CallExpression;
      const returnsMocks = (fn: FnNode | undefined) => {
        const returns = fn && fn.body ? this.returnsOf(fn) : [];
        return returns.length > 0 && returns.every((returned) => this.isMockValue(returned, depth + 1));
      };
      // Made for each item: `Array.from(…, (_, i) => makeTodo())`, `ids.map((id) => mock<Todo>({ id }))`.
      const member = this.calleeMember(call.expression);
      if (member && (member.name === 'map' || member.name === 'flatMap' || (member.name === 'from' && this.text(member.receiver) === 'Array'))) {
        const callback = call.arguments[member.name === 'from' ? 1 : 0];
        return !!callback && returnsMocks(this.functionFromExpression(callback));
      }
      const fn = this.calleeFunction(call);
      return !!fn && !isExternalPath(fn.getSourceFile().fileName) && returnsMocks(fn);
    }
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      return this.isMockValue(conditional.whenTrue, depth + 1) && this.isMockValue(conditional.whenFalse, depth + 1);
    }
    if (node.kind === k.NullKeyword || (node.kind === k.Identifier && (node as Ast.Identifier).text === 'undefined')) return true;
    // (A list of none is one the code may fill: not a fixture.)
    if (node.kind === k.ArrayLiteralExpression) {
      return (node as Ast.ArrayLiteralExpression).elements.length > 0 && (node as Ast.ArrayLiteralExpression).elements.every((element) =>
        this.isMockValue(element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element, depth + 1));
    }
    if (node.kind !== k.Identifier || depth > 8) return false;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return false;
    const variable = declaration as Ast.VariableDeclaration;
    return !!variable.initializer && this.isConstName(variable.name) && this.isMockValue(variable.initializer, depth + 1);
  }

  /** A call of `mock()` from `@tactiql/runtime/testing`, recognised by the module that declares it. */
  protected isMock(call: Ast.CallExpression, name = 'mock'): boolean {
    const target = this.calleeTarget(call.expression);
    if (!target?.symbol || target.symbol.name !== name) return false;
    return target.symbol.declarations.some((declaration) => (tactiqlPackageOf(declaration.path) === '@tactiql/runtime' && MOCK_FILE.test(declaration.path)) ||
      this.declaredInModule(declaration, MOCK_MODULE));
  }

  /** Whether a declaration is inside `declare module '<name>'` with a name `pattern` matches. */
  private declaredInModule(handle: Sync.Symbol['declarations'][number], pattern: RegExp): boolean {
    const k = this.kind;
    for (let node: Ast.Node | undefined = handle.resolve(); node; node = node.parent) {
      if (node.kind !== k.ModuleDeclaration) continue;
      const name = (node as Ast.ModuleDeclaration).name;
      if (name.kind === k.StringLiteral && pattern.test((name as Ast.StringLiteral).text)) return true;
    }
    return false;
  }

  /** Whether what a spread copies may hold schema data, by its type: loosely typed values may hold anything. */
  private spreadMayHold(expression: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(expression);
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.IndexedAccess | TypeFlags.Conditional)) return true;
    return this.carriedAt(expression).length > 0 || this.typeHolds(type) || this.indexHolds(this.checker.getNonNullableType(type));
  }

  /**
   * Reading a property of a value that is not typed as schema data: a member of an
   * object literal, a field of schema data typed structurally (`{ text: string }`, a
   * rest element, a copy), or a deeper part of a plain props parameter.
   */
  protected memberOf(base: Value, name: string, access: Ast.Node, receiver: Ast.Node | undefined): Value {
    const nodes = base.members?.get(name);
    if (nodes) return this.union(nodes);
    const lazy = base.lazy?.get(name);
    if (lazy) return lazy();
    // A property under a key the compiler cannot name may be this one.
    if (base.computed) {
      return this.mergeLost([...base.computed.map((member) => member.get()), this.memberOf({ ...base, computed: undefined }, name, access, receiver)]);
    }
    // A box of schema data (`Record<string, Todo[]>`, what `Object.groupBy` returns) has its own keys, whatever fields its items have: `groups.done`.
    // (`Pick<Todo, 'author'>` is not one: its `author` is the schema's field.)
    const box = !!receiver && (() => {
      const type = this.withoutNullish(this.typeAt(receiver));
      if (this.facts.direct(type).length || this.facts.isList(type) || !this.heldTypenames(type).length) return false;
      // (Nor a copy a library computes of the data, `mergeRight(todo, extra).text`: its keys are the data's.)
      const copied = this.skipOuter(receiver);
      if (copied.kind === this.kind.CallExpression && Array.isArray(this.libraryCopy(copied as Ast.CallExpression))) return false;
      const property = this.facts.propertySymbol(type, name);
      return !property?.declarations.some((handle) => handle.path === this.host.generatedPath);
    })();
    if (base.targets.length && !box && (name === '__typename' || this.schema.isFieldName(name))) {
      const typenames = [...new Set(base.targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))].sort();
      if (typenames.some((typename) => name === '__typename' || this.schema.field(typename, name)) && !(receiver && this.isListValue(receiver))) {
        return this.fieldValue(this.selectField(base.targets, typenames, name, access), access);
      }
    }
    if (base.param) return this.paramMember(base.param, name, access);
    if (base.open) return { targets: EMPTY.targets, why: `"${name}" may come from a spread the compiler cannot follow` };
    // A box a library made of schema data (`Object.groupBy(todos, ...).OPEN`): what it
    // holds under any name are the objects it was given.
    if (base.targets.length && !base.members && !base.lazy && receiver && !this.facts.direct(this.typeAt(receiver)).length) {
      const typenames = this.heldTypenames(this.typeAt(access));
      const targets = typenames.length ? this.compatible(base.targets, typenames) : [];
      if (targets.length) return { targets };
    }
    // Whatever made the object untraceable makes its properties so too.
    if (base.why && !base.targets.length && !base.members && !base.lazy) return { targets: EMPTY.targets, why: base.why };
    return EMPTY;
  }

  protected isListValue(node: Ast.Node): boolean {
    const type = this.checker.getNonNullableType(this.typeAt(node));
    return this.facts.isList(type);
  }

  /**
   * The class `new` is given under another name in a `const` of this file, as written: `const B = Bag` (what `Bag` names),
   * `const { Bag: B } = await import('qalib')` (the module's member). `symbol` itself where it is no such name: one of
   * several (`flag ? Bag : Mine`), a `let`, one whose annotation says another class than it is set to.
   */
  private namedClass(expression: Ast.Node, symbol: Sync.Symbol | undefined): Sync.Symbol | undefined {
    const k = this.kind;
    let at = this.skipOuter(expression);
    for (let step = 0; step < 4 && symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Variable && at.kind === k.Identifier; step++) {
      const local = this.declarationOf(at);
      const bound = local && (local.kind === k.VariableDeclaration || local.kind === k.BindingElement) ? (local as Ast.VariableDeclaration | Ast.BindingElement).name : undefined;
      if (!local || !bound || local.getSourceFile().fileName !== this.file || !this.isConstName(bound)) return symbol;
      let named: Sync.Symbol | undefined;
      if (local.kind === k.VariableDeclaration && (local as Ast.VariableDeclaration).initializer) {
        at = this.skipOuter((local as Ast.VariableDeclaration).initializer!);
        if (at.kind !== k.Identifier && at.kind !== k.PropertyAccessExpression) return symbol;
        named = this.symbolAt(this.nameNodeOf(at) ?? at);
      } else if (local.kind === k.BindingElement && local.parent?.kind === k.ObjectBindingPattern && !(local as Ast.BindingElement).dotDotDotToken &&
          local.parent.parent?.kind === k.VariableDeclaration && (local.parent.parent as Ast.VariableDeclaration).initializer) {
        const property: Ast.Node | undefined = (local as Ast.BindingElement).propertyName ?? (local as Ast.BindingElement).name;
        const key = property?.kind === k.Identifier ? (property as Ast.Identifier).text : undefined;
        if (!property || !key) return symbol;
        named = this.checker.getPropertyOfType(this.typeAt((local.parent.parent as Ast.VariableDeclaration).initializer!), key);
        at = property;
      } else return symbol;
      if (!named) return symbol;
      symbol = named.flags & this.host.backend.sync.SymbolFlags.Alias ? this.facts.aliased(named) : named;
    }
    return symbol;
  }

  private resolveUncached(node: Ast.Node): Value {
    const k = this.kind;
    switch (node.kind) {
      case k.Identifier: {
        const declaration = this.declarationOf(node);
        if (!declaration) return EMPTY;
        // A live query, in this module or another: its data is read through fragments of this module.
        if (this.looksLive(declaration) && this.signalSites().get(keyOf(node))?.live) return this.liveValue(node);
        // A module-level alias of a live query or its signal, of another module.
        const alias = this.signalSites().get(keyOf(node));
        if (alias?.live && alias.path) return alias.path.reduce((value, member) => value.lazy?.get(member)?.() ?? EMPTY, this.liveValue(node));
        if (declaration.getSourceFile().fileName !== this.file) return this.foreignComputedValue(node) ?? EMPTY;
        return this.resolveDeclaration(declaration);
      }
      case k.PropertyAccessExpression: {
        const access = node as Ast.PropertyAccessExpression;
        // A live query or a computed signal of another module, as a member of a namespace import.
        const site = access.name.kind === k.Identifier ? this.signalSites().get(keyOf(access.name)) : undefined;
        if (site) return site.live ? this.liveValue(access.name) : (this.foreignComputedValue(access.name) ?? EMPTY);
        return this.resolveMember(access, access.expression, access.name.text);
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        if (this.facts.direct(this.typeAt(access.expression)).length) {
          const keys = this.keysOf(access.argumentExpression, access);
          return keys ? this.unionValues(keys.map((key) => this.resolveMember(access, access.expression, key))) : EMPTY;
        }
        if (!this.isListValue(access.expression)) {
          // `({ ...todo })[key]`, `holder['todo']`: the member, or each member the key can name.
          const keys = this.keysOf(access.argumentExpression, access, false);
          if (keys) return this.mergeValues(keys.map((key) => this.resolveMember(access, access.expression, key)));
          const base = this.resolve(access.expression);
          if (base.members || base.lazy) {
            // (Beside those written by name, data put in under a key, `by[todo.id] = todo`, also a copy, `{ ...todo, text }`,
            // whose own members are the item's, not the record's.)
            const held = base.targets.length ? this.heldTypenames(this.typeAt(access)) : [];
            return this.mergeValues([
              ...(held.length && this.compatible(base.targets, held).length ? [base] : []),
              ...[...(base.members?.values() ?? [])].map((nodes) => this.union(nodes)),
              ...[...(base.lazy?.values() ?? []), ...(base.computed ?? []).map((member) => member.get)].map((member) => member()),
            ]);
          }
          // Schema data typed so that any key may be read (`(todo as unknown as Record<string, User>)[key]`): what the
          // access is typed to hold is no type of the data, so it is a field of it, but which one the key does not say.
          // (A record of lists, `rec[key]` of `Record<string, Todo[]>`, holds the data's own types: its items.)
          if (base.targets.length && !base.page && !base.feed && base !== CYCLE) {
            const held = this.heldTypenames(this.typeAt(access));
            if (held.length && !this.compatible(base.targets, held).length) {
              return { targets: EMPTY.targets, why: `"${this.text(access)}" reads a property of schema data by "${this.text(access.argumentExpression)}": the key does not name the property the compiler should follow` };
            }
            // The data cast to a type that holds none of it (`(todo as unknown as Record<string, unknown>)[key]`): a field of
            // it, by a key the compiler cannot tell (TACTIQL1013), not the data itself.
            if (!held.length && !this.typeHolds(this.withoutNullish(this.typeAt(access))) && this.castFromData(access.expression)) {
              this.keysOf(access.argumentExpression, access);
              return { targets: EMPTY.targets, why: REPORTED };
            }
          }
        }
        // Indexing into a list keeps reading from the same selection.
        const list = this.resolve(access.expression);
        // (Read while what is put into it is resolved: `rec[key] = [...(rec[key] ?? []), todo]`.)
        if (list.page || list === CYCLE) return list;
        // A feed in a list or tuple (`[feed, remove]`): each element may be it.
        if (list.feed || list.lazy?.has('pages')) return list;
        // An item of a list the function is given (`b[index]` of `b: readonly B[]`): what the caller passes for it.
        if (list.param && !list.targets.length && !list.members && !list.lazy) return { targets: EMPTY.targets, param: list.param };
        return list.targets.length || !list.why ? { targets: list.targets } : { targets: EMPTY.targets, why: list.why, lost: list.lost };
      }
      case k.CallExpression:
        return this.resolveCall(node as Ast.CallExpression);
      case k.TaggedTemplateExpression:
        return this.resolveTagged(node as Ast.TaggedTemplateExpression);
      case k.NewExpression: {
        // A built-in container (`new Map(entries)`, `new Set(list)`) holds what it is given.
        const construct = node as Ast.NewExpression;
        let symbol = this.symbolAt(this.nameNodeOf(construct.expression) ?? construct.expression);
        // (A class imported by name, `new Fuse(rows)`: where it is declared, not the import.)
        if (symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.facts.aliased(symbol);
        // (A class under another name in a `const`, `const B = Bag`, `const { Bag } = await import('qalib')`: the class it
        // names, as written. Not one of several, `flag ? Bag : Mine`, nor what an annotation says, `const B: typeof Bag = Mine`.)
        symbol = this.namedClass(construct.expression, symbol);
        const declarations = symbol?.declarations ?? [];
        if (!this.outOfSight(declarations)) return EMPTY;
        // A copy of a collection made empty here that nothing is put into or handed on from (`new Map(empty)`): empty too.
        // (What is put into the copy itself is the copy's: see `fillsOf`.)
        const copied = this.isContainer(construct) && construct.arguments?.length === 1 ? this.skipOuter(construct.arguments[0]!) : undefined;
        const held = copied?.kind === k.Identifier ? this.declarationOf(copied) : undefined;
        if (held?.kind === k.VariableDeclaration && held.getSourceFile().fileName === this.file && (held as Ast.VariableDeclaration).name.kind === k.Identifier &&
            (held as Ast.VariableDeclaration).initializer && this.isEmptyContainer(this.skipOuter((held as Ast.VariableDeclaration).initializer!)) &&
            this.fillsOf((held as Ast.VariableDeclaration).name as Ast.Identifier, this.text(copied!), undefined, true) === undefined) return EMPTY;
        return this.libraryResult(construct, undefined);
      }
      case k.AsExpression:
      case k.TypeAssertionExpression: {
        const erased = this.erasure(node);
        if (erased) return { targets: EMPTY.targets, why: erased };
        return this.resolve((node as Ast.AsExpression).expression);
      }
      case k.ParenthesizedExpression:
      case k.NonNullExpression:
      case k.SatisfiesExpression:
      case k.AwaitExpression:
      case k.SpreadElement:
        return this.resolve((node as Ast.ParenthesizedExpression).expression);
      case k.ConditionalExpression: {
        const conditional = node as Ast.ConditionalExpression;
        return this.union([conditional.whenTrue, conditional.whenFalse], true);
      }
      case k.BinaryExpression: {
        const binary = node as Ast.BinaryExpression;
        switch (binary.operatorToken.kind) {
          case k.AmpersandAmpersandToken:
          {
            // `viewer && { viewer }`: an object is never falsy, so the value is the right side (or a missing left one).
            // Of a chain (`arg.on && todo && { todo }`), each operand that may be falsy.
            const falsy = this.falsyOperands(binary.left);
            return falsy.length ? this.union([...falsy, binary.right]) : this.resolve(binary.right);
          }
          case k.QuestionQuestionToken:
          case k.BarBarToken:
          case k.QuestionQuestionEqualsToken:
          case k.BarBarEqualsToken:
          case k.AmpersandAmpersandEqualsToken:
            return this.union([binary.left, binary.right]);
          case k.CommaToken:
          case k.EqualsToken:
            return this.resolve(binary.right);
        }
        return EMPTY;
      }
      case k.ArrayLiteralExpression: {
        const elements = (node as Ast.ArrayLiteralExpression).elements;
        // (A string or a number in it holds no data: `[item.id, item]` is what `item` is.)
        const data = (element: Ast.Node) => element.kind === k.SpreadElement || !this.primitiveType(this.constraintOf(this.typeAt(element)));
        const items = this.union(elements.filter(data));
        // A list of objects the code makes (`[{ open, closed }]`): each item has their members, as for `todos.map((todo) => ({ todo }))`.
        // (An element may be a `const` of this module that holds one and is only placed, `[open, closed]`: see `placedObject`.)
        const made = elements.length > 0 && elements.every((element) => this.skipOuter(element).kind === k.ObjectLiteralExpression || this.placedObject(element));
        if (made && (items.members || items.lazy) && !items.targets.length) return { ...items, page: true };
        // A tuple of what a function is given (`[item, b[index]!]` in `zip<A, B>(a, b)`): one value holds one parameter, so
        // each position is kept as a member of its own, which callers read by position (`([todo, author]) => ...`).
        if (elements.length > 1 && elements.every((element) => element.kind !== k.SpreadElement) &&
            this.checker.isTupleType(this.withoutNullish(this.typeAt(node))) && elements.filter((element) => data(element) && this.resolve(element).param).length > 1) {
          return { targets: items.targets, members: new Map(elements.map((element, index) => [String(index), [element]])) };
        }
        return items;
      }
      case k.ObjectLiteralExpression:
        return this.resolveObjectLiteral(node as Ast.ObjectLiteralExpression);
    }
    return EMPTY;
  }

  /** The operands of `a && b && …` whose value may be the chain's when it is falsy: not those that are never falsy. */
  private falsyOperands(node: Ast.Node): Ast.Node[] {
    const inner = this.skipOuter(node);
    if (inner.kind === this.kind.BinaryExpression && (inner as Ast.BinaryExpression).operatorToken.kind === this.kind.AmpersandAmpersandToken) {
      return [...this.falsyOperands((inner as Ast.BinaryExpression).left), ...this.falsyOperands((inner as Ast.BinaryExpression).right)];
    }
    return this.neverFalsy(node) ? [] : [node];
  }

  /** Whether a value is an object (or function) whenever it is not `null` or `undefined`: then it is never falsy. */
  private neverFalsy(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.withoutNullish(this.typeAt(node));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.length > 0 && members.every((member) => !!(member.flags & (TypeFlags.Object | TypeFlags.NonPrimitive)));
  }

  /**
   * Whether an expression is schema data cast through another type (`todo as unknown as Record<string, unknown>`), or a
   * `const` of this module that holds one: what a key reads of it is a field of the data.
   */
  protected castFromData(expression: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    let node = expression;
    let casts = 0;
    for (;;) {
      if (node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression) node = (node as Ast.ParenthesizedExpression).expression;
      else if (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) {
        casts++;
        node = (node as Ast.AsExpression).expression;
      } else break;
    }
    // (Cast once, `todo as Record<string, unknown>`, the data is handed to that type where it is cast: see `sink`.)
    if (casts) return casts > 1 && this.carriedAt(node).length > 0;
    if (node.kind !== k.Identifier || depth > 2) return false;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile() !== this.sourceFile || !this.isConstName((declaration as Ast.VariableDeclaration).name) ||
        (declaration as Ast.VariableDeclaration).type) return false;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    return !!initializer && this.castFromData(initializer, depth + 1);
  }

  /**
   * The field names a computed key can stand for: a literal, or an expression typed as
   * a string literal or a union of them (each is selected). Any other key on schema
   * data is an error, since the compiler cannot tell which field is read.
   */
  protected keysOf(expression: Ast.Node, at: Ast.Node, report = true): string[] | undefined {
    const literal = this.literalKey(expression);
    if (literal !== undefined) return [literal];
    // Cast to one name (`row[key as 'text']`): what the key is without the cast, which any name may be.
    const real = this.castToOneName(expression);
    const keys = this.keysOfType(real ?? expression, at, report, real && this.checker.typeToString(this.typeAt(expression)));
    // A key whose type names many fields, or one that brings a selection or a list: see `reportWideKey`.
    if (report && keys && !this.typeDispatchedBy.has(expression)) this.reportWideKey(expression, at, keys);
    return keys;
  }

  /**
   * A key that is some name, cast to a single one: `column.key as 'text'`, or a `const` holding that. Whoever knows it is
   * `'text'` writes `.text`: the cast is there to have the read typed as text (`a[key as 'text'].localeCompare(...)`), and the
   * key may be any other. Returns what is cast. A cast to several names (`value as 'text' | 'done'` of a `<select>`) says
   * which the key can be, and is believed.
   */
  private castToOneName(expression: Ast.Node, depth = 0): Ast.Node | undefined {
    const k = this.kind;
    let node = expression;
    while (node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression || node.kind === k.SatisfiesExpression) node = (node as Ast.ParenthesizedExpression).expression;
    if (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) {
      const cast = this.skipOuter(node);
      return this.typeAt(node).isStringLiteralType() && !this.typeAt(cast).isStringLiteralType() ? cast : undefined;
    }
    if (node.kind !== k.Identifier || depth > 2) return undefined;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile() !== this.sourceFile || (declaration as Ast.VariableDeclaration).type ||
        !this.isConstName((declaration as Ast.VariableDeclaration).name)) return undefined;
    const { initializer } = declaration as Ast.VariableDeclaration;
    return initializer && this.castToOneName(initializer, depth + 1);
  }

  /** Where `reportWideKey` said a key names too many fields: the key, the type it suggests, the line (a value taken by it is said by `checkSerialized`). */
  protected narrowedKeys = new Map<string, { key: string; narrow: string; line: number }>();

  /** Keys `keysOfType` took from the calls of a function (`keysPassed`), not from the key's type. */
  private typeDispatchedBy = new WeakSet<Ast.Node>();

  /**
   * A key typed so that it can name an object or list field, or more than `WIDE_KEY` fields (`k: keyof Todo`):
   * each is selected, lists whole, for every read. A warning, not a refusal: what is followed does not change.
   */
  private reportWideKey(expression: Ast.Node, at: Ast.Node, keys: readonly string[]): void {
    const k = this.kind;
    const receiver = at.kind === k.ElementAccessExpression ? (at as Ast.ElementAccessExpression).expression : at.parent;
    if (!receiver) return;
    const typenames = this.facts.direct(this.typeAt(receiver));
    if (!typenames.length) return;
    const fields = [...new Set(keys)].filter((key) => key !== '__typename' && typenames.some((typename) => this.schema.field(typename, key)));
    const heavy = fields.filter((key) => typenames.some((typename) => {
      const field = this.schema.field(typename, key);
      if (!field) return false;
      const type = getNullableType(field.type);
      return isListType(type) || this.schema.isComposite(getNamedType(type).name);
    }));
    // One field it can name costs what reading it by name does (`todo[k]` with `k: 'author'` is `todo.author`).
    if (fields.length <= 1 || (!heavy.length && fields.length <= WIDE_KEY)) return;
    // (The example names leave out fields that take arguments, which no key can read: TACTIQL1002.)
    const plain = fields.filter((key) => typenames.every((typename) => !this.schema.field(typename, key)?.args.length));
    const light = plain.filter((key) => !heavy.includes(key));
    // (And deprecated ones, where others are: an example typed so would be reported again, TACTIQL1372.)
    const examples = this.schema.keyExamples(typenames, light);
    const narrow = (examples.length ? examples.slice(0, 3) : light.length ? light.slice(0, 3) : (plain.length ? plain : fields).slice(0, 1)).map((key) => `'${key}'`).join(' | ');
    this.narrowedKeys.set(keyOf(at), { key: this.text(expression), narrow, line: this.lineOf(at) });
    this.report('warning', codes.wideKey, at,
      `"${this.text(at)}" can read ${fields.length} fields of ${typenames.join(' or ')} by "${this.text(expression)}" (${fields.join(', ')}), so each is selected wherever this is read` +
      (heavy.length ? `, ${heavy.map((name) => `"${name}"`).join(', ')} with ${heavy.length === 1 ? 'its' : 'their'} key fields and what is read from ${heavy.length === 1 ? 'it' : 'them'}, a list for every item` : '') +
      `. Type the key as the names of the fields it reads (for example ${narrow}), or read each field by name.`,
      { recipe: 'narrow-key' });
  }

  /** (`cast`: the one name the code casts the key to, see `castToOneName`.) */
  private keysOfType(expression: Ast.Node, at: Ast.Node, report: boolean, cast?: string): string[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(expression);
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const keys: string[] = [];
    // Literal types: a string or number literal, each member of a union of them.
    const literals = (type: Sync.Type): string[] | undefined => {
      const each = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
      const out: string[] = [];
      for (const one of each) {
        if (one.flags & TypeFlags.StringLiteral) out.push((one as Sync.StringLiteralType).value);
        else if (one.flags & TypeFlags.NumberLiteral) out.push(String((one as Sync.NumberLiteralType).value));
        else return undefined;
      }
      return out;
    };
    let passed: string[] | null | undefined;
    for (const member of members) {
      const literal = member.flags & TypeFlags.TypeParameter ? undefined : literals(member);
      if (literal) {
        keys.push(...literal);
        continue;
      }
      // A parameter of a function of the project (`by(key)` returning `(todo) => todo[key]`, also generic): what its calls pass.
      passed ??= this.keysPassed(expression) ?? null;
      if (passed) {
        this.typeDispatched = true;
        this.typeDispatchedBy.add(expression);
        return passed;
      }
      // `<K extends 'text' | 'id'>(key: K)` passed what the compiler cannot tell: what its constraint allows.
      const constraint = member.flags & TypeFlags.TypeParameter ? this.constraintOf(member) : undefined;
      const allowed = constraint && constraint !== member ? literals(constraint) : undefined;
      if (allowed) keys.push(...allowed);
      else {
        if (report) this.report('error', codes.computedKey, at,
          `Cannot tell which field "${this.text(at)}" reads: the key "${this.text(expression)}" is not a string literal or a union of them${cast ? `, and the cast to ${cast} does not make it that name` : ''}. ` +
          `Read the field by name (x.${'name'}), or type the key as the field names it can be ('id' | 'name').`,
          { recipe: this.skipOuter(expression).kind === this.kind.Identifier && this.declarationOf(this.skipOuter(expression) as Ast.Identifier)?.kind === this.kind.Parameter
            ? 'type-key' : 'read-by-name' });
        return undefined;
      }
    }
    return keys;
  }

  /**
   * The keys the calls of a function pass for its parameter `expression` names: undefined
   * unless every reference to the function is a call passing a key the compiler can tell
   * (see `Compiler.keysPassed`), and the function never assigns the parameter.
   */
  protected keysPassed(expression: Ast.Node): string[] | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind !== k.Identifier) return undefined;
    const parameter = this.declarationOf(node);
    if (parameter?.kind !== k.Parameter || (parameter as Ast.ParameterDeclaration).dotDotDotToken || (parameter as Ast.ParameterDeclaration).name.kind !== k.Identifier) return undefined;
    const fn = parameter.parent;
    if (!fn || !this.isFnNode(fn) || !fn.body || isExternalPath(fn.getSourceFile().fileName)) return undefined;
    const name = ((parameter as Ast.ParameterDeclaration).name as Ast.Identifier).text;
    let assigned = false;
    const visit = (child: Ast.Node): void => {
      if (assigned) return;
      const target = this.isAssignment(child) ? child.left
        : child.kind === k.PrefixUnaryExpression || child.kind === k.PostfixUnaryExpression ? (child as Ast.PrefixUnaryExpression).operand : undefined;
      const inner = target && this.skipOuter(target);
      if (inner?.kind === k.Identifier && (inner as Ast.Identifier).text === name) assigned = true;
      else child.forEachChild(visit);
    };
    visit(fn.body);
    if (assigned) return undefined;
    return this.host.keysPassed(fn, fn.parameters.indexOf(parameter as Ast.ParameterDeclaration));
  }

  /** The keys a call passes at `index` (its default, `fallback`, where it passes none), for `Compiler.keysPassed`; undefined for one the compiler cannot tell. */
  keysAt(call: Ast.CallExpression, index: number, fallback: Ast.Node | undefined): string[] | undefined {
    const args = call.arguments.slice(0, index + 1);
    if (args.some((arg) => arg.kind === this.kind.SpreadElement)) return undefined;
    const arg = call.arguments[index];
    if (!arg) return fallback ? this.keysOf(fallback, fallback, false) : undefined;
    return this.keysOf(arg, arg, false);
  }

  protected unionValues(values: readonly Value[]): Value {
    if (values.length === 1) return values[0]!;
    const targets = values.flatMap((value) => value.targets);
    return targets.length ? { targets: dedupeTargets(targets) } : EMPTY;
  }

  protected resolveMember(access: Ast.Node, receiver: Ast.Node, name: string): Value {
    const type = this.typeAt(receiver);
    const typenames = this.facts.direct(type);
    if (typenames.length) {
      if (name !== '__typename' && !typenames.some((typename) => this.schema.field(typename, name))) {
        // A member the code gave a copy of the data (`owner` of `{ ...todo, owner: viewer }`, also of a list of them): what it is written as.
        const added = this.mayCarry(access) ? this.addedMember(this.resolve(receiver), name) : undefined;
        if (added) return added;
        // `Todo & { name: string }`: the property is typed, but no schema type the value is has it.
        if (!this.schema.isFieldName(name) || !this.facts.propertySymbol(this.checker.getNonNullableType(type), name)) return EMPTY;
        return this.impossibleRead(this.resolve(receiver), access, receiver, name, typenames);
      }
      const { cycles, heldPartials, unknownYet } = this;
      const base = this.resolve(receiver);
      // Read inside what sets the binding it is read of (`t = list.find((r) => r.id === t.id) ?? t`), before all of it is
      // known: judged where the read is resolved for itself, once it is. (A state read before it was known, and known by now,
      // is not partial: `draft.text` of a hook's state, worked out for this read.)
      const partial = (this.inRounds && this.cycles !== cycles) || (this.heldPartials !== heldPartials && this.statesResolving.size > 0);
      if (partial && !base.targets.length) return this.unknownYet !== unknownYet && this.saysNothingYet(base) ? CYCLE : base.why ? { targets: EMPTY.targets, why: base.why } : EMPTY;
      if (!base.targets.length) {
        // An object the code writes of plain values, annotated with a schema type: nothing to fetch (see `ownObject`).
        const own = base.why ? undefined : this.ownObject(receiver);
        if (own === true) return EMPTY;
        this.untraceable(receiver, own ?? base.why, access, name, base.lost);
        // What is read from data whose error is reported already only repeats it.
        return base.why === REPORTED ? { targets: EMPTY.targets, why: REPORTED } : EMPTY;
      }
      // A type the targets cannot be (`isUser(todo)` on a Todo): reading it selects nothing.
      if (name !== '__typename' && !base.targets.some((target) =>
        this.schema.possibleTypes(target.set.type).some((typename) => typenames.includes(typename) && this.schema.field(typename, name)))) {
        if (partial) return CYCLE;
        return this.impossibleRead(base, access, receiver, name, typenames);
      }
      const field = this.fieldValue(this.selectField(base.targets, typenames, name, access), access);
      // (And an object written in a copy of the data, `{ ...todo, author: { ...todo.author, todos: others } }`, by its members.)
      const written = this.writtenAnew(base.targets, name);
      return written?.members || written?.lazy || written?.computed ? this.mergeLost([written, field]) : field;
    }
    // A member the project adds to a library type (a getter of a patched prototype): its code is not seen.
    if (access.kind === this.kind.PropertyAccessExpression && this.reportAddedMember(access as Ast.PropertyAccessExpression)) {
      return { targets: EMPTY.targets, why: REPORTED };
    }
    const base = this.resolve(receiver);
    // Schema data a container gave back typed loosely, read by a field's name through a type of the code's (`as { author:
    // ... }`): the field is the data's, and not fetched (see `heldLoosely`).
    if (!base.targets.length && base.why && this.looseWhys.has(base.why) && this.schema.isFieldName(name)) {
      this.untraceable(receiver, base.why, access, name, base.lost);
      return { targets: EMPTY.targets, why: REPORTED };
    }
    const member = this.memberOf(base, name, access, receiver);
    if (!member.targets.length && this.schema.isFieldName(name) && this.takenForNull(receiver, type)) {
      this.untraceable(receiver, `the type checker takes "${this.text(receiver)}" for null here, as it does not see what another function assigns to it. ` +
        `Assign it in a loop of this function (for...of), or name its type where it is read (${this.text(receiver)} as ` +
        `${this.checker.typeToString(this.typeAt((this.declarationOf(this.skipOuter(receiver)) as Ast.VariableDeclaration).name))})`, access, name);
      return { targets: EMPTY.targets, why: REPORTED };
    }
    // Narrowed to `never` (`isUser(todo)` with a Todo): the checker says so too, but a
    // field read there must not be fetched for nothing silently.
    if (type.flags & this.host.backend.sync.TypeFlags.Never && !member.targets.length && this.schema.isFieldName(name)) {
      return this.impossibleRead(base, access, receiver, name, undefined);
    }
    const refOf = (): Ast.Node | undefined =>
      name === 'current' && this.skipOuter(receiver).kind === this.kind.Identifier ? this.declarationOf(this.skipOuter(receiver)) : undefined;
    if (!member.targets.length && !member.param && !member.members && !member.lazy && (name === 'current' || name === 'value')) {
      // A ref or a store: whatever it holds was put there in some earlier render. (Declared by a library, React's
      // `RefObject`: a property of that name of the project's own type, `{ value: Todo }`, is no ref.)
      const symbol = access.kind === this.kind.PropertyAccessExpression ? this.symbolAt((access as Ast.PropertyAccessExpression).name) : undefined;
      const declared = !symbol || !symbol.declarations.length || symbol.declarations.some((handle) => isExternalPath(handle.path));
      // `ref.current` of a `const ref = useRef(...)` of a component set and read there: what is assigned to it (see `heldRef`).
      const ref = declared ? refOf() : undefined;
      const held = ref?.kind === this.kind.VariableDeclaration ? this.heldRef(ref as Ast.VariableDeclaration) : undefined;
      if (held) return held;
      if (declared && (this.carriedAt(access).length || this.typeHolds(this.typeAt(access)))) {
        // Unless what it is read from cannot be traced for a reason of its own (`set.values().next().value`).
        return { targets: EMPTY.targets, why: member.why ?? base.why ?? this.acrossRenders(`"${this.text(access)}"`) };
      }
    } else if (name === 'current' && (member.targets.length || member.members || member.lazy)) {
      // What a ref of a component holds, read as what it was made with (`useRef({ list: [...todos] })`): unless it is
      // changed in place somewhere (`ref.current.list.push(todo)`), which that would not show (see `refChangedInPlace`).
      const ref = refOf();
      if (ref?.kind === this.kind.VariableDeclaration && this.refChangedInPlace(ref as Ast.VariableDeclaration)) {
        return { targets: EMPTY.targets, why: this.acrossRenders(`"${this.text(access)}"`) };
      }
    }
    return member;
  }

  /** Whether an expression's type is schema data or holds some. */
  protected mayCarry(node: Ast.Node): boolean {
    return this.carriedAt(node).length > 0 || this.typeHolds(this.withoutNullish(this.typeAt(node)));
  }

  /** What a copy of schema data has under a name that is no field of it (`owner` of `{ ...todo, owner: viewer }`). */
  protected addedMember(base: Value, name: string): Value | undefined {
    const nodes = base.members?.get(name);
    return nodes ? this.union(nodes) : base.lazy?.get(name)?.() ?? this.writtenAnew(base.targets, name);
  }

  /** What copies of schema data write a field as (`author` of `{ ...todo, author: other.author }`, see `Target.written`). */
  protected writtenAnew(targets: readonly Target[], name: string): Value | undefined {
    const gets = oneOfEach(targets.flatMap(({ written }) => [...(written?.get(name) ?? []), ...(written?.get(ANY_FIELD) ?? [])]));
    if (!gets.length) return undefined;
    const values = gets.map((get) => this.anewValue(get)).filter((value) => value !== CYCLE);
    return values.length ? this.mergeLost(values) : undefined;
  }

  /** Says that data goes one level further down each time what is at `at` runs (in `BindingWrites`). */
  protected abstract reportEndless(name: string, at: Ast.Node): void;

  /** How often a field written anew was read before all of it was known: what is made of it is not kept as complete. */
  protected anewPartials = 0;
  /** Where fields written anew that read themselves are written, once worked out: `values` holds what they are. */
  private readonly anewSettled = new Set<string>();
  /** The fields written anew being worked out together, as a binding set from its own value is (see `resolveDeclaration`). */
  private writing: { known: ReadonlyMap<Ast.Node | Lazy<Value>, Value>; found: Map<Ast.Node | Lazy<Value>, Value>; again: Set<Ast.Node | Lazy<Value>> } | undefined;

  /**
   * What one field is written as. One that reads itself (`todo = { ...todo, author: todo.author.todos[0].author }`) gives
   * what the round before found, and is resolved again until a round adds nothing, or as many times as there are such
   * fields. Written again in a loop or a handler it goes one level further down each time: an error (see `reportEndless`).
   */
  private anewValue(get: Lazy<Value>): Value {
    if (this.writing) return this.writtenInRound(get, this.writing);
    const { resolving, heldPartials } = this;
    const size = (values: ReadonlyMap<unknown, Value>) => [...values.values()].reduce((sum, value) => sum + dedupeTargets(value.targets).length, 0);
    let known: ReadonlyMap<Ast.Node | Lazy<Value>, Value> = new Map();
    this.resolving = new Set(['']);
    try {
      for (let count = 1; ; count++) {
        const round = this.writing = { known, found: new Map<Ast.Node | Lazy<Value>, Value>(), again: new Set<Ast.Node | Lazy<Value>>() };
        const value = this.writtenInRound(get, round);
        if (!round.again.size) return value;
        const grown = size(round.found) > size(known);
        const at = grown && count >= round.again.size && !this.inRounds ?
          [...round.again].find((key): key is Ast.Node => typeof key !== 'function' && this.writtenAgain(key)) : undefined;
        if (grown && (count < round.again.size || (at && count <= round.again.size + 2))) {
          known = round.found;
          continue;
        }
        if (at) this.reportEndless(this.text(at), at);
        // Complete: what each is written as is kept, also where the expression is resolved for itself.
        if (!this.inRounds && this.heldPartials === heldPartials) {
          for (const [key, found] of round.found) {
            if (typeof key === 'function' || found === CYCLE) continue;
            this.values.set(keyOf(key), found);
            this.anewSettled.add(keyOf(key));
          }
        }
        return value;
      }
    } finally {
      this.writing = undefined;
      this.resolving = resolving;
    }
  }

  private writtenInRound(get: Lazy<Value>, round: NonNullable<typeof this.writing>): Value {
    const key = writtenAs.get(get) ?? get;
    const found = round.found.get(key);
    if (found) {
      this.cycles++;
      if (found !== CYCLE) {
        if (round.again.size) this.anewPartials++;
        return found;
      }
      round.again.add(key);
      this.anewPartials++;
      const before = round.known.get(key);
      if (!before) this.unknownYet++;
      return before ?? CYCLE;
    }
    round.found.set(key, CYCLE);
    const value = get();
    round.found.set(key, value);
    return value;
  }

  /** Whether an object that writes a field may be made more than once: in a loop, or in a function other than the one that keeps it (`todo = { ... }` of a `let` there). */
  private writtenAgain(at: Ast.Node): boolean {
    const k = this.kind;
    let kept: Ast.Node | undefined;
    for (let node = at.parent; node; node = node.parent) {
      if ([k.ForStatement, k.ForInStatement, k.ForOfStatement, k.WhileStatement, k.DoStatement].includes(node.kind)) return true;
      if (!kept && this.isAssignment(node) && node.left.kind === k.Identifier) kept = this.declarationOf(node.left);
      if (this.isFunctionBoundary(node)) return !kept || !(kept.pos >= node.pos && kept.end <= node.end);
    }
    return false;
  }

  protected writtenTargets(targets: readonly Target[], name: string, access: Ast.Node): readonly Target[] {
    const written = this.writtenAnew(targets, name);
    if (written?.why && !written.targets.length && !this.inRounds) this.untraceable(access, written.why, access, name, written.lost);
    return written?.targets ?? [];
  }

  /** Targets of a value that also has members: each with those that write an object field of its type anew (see `Target.written`). */
  private withWritten(targets: readonly Target[], members: Value['members'], lazy?: Value['lazy'], computed?: Value['computed']): readonly Target[] {
    if (!targets.length || !(members?.size || lazy?.size || computed?.length)) return targets;
    const byType = new Map<string, NonNullable<Target['written']> | undefined>();
    // (A name the schema's type does not have is the code's own, kept where what it is written as may hold data.)
    const added = (name: string) => lazy?.has(name) || (members?.get(name) ?? []).some((node) => this.mayCarry(node));
    const writtenOn = (type: string) => {
      const objects = (name: string) => this.schema.possibleTypes(type).some((typename) => {
        const field = this.schema.field(typename, name);
        return field ? !!this.schema.compositeFieldType(field) : added(name);
      });
      const written = new Map<string, readonly Lazy<Value>[]>();
      for (const [name, nodes] of members ?? []) if (objects(name)) {
        const get = framed(() => this.union(nodes));
        if (nodes[0]) writtenAs.set(get, nodes[0]);
        written.set(name, [get]);
      }
      for (const [name, get] of lazy ?? []) if (objects(name)) written.set(name, [...(written.get(name) ?? []), get]);
      for (const { key, get } of computed ?? []) {
        const names = key && this.keysOf(key, key, false);
        for (const name of names ?? [ANY_FIELD]) if (name === ANY_FIELD || objects(name)) written.set(name, [...(written.get(name) ?? []), get]);
      }
      return written.size ? written : undefined;
    };
    return targets.map((target) => {
      const { type } = target.set;
      if (!byType.has(type)) byType.set(type, writtenOn(type));
      const written = byType.get(type);
      return written ? dedupeTargets([target, { ...target, written }])[0]! : target;
    });
  }

  /**
   * Whether a value read here is a variable of schema data the checker takes for null: `let last: Todo | null = null;
   * todos.forEach((todo) => { last = todo; }); last?.text`.
   */
  protected takenForNull(receiver: Ast.Node, type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (!(type.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Never))) return false;
    const name = this.skipOuter(receiver);
    const declaration = name.kind === this.kind.Identifier ? this.declarationOf(name) : undefined;
    if (declaration?.kind !== this.kind.VariableDeclaration || this.isConstName((declaration as Ast.VariableDeclaration).name)) return false;
    const initial = (declaration as Ast.VariableDeclaration).initializer;
    return (!initial || this.primitiveType(this.typeAt(initial))) && this.facts.carried(this.typeAt((declaration as Ast.VariableDeclaration).name)).length > 0;
  }

  /**
   * A read of a field on schema data typed as a schema type it cannot be. What the
   * value holds besides (an object literal's member, a deeper props object) reads as
   * usual; data of an unrelated type is an error, since the read would select nothing.
   */
  private impossibleRead(base: Value, access: Ast.Node, receiver: Ast.Node, name: string, claimed: readonly string[] | undefined): Value {
    if (base.members?.has(name) || base.lazy?.has(name) || base.computed || base.param || base.open || !base.targets.length) {
      return this.memberOf(base, name, access, receiver);
    }
    const actual = [...new Set(base.targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))].sort();
    if (actual.some((typename) => this.schema.field(typename, name))) return this.memberOf(base, name, access, receiver);
    const said = claimed?.filter((typename) => !actual.includes(typename));
    const typed = !said ? ', and its type was narrowed to never' : said.length ? `, but its type says it is ${said.join(' | ')}` : ', but its type gives it one';
    const own = said && !said.length ? this.plainOwnMember(access, receiver, name) : undefined;
    if (own === 'written') return EMPTY;
    const cause = said ? this.impossibleCause(receiver, 0, name) : 'a type predicate or a check';
    if (!cause && own) return EMPTY;
    if (!cause) {
      // Nothing in the code says it is of that type: the compiler followed it to the wrong data, which no one can fix by checking __typename.
      this.report('error', codes.untraceable, access,
        `Cannot tell where "${this.text(receiver)}" comes from: the compiler followed it to schema data of type ${actual.join(' | ')}, which has no ` +
        `field "${name}"${typed}, and no cast, assertion or type predicate on the way says so. Pass the value on by itself where it is made ` +
        '(an object with a property for each value, { todo, author }, rather than a list or tuple a function makes of several), or read the field there.',
        { recipe: 'pass-by-itself' });
      return { targets: EMPTY.targets, why: REPORTED };
    }
    this.report('error', codes.impossibleType, access,
      `"${this.text(receiver)}" is schema data of type ${actual.join(' | ')}, which has no field "${name}"${typed}: ${cause} gives it a type it ` +
      'cannot be, so the read would select nothing. ' +
      (actual.length > 1
        ? `Check ${this.text(receiver)}.__typename to tell which of ${actual.join(' | ')} it is, and read the fields that type has.`
        : `Read "${name}" where the schema has it: on a field of ${actual[0]} that leads to the type that has it, or on data of that type.`),
      { recipe: actual.length > 1 ? 'check-typename' : 'read-where-schema-has-it' });
    return { targets: EMPTY.targets, why: REPORTED };
  }

  /**
   * Whether a name is a plain value the project gives an object beside the data it copies: `label` of what
   * `const vm = (todo: Todo) => ({ ...todo, label: todo.text })` returns, where another schema type has a field `label`.
   * `written`: the checker finds it in an object literal; `declared`: in a type of the project's own (`type VM = Todo & { label:
   * string }`), which a cast or a check could give data that has no such value. Undefined for what may hold data, and for a
   * property of the schema's own types.
   */
  private plainOwnMember(access: Ast.Node, receiver: Ast.Node, name: string): 'written' | 'declared' | undefined {
    const k = this.kind;
    if (this.mayCarry(access)) return undefined;
    const declarations = this.facts.propertySymbol(this.checker.getNonNullableType(this.typeAt(receiver)), name)?.declarations ?? [];
    if (!declarations.length || declarations.some((each) => isExternalPath(each.path) || each.path === this.host.generatedPath)) return undefined;
    if (declarations.every((each) => each.kind === k.PropertyAssignment || each.kind === k.ShorthandPropertyAssignment)) return 'written';
    return declarations.every((each) => each.kind === k.PropertyAssignment || each.kind === k.ShorthandPropertyAssignment || each.kind === k.PropertySignature) ? 'declared' : undefined;
  }

  /**
   * What gives a value a schema type its data cannot be, for TACTIQL1085: a cast or an
   * assertion on the way to it, a check that narrows it, or the declared return type
   * of the function it comes from. Undefined when nothing in the code does.
   */
  private impossibleCause(node: Ast.Node, depth: number, name: string): string | undefined {
    const k = this.kind;
    if (depth > 6) return undefined;
    if ((node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression)) {
      const type = (node as Ast.AsExpression).type;
      const constant = type?.kind === k.TypeReference && this.text(type) === 'const';
      if (!constant) return `the cast "${this.shortText(node)}"`;
    }
    if (node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression || node.kind === k.SatisfiesExpression ||
        node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) {
      return this.impossibleCause((node as Ast.ParenthesizedExpression).expression, depth + 1, name);
    }
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (!declaration) return undefined;
      const declared = (declaration as Ast.VariableDeclaration).name;
      // Narrowed where it is read (`if (isUser(value))`, `asserts value is User`).
      if (declared && declared.kind === k.Identifier && this.typeAt(node).id !== this.typeAt(declared).id) return `a check that narrows "${this.text(node)}"`;
      if (declaration.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer) {
        const annotated = (declaration as Ast.VariableDeclaration).type;
        return this.impossibleCause((declaration as Ast.VariableDeclaration).initializer!, depth + 1, name) ??
          (annotated ? `the type annotation of "${this.text(declared)}" (${this.text(annotated)})` : undefined);
      }
      if (declaration.kind === k.Parameter) {
        // A callback's item: what the list it is called on holds, filtered by a type predicate (`(x): x is User => ...`).
        const fn = declaration.parent as FnNode;
        const call = fn && this.isArrayCallback(fn) ? this.calleeMember((fn.parent as Ast.CallExpression).expression) : undefined;
        return call?.receiver ? this.impossibleCause(this.skipOuter(call.receiver), depth + 1, name) : undefined;
      }
      return undefined;
    }
    // `props.todo` of `props: { todo: Todo & { name: string } }`: the type the parameter is declared with.
    if (node.kind === k.PropertyAccessExpression) {
      const inner = this.impossibleCause(this.skipOuter((node as Ast.PropertyAccessExpression).expression), depth + 1, name);
      if (inner) return inner;
      let base = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
      while (base.kind === k.PropertyAccessExpression) base = this.skipOuter((base as Ast.PropertyAccessExpression).expression);
      const declaration = base.kind === k.Identifier ? this.declarationOf(base) : undefined;
      const annotated = declaration && (declaration.kind === k.Parameter || declaration.kind === k.BindingElement) && this.resolve(node).targets.length;
      return annotated ? `the declared type of "${this.text(node)}" (${this.checker.typeToString(this.typeAt(node))})` : undefined;
    }
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      const member = this.calleeMember(call.expression);
      // `list.filter((x): x is User => ...)`: the predicate; `list.find(...)`, `list.at(0)`: what the list is.
      if (member && this.isListValue(member.receiver)) {
        const predicate = call.arguments.find((argument) => this.isFunctionLiteral(this.skipOuter(argument)) &&
          (this.skipOuter(argument) as FnNode).type?.kind === k.TypePredicate);
        if (predicate) return `the type predicate "${this.shortText((this.skipOuter(predicate) as FnNode).type!)}"`;
        return this.impossibleCause(this.skipOuter(member.receiver), depth + 1, name);
      }
      const signature = this.signatureOf(call);
      const handle = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
      const fn = handle && !isExternalPath(handle.path) ? handle.resolve() : undefined;
      if (!fn || !this.isFnNode(fn)) return undefined;
      // The function says what it returns (an overload, an annotation), or a cast in what it returns.
      const body = fn.body ? fn : this.implementationOf(fn);
      const returns = (body && this.returnsOf(body)) ?? [];
      for (const returned of returns) {
        const inner = this.impossibleCause(returned, depth + 1, name);
        if (inner) return `${inner} in "${this.text(call.expression)}"`;
      }
      // (Objects that each write the name say no more than what they are.)
      const writes = (each: Ast.Node) => each.kind === k.ObjectLiteralExpression && (each as Ast.ObjectLiteralExpression).properties.some((property) =>
        property.kind !== k.SpreadAssignment && this.nameOfProperty((property as Ast.PropertyAssignment).name) === name);
      if (fn.type && !(returns.length && returns.every((each) => writes(this.skipOuter(each))))) return `the declared return type of "${this.text(call.expression)}" (${this.text(fn.type)})`;
      return undefined;
    }
    return undefined;
  }

  /** Reading `props.todo`: either the fragment's data, or a deeper plain object. */
  private paramMember(param: ParamPath, name: string, node: Ast.Node): Value {
    const next: ParamPath = { fn: param.fn, index: param.index, path: [...param.path, name] };
    if (this.carriedAt(node).length) return { targets: this.slotTarget(next) };
    return { targets: EMPTY.targets, param: next };
  }

  /** `read` and `field` record the read it loses for `tactiql why`. */
  protected untraceable(node: Ast.Node, why?: string, read?: Ast.Node, field?: string, lost?: Lost): void {
    const at = lost ?? this.lossIn(node);
    if (read && field !== undefined) this.recordUntraced(read, field, node, at);
    // Read through a class field that holds a live query: TACTIQL1148 at the field says why, once.
    if (why === REPORTED || this.throughLiveField(node)) return;
    // Holds no data of a query (columns a helper no code hands data to makes, see `sealedHelper`): nothing is lost.
    if (!why && (this.sealedHelper(node) || this.resolve(node).sealed)) return;
    // Columns the key walk could not open, said at the value already (TACTIQL1055, see `libraryKeys`): one cause, one diagnostic.
    const start = node.getStart(this.sourceFile);
    if (this.diagnostics.some((diagnostic) => diagnostic.code === codes.callbackUnbound && diagnostic.start === start && diagnostic.end === node.end)) return;
    // `Object.entries(todo)` inside a cast that erases the data: said once, at the cast (see `erasure`).
    if (this.erasedAround(node)) return;
    const count = this.diagnostics.length;
    if (!this.castBack(node)) this.reportUntraceable(node, why, at);
    // One origin lost, one diagnostic: grouped once the module is done (see `groupUntraced`).
    if (this.diagnostics.length > count) {
      // Both functions a `?:` chooses between: one cause, whose advice names both.
      const chosen = this.chosenFunctionOf(node)?.conditional;
      this.untracedOrigins.set(this.diagnostics[count]!, chosen ? `chosen:${chosen.getStart(this.sourceFile)}:${chosen.end}` : this.originOf(node));
    }
  }

  /**
   * Whether a read starts at `this.field` (`this.todo.data.value`) where the class field holds
   * a live query or one of its signals (`todo = current`): TACTIQL1148 is reported at the field.
   */
  private throughLiveField(node: Ast.Node): boolean {
    const k = this.kind;
    let inner = this.skipOuter(node);
    let field: Ast.Node | undefined;
    while (inner.kind === k.PropertyAccessExpression || inner.kind === k.ElementAccessExpression || inner.kind === k.CallExpression) {
      const expression = this.skipOuter((inner as Ast.PropertyAccessExpression).expression);
      if (expression.kind === k.ThisKeyword) {
        field = inner.kind === k.PropertyAccessExpression ? (inner as Ast.PropertyAccessExpression).name : undefined;
        break;
      }
      inner = expression;
    }
    const declaration = field && this.declarationOf(field);
    if (declaration?.kind !== k.PropertyDeclaration) return false;
    let held: Ast.Node | undefined = (declaration as Ast.PropertyDeclaration).initializer;
    while (held) {
      const inside: Ast.Node = this.skipOuter(held);
      if (inside.kind === k.Identifier) return !!this.signalSites().get(keyOf(inside))?.live;
      // `queries.todo`, `current.data`: the reference is the name, or what the member is read of.
      if (inside.kind !== k.PropertyAccessExpression) return false;
      const access = inside as Ast.PropertyAccessExpression;
      if (this.signalSites().get(keyOf(access.name))?.live) return true;
      held = access.expression;
    }
    return false;
  }

  /**
   * Schema data typed `unknown` (or `object`) cast back (`(todo as Todo).text`) or
   * narrowed back by a type predicate (TACTIQL1215): the cast tells the type checker what it
   * is, but no query selects what is read after it. Reported instead of the bare TACTIQL1001.
   */
  private castBack(node: Ast.Node): boolean {
    const k = this.kind;
    let root = this.rootOf(this.skipOuter(node));
    if (root.kind !== k.Identifier) return false;
    let declaration = this.declarationOf(root);
    let cast: Ast.Node | undefined;
    // Cast into a const first (`const t = value as Todo; t.text`): the cast is that const's value.
    const held = declaration?.kind === k.VariableDeclaration && !(declaration as Ast.VariableDeclaration).type && (declaration as Ast.VariableDeclaration).initializer;
    let made = held || undefined;
    while (made?.kind === k.ParenthesizedExpression) made = (made as Ast.ParenthesizedExpression).expression;
    const castInto = made && [k.AsExpression, k.TypeAssertionExpression].includes(made.kind) ? made as Ast.AsExpression : undefined;
    const inner = castInto && this.skipOuter(castInto.expression);
    if (inner?.kind === k.Identifier) {
      cast = castInto;
      root = inner;
      declaration = this.declarationOf(inner);
    }
    if (!declaration || (declaration.kind !== k.Parameter && declaration.kind !== k.VariableDeclaration && declaration.kind !== k.BindingElement)) return false;
    // A prop of a parameter's pattern (`{ value }: { value: unknown }`) is typed where the pattern is.
    const member = declaration.kind === k.BindingElement && declaration.parent?.kind === k.ObjectBindingPattern && declaration.parent.parent?.kind === k.Parameter
      ? this.patternMemberType(declaration as Ast.BindingElement) : undefined;
    const annotation = declaration.kind === k.BindingElement ? member : (declaration as Ast.ParameterDeclaration).type;
    if (!annotation || (annotation.kind !== k.UnknownKeyword && annotation.kind !== k.ObjectKeyword)) return false;
    // The type after the cast or the narrowing, which is what to declare.
    const type = this.withoutNullish(this.typeAt(cast ?? node));
    const shown = this.checker.typeToString(type);
    const name = this.text(root);
    for (let inner: Ast.Node = node; !cast && inner !== root; inner = (inner as Ast.ParenthesizedExpression).expression) {
      if (inner.kind === k.AsExpression || inner.kind === k.TypeAssertionExpression) cast = inner;
      if (!(inner as Ast.ParenthesizedExpression).expression) break;
    }
    const how = cast ? `cast to ${this.text((cast as Ast.AsExpression).type)} here` : 'narrowed back to its type here';
    this.report('error', codes.castBack, node,
      `"${name}" is typed ${this.text(annotation)} where it is declared, and ${how}: that tells the type checker what it is, but fetches ` +
      `nothing, since no query knows what is read from it after that. Type "${name}" as ${shown} (or with the fields read here, ` +
      `Pick<${shown}, ...>) where it is declared, so the code passing it selects them.`);
    return true;
  }

  /** The type written for a property of a parameter's object pattern (`value` of `{ value }: { value: unknown }`). */
  private patternMemberType(binding: Ast.BindingElement): Ast.TypeNode | undefined {
    const k = this.kind;
    const literal = (binding.parent!.parent as Ast.ParameterDeclaration).type;
    if (literal?.kind !== k.TypeLiteral) return undefined;
    const key = binding.propertyName ?? binding.name;
    if (key?.kind !== k.Identifier) return undefined;
    const property = (literal as Ast.TypeLiteralNode).members.find((each) => each.kind === k.PropertySignature &&
      (each as Ast.PropertySignatureDeclaration).name.kind === k.Identifier && ((each as Ast.PropertySignatureDeclaration).name as Ast.Identifier).text === (key as Ast.Identifier).text);
    return (property as Ast.PropertySignatureDeclaration | undefined)?.type;
  }

  /**
   * The types a parameter typed `unknown` (or `object`) of a function with a body is cast to inside it, other than
   * schema types (`(todo as { text: string }).text`): handed schema data, the function reads what they name of it, as a
   * parameter typed so would (see `followHanded`, `sinkInput`). A cast back to a schema type is TACTIQL1215 where it is read.
   * With a path, of what the parameter holds there, typed so (`(box.todo as { text: string }).text`, `(pair[0] as ...)`).
   */
  protected castTypesOfParameter(fn: FnNode, index: number, path: readonly string[] = []): Sync.Type[] {
    const k = this.kind;
    const parameter = fn.parameters?.[index];
    const annotation = parameter?.type;
    if (!parameter || !fn.body || !annotation || (!path.length && annotation.kind !== k.UnknownKeyword && annotation.kind !== k.ObjectKeyword)) return [];
    // The parameter read down `path`, by name or by a literal index.
    const reaches = (node: Ast.Node, at: number): boolean => {
      const inner = this.skipOuter(node);
      if (!at) return inner.kind === k.Identifier && same(this.declarationOf(inner), parameter);
      let name: string | undefined;
      let object: Ast.Node | undefined;
      if (inner.kind === k.PropertyAccessExpression) [name, object] = [(inner as Ast.PropertyAccessExpression).name.text, (inner as Ast.PropertyAccessExpression).expression];
      else if (inner.kind === k.ElementAccessExpression) {
        // (A list's item, `[]` in the path, at any index: `(items[0] as ...)`, `(items[at] as ...)`.)
        name = path[at - 1] === '[]' ? '[]' : this.literalKey(this.skipOuter((inner as Ast.ElementAccessExpression).argumentExpression));
        object = (inner as Ast.ElementAccessExpression).expression;
      }
      return name === path[at - 1] && !!object && reaches(object, at - 1);
    };
    const out: Sync.Type[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) {
        const type = this.withoutNullish(this.typeAt(node));
        if (reaches((node as Ast.AsExpression).expression, path.length) && !this.isLoose(type) && !this.facts.direct(type).length) out.push(type);
      }
      node.forEachChild(visit);
    };
    fn.body.forEachChild(visit);
    return out;
  }

  /**
   * Where the data an untraceable expression holds was made: walking in through member
   * reads, method calls on them, `const` bindings and the parameters of callbacks of
   * array methods (`todos.map((todo) => ...)` is `todos`), the innermost expression or
   * declaration reached. Reads of one value from `useContext(...)` share it.
   */
  private originOf(expression: Ast.Node): string {
    const node = this.originNodeOf(expression);
    return `${node.getStart(this.sourceFile)}:${node.end}`;
  }

  /** The expression or declaration `originOf` reaches. */
  private originNodeOf(expression: Ast.Node): Ast.Node {
    const k = this.kind;
    let node = this.skipOuter(expression);
    const boxer = (call: Ast.Node): boolean => {
      // `Array.from(x)`, `Object.values(x)`, `Map.groupBy(x, ...)`: the data is the argument's.
      const callee = this.skipOuter((call as Ast.CallExpression).expression);
      const receiver = callee.kind === k.PropertyAccessExpression ? this.skipOuter((callee as Ast.PropertyAccessExpression).expression) : undefined;
      if (!receiver || receiver.kind !== k.Identifier || !['Array', 'Object', 'Map'].includes((receiver as Ast.Identifier).text)) return false;
      const declaration = this.declarationOf(receiver);
      return !declaration || isExternalPath(declaration.getSourceFile().fileName);
    };
    for (let steps = 0; steps < 32; steps++) {
      if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
        node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
      } else if ((node.kind === k.NewExpression && this.isContainer(node) || node.kind === k.CallExpression && boxer(node)) &&
          (node as Ast.CallExpression).arguments?.length) {
        // A list or collection made of what it is given (`new Set(rows)`): the data is the argument's.
        node = this.skipOuter((node as Ast.CallExpression).arguments[0]!);
      } else if (node.kind === k.CallExpression && this.skipOuter((node as Ast.CallExpression).expression).kind === k.PropertyAccessExpression) {
        node = this.skipOuter(((node as Ast.CallExpression).expression as Ast.PropertyAccessExpression).expression);
      } else if (node.kind === k.Identifier) {
        const declaration = this.declarationOf(node);
        if (!declaration || declaration.getSourceFile().fileName !== this.file) break;
        if (declaration.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer &&
            this.isConstName((declaration as Ast.VariableDeclaration).name)) {
          node = this.skipOuter((declaration as Ast.VariableDeclaration).initializer!);
          continue;
        }
        const fn = declaration.kind === k.Parameter ? declaration.parent : undefined;
        const call = fn && this.isFunctionLiteral(fn) ? fn.parent : undefined;
        if (call?.kind === k.CallExpression && this.skipOuter((call as Ast.CallExpression).expression).kind === k.PropertyAccessExpression) {
          node = this.skipOuter(((call as Ast.CallExpression).expression as Ast.PropertyAccessExpression).expression);
          continue;
        }
        node = declaration;
        break;
      } else break;
    }
    return node;
  }

  /**
   * Why data read from a parameter of a function assigned to a prototype
   * (`Box.prototype.extra = function (todo) { ... }`) is lost: the compiler follows a method
   * call to the methods a class declares, not to functions put on its prototype later.
   */
  private prototypeMethodWhy(node: Ast.Node): string | undefined {
    const k = this.kind;
    const parameter = this.originNodeOf(node);
    if (parameter.kind !== k.Parameter || (parameter as Ast.ParameterDeclaration).name.kind !== k.Identifier) return undefined;
    const fn = parameter.parent;
    if (!fn || !this.isFunctionLiteral(fn)) return undefined;
    let assignment: Ast.Node = fn;
    while (assignment.parent && this.isWrapper(assignment.parent)) assignment = assignment.parent;
    const binary = assignment.parent as Ast.BinaryExpression | undefined;
    if (binary?.kind !== k.BinaryExpression || binary.operatorToken.kind !== k.EqualsToken || !same(binary.right, assignment)) return undefined;
    const target = this.skipOuter(binary.left);
    if (target.kind !== k.PropertyAccessExpression && target.kind !== k.ElementAccessExpression) return undefined;
    const name = target.kind === k.PropertyAccessExpression
      ? ((target as Ast.PropertyAccessExpression).name as Ast.Identifier).text
      : this.literalKey((target as Ast.ElementAccessExpression).argumentExpression);
    const prototype = this.skipOuter((target as Ast.PropertyAccessExpression).expression);
    if (name === undefined || prototype.kind !== k.PropertyAccessExpression || (prototype as Ast.PropertyAccessExpression).name.text !== 'prototype') return undefined;
    const owner = this.skipOuter((prototype as Ast.PropertyAccessExpression).expression);
    // A class of the project, where the method can be declared instead.
    const declared = this.declarationOf(owner);
    if (declared?.kind !== k.ClassDeclaration || isExternalPath(declared.getSourceFile().fileName)) return undefined;
    const parameters = (fn as FnNode).parameters.map((each) => this.text(each)).join(', ');
    const method = `${/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name)}(${parameters}) { ... }`;
    return `"${this.text((parameter as Ast.ParameterDeclaration).name)}" is a parameter of the function assigned to ${this.text(target)}, and a call of ` +
      `${this.text(owner)}'s "${name}" is followed to the methods the class declares, not to a function put on its prototype. ` +
      `Declare it in the class instead: class ${this.text(owner)} { ${method} }`;
  }

  /**
   * The plain values to hand a function out of sight in place of the schema data given to it, made from the argument
   * that holds the data: `rows.map((row) => ({ id: row.id, <field>: row.<field> }))` for a list, `{ <field>: todo.<field> }`
   * for an object. The compiler cannot see what the function reads, so the fields are `<field>`.
   */
  private plainValuesExample(call: Ast.CallExpression): string {
    const handed = call.arguments.find((arg) => this.carriedAt(arg).length > 0);
    const text = handed && handed.kind === this.kind.Identifier ? this.text(handed) : 'data';
    const typename = handed ? this.carriedAt(handed)[0] : undefined;
    const keyed = !!typename && !!this.schema.field(typename, 'id');
    if (handed && this.facts.isList(this.withoutNullish(this.typeAt(handed)))) {
      const one = typename ? typename.charAt(0).toLowerCase() + typename.slice(1) : 'item';
      const item = text.length > 1 && text.endsWith('s') ? text.slice(0, -1) : one === text ? 'item' : one;
      return `${text}.map((${item}) => ({ ${keyed ? `id: ${item}.id, ` : ''}<field>: ${item}.<field> }))`;
    }
    return `{ ${keyed ? `id: ${text}.id, ` : ''}<field>: ${text}.<field> }`;
  }

  /**
   * Why a binding that is already a parameter, or a loop's, is not followed, where saying "read it from startQuery() or
   * a parameter" would change nothing: a parameter of a function called where it is written (`((row: Todo) => ...)(todo)`),
   * of a function handed to `.call()` or `.apply()` (`Array.prototype.map.call(todos, (t: Todo) => ...)`), a `for await`
   * binding. Each with the rewrite the compiler follows. (`UNFOLLOWED_SOURCE` matches them.)
   */
  /**
   * Why a value made by a function of the project that makes a context inside it (`const [RowProvider, useRow] =
   * createSafeContext<Todo>()`, `RowContext.use` of `const RowContext = createSafeContext<Todo>()`) is not followed: a
   * context's data is followed from a `createContext()` at the top level of a module, read with `useContext()` of it.
   * Undefined for any other value.
   */
  protected contextFactoryWhy(expression: Ast.Node): string | undefined {
    const k = this.kind;
    let value = this.skipOuter(expression);
    for (let depth = 0; depth < 3; depth++) {
      if (value.kind === k.PropertyAccessExpression) value = this.skipOuter((value as Ast.PropertyAccessExpression).expression);
      if (value.kind !== k.Identifier) return undefined;
      let declaration = this.declarationOf(value);
      while (declaration?.kind === k.BindingElement) declaration = declaration.parent?.parent;
      if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile() !== this.sourceFile ||
        !(declaration as Ast.VariableDeclaration).initializer) return undefined;
      const initializer = this.skipOuter((declaration as Ast.VariableDeclaration).initializer!);
      if (initializer.kind !== k.CallExpression) {
        value = initializer;
        continue;
      }
      const call = initializer as Ast.CallExpression;
      const fn = this.calleeFunction(call);
      if (!fn?.body || fn.getSourceFile().fileName !== this.file) return undefined;
      let makes: Ast.CallExpression | undefined;
      const look = (inner: Ast.Node): void => {
        if (makes) return;
        if (inner.kind === k.CallExpression && /(^|\.)createContext$/.test(this.text(this.skipOuter((inner as Ast.CallExpression).expression)))) makes = inner as Ast.CallExpression;
        else inner.forEachChild(look);
      };
      look(fn.body);
      if (!makes) return undefined;
      const maker = this.text(this.skipOuter(call.expression));
      // The type the factory is given (`<Todo>`), else the one the context is made with inside (`createContext<Todo | null>`)
      // when it names no type parameter of the factory (`V`).
      const inside = (makes as Ast.CallExpression).typeArguments?.[0];
      const typed = call.typeArguments?.length === 1 ? `${this.text(call.typeArguments[0]!)} | null` : inside && !(fn as Ast.SignatureDeclaration).typeParameters?.some((parameter) => new RegExp(`\\b${parameter.name.text}\\b`).test(this.text(inside))) ? this.text(inside) : '<type> | null';
      const named = this.text(expression).replace(/^use/, '').replace(/[^\w].*$/, '').replace(/(Provider|Context|Ctx)$/, '') || 'Data';
      const context = `${named.charAt(0).toUpperCase()}${named.slice(1)}Context`;
      return `"${this.text(expression)}" is made by "${maker}" (\`${this.shortText(call)}\`), which makes a context inside a function, and the compiler ` +
        'follows the data a context is given only where createContext() is called at the top level of a module and read with useContext() of it. ' +
        `Make the context there, \`const ${context} = createContext<${typed}>(null)\`, provide it with <${context}.Provider value={...}>, ` +
        `and read it with useContext(${context})`;
    }
    return undefined;
  }

  /**
   * Why a read from a parameter of a function written where a call of it is not followed is lost, by where it is written:
   * in a pair of a list (`[['Text', (t: Todo) => t.text]]`, called as `cell(t)` of `([, cell])`), as the default of a
   * parameter (`children = (t) => ...`), or in a list written as a prop (`cols={[(t) => t.name]}`). Each with the form the
   * compiler follows: items as objects, a function called by its name, a list in a const.
   */
  private callbackPlaceWhy(node: Ast.Node): string | undefined {
    const k = this.kind;
    let root = this.skipOuter(node);
    while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression) root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
    const parameter = (root.kind === k.Identifier ? this.declarationOf(root) : undefined) as Ast.ParameterDeclaration | undefined;
    if (parameter?.kind !== k.Parameter || parameter.name.kind !== k.Identifier || parameter.getSourceFile() !== this.sourceFile) return undefined;
    const fn = parameter.parent;
    if (!fn || !this.isFunctionLiteral(fn)) return undefined;
    const name = this.text(parameter.name);
    let place: Ast.Node = fn;
    while (place.parent && this.isWrapper(place.parent)) place = place.parent;
    const parent = place.parent;
    if (!parent) return undefined;
    // The default of a parameter, or of a member destructured from one (`{ children = (t) => ... }`).
    const defaulted = parent.kind === k.BindingElement || parent.kind === k.Parameter ? parent as Ast.BindingElement : undefined;
    if (defaulted?.initializer && same(defaulted.initializer, place) && defaulted.name?.kind === k.Identifier) {
      const holder = this.text(defaulted.name!);
      const typed = parameter.type ? this.text(parameter) : `${name}: ${this.checker.typeToString(this.withoutNullish(this.typeAt(parameter.name)))}`;
      // (Where the code calls it, `children(r)`: the call written with the default beside it.)
      let called: Ast.CallExpression | undefined;
      let owner: Ast.Node | undefined = defaulted.parent;
      while (owner && !this.isFnNode(owner)) owner = owner.parent;
      const look = (inner: Ast.Node): void => {
        if (called) return;
        if (inner.kind === k.CallExpression && this.skipOuter((inner as Ast.CallExpression).expression).kind === k.Identifier &&
          same(this.declarationOf(this.skipOuter((inner as Ast.CallExpression).expression)), defaulted)) called = inner as Ast.CallExpression;
        else inner.forEachChild(look);
      };
      if (owner && (owner as FnNode).body) look((owner as FnNode).body!);
      const args = called ? called.arguments.map((argument) => this.shortText(argument)).join(', ') : name;
      return `"${name}" is a parameter of the default of "${holder}", and a call of "${holder}" is followed to the functions passed for it, ` +
        `not to its default. Declare the default as a function of this module and call it by its name where "${holder}" is not given: ` +
        `\`function ${holder}Default(${typed}) { ... }\`, \`${holder} ? ${holder}(${args}) : ${holder}Default(${args})\``;
    }
    if (parent.kind !== k.ArrayLiteralExpression) return undefined;
    let list: Ast.Node = parent;
    while (list.parent && this.isWrapper(list.parent)) list = list.parent;
    // A pair (or a longer tuple) in a list: the function taken by its place.
    if (list.parent?.kind === k.ArrayLiteralExpression) {
      const elements = (parent as Ast.ArrayLiteralExpression).elements;
      let other = 0;
      const object = elements.map((element) => same(element, place) || same(this.skipOuter(element), fn) ? `cell: ${this.shortText(element)}`
        : `${other++ ? `value${other}` : 'name'}: ${this.shortText(element)}`).join(', ');
      let outer: Ast.Node = list.parent;
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      const held = outer.parent?.kind === k.VariableDeclaration && (outer.parent as Ast.VariableDeclaration).name.kind === k.Identifier
        ? this.text((outer.parent as Ast.VariableDeclaration).name) : undefined;
      return `"${name}" is a parameter of a function in a pair of ${held ? `"${held}"` : 'a list'} (\`${this.shortText(parent)}\`), and a call of a ` +
        'function a list holds is followed where each item is an object that names it, not where it is taken by its place in a pair. ' +
        `Write each item as an object, [{ ${object} }, ...], and call it by that name (\`item.cell(${name})\`)`;
    }
    // A list written as a prop (`<Table cols={[(t) => t.name]} />`).
    const expression = list.parent?.kind === k.JsxExpression ? list.parent : undefined;
    const attribute = expression?.parent?.kind === k.JsxAttribute ? expression.parent as Ast.JsxAttribute : undefined;
    if (!attribute) return undefined;
    const prop = this.text(attribute.name);
    const element = attribute.parent?.parent as Ast.JsxOpeningLikeElement | undefined;
    const tag = element ? this.text(element.tagName) : 'the component';
    const typed = this.typeAt(parameter.name);
    const typeText = this.checker.typeToString(this.withoutNullish(typed));
    const items = (parent as Ast.ArrayLiteralExpression).elements.map((each) => {
      const item = this.skipOuter(each);
      return this.isFunctionLiteral(item) && (item as Ast.ArrowFunction).parameters.length === 1 && !(item as Ast.ArrowFunction).parameters[0]!.type
        ? `(${this.text((item as Ast.ArrowFunction).parameters[0]!.name)}: ${typeText}) => ${this.shortText((item as Ast.ArrowFunction).body)}` : this.shortText(each);
    });
    return `"${name}" is a parameter of a function in the list written as <${tag} ${prop}>, and a call of an item of "${prop}" is followed to the ` +
      `functions of a list declared in a const of this module, not of one written where it is handed. Declare the list there and hand ` +
      `that: \`const ${prop} = [${items.join(', ')}]\`, <${tag} ${prop}={${prop}} />`;
  }

  /**
   * Why what a call of code out of sight gives back is lost where a path into the data is written in the call
   * (`get(todo, 'author').name`): the library reads the data at the path, and the compiler does not follow what it gives
   * back from there. The whole path, with what the code reads after the call, goes in the call (`get(todo, 'author.name')`).
   */
  private libraryPathWhy(node: Ast.Node): string | undefined {
    const k = this.kind;
    const call = this.skipOuter(node);
    if (call.kind !== k.CallExpression || !this.isExternalCall(call as Ast.CallExpression)) return undefined;
    const args = (call as Ast.CallExpression).arguments;
    // (The data itself, whose path starts with a field, or an object or list that holds it, `{ row: todo }`.)
    const data = args.find((argument) => this.carriedAt(argument).length > 0) ??
      args.find((argument) => this.heldTypenames(this.withoutNullish(this.typeAt(argument))).length > 0);
    const path = args.find((argument) => argument.kind === k.StringLiteral || argument.kind === k.NoSubstitutionTemplateLiteral);
    if (!data || !path) return undefined;
    const typenames = this.carriedAt(data);
    const first = (path as Ast.StringLiteral).text.split('.')[0]!;
    if (typenames.length && !typenames.some((typename) => !!this.schema.field(typename, first))) return undefined;
    // What the code reads of the result, by name (`.name` of `get(todo, 'author').name`).
    const read: string[] = [];
    let at: Ast.Node = node;
    while (at.parent?.kind === k.PropertyAccessExpression && same((at.parent as Ast.PropertyAccessExpression).expression, at)) {
      read.push((at.parent as Ast.PropertyAccessExpression).name.text);
      at = at.parent;
    }
    const callee = this.shortText((call as Ast.CallExpression).expression);
    const whole = `${(path as Ast.StringLiteral).text}${read.length ? `.${read.join('.')}` : '.<field>'}`;
    const fix = `${callee}(${args.map((argument) => same(argument, path) ? `'${whole}'` : this.shortText(argument)).join(', ')})`;
    return `it is what "${callee}" gives back of "${this.shortText(data)}" at '${(path as Ast.StringLiteral).text}', and the compiler does not ` +
      `follow what a library gives back from a path, to where it is read. Name the whole path the code reads where "${callee}" is called: ${fix}` +
      (read.length ? '' : ', with each field it reads in place of <field>');
  }

  private unfollowedSourceWhy(node: Ast.Node): string | undefined {
    const k = this.kind;
    const root = this.rootOf(node);
    if (root.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(root);
    if (!declaration || declaration.getSourceFile().fileName !== this.file) return undefined;
    const name = this.text(root);
    if (declaration.kind === k.VariableDeclaration && declaration.parent?.parent?.kind === k.ForOfStatement &&
      (declaration.parent.parent as Ast.ForOfStatement).awaitModifier) {
      const over = this.skipOuter((declaration.parent.parent as Ast.ForOfStatement).expression);
      const data = over.kind === k.CallExpression ? (over as Ast.CallExpression).arguments.find((argument) => this.carriedAt(argument).length) : undefined;
      return `"${name}" is what "for await" gets of "${this.shortText(over)}", and the compiler does not follow what an async iterator yields ` +
        `to where it is read (it follows for…of over a list). Loop over the list of data itself${data ? ` (\`for (const ${name} of ${this.text(data)})\`)` : ''}, ` +
        'or read the fields where the data is';
    }
    if (declaration.kind !== k.Parameter || !declaration.parent || !this.isFunctionLiteral(declaration.parent)) return undefined;
    let fn: Ast.Node = declaration.parent;
    while (fn.parent && this.isWrapper(fn.parent)) fn = fn.parent;
    const call = fn.parent;
    if (call?.kind !== k.CallExpression) return undefined;
    if (same((call as Ast.CallExpression).expression, fn)) {
      return `"${name}" is a parameter of a function called where it is written, and only a function the compiler can name gets a ` +
        `fragment. Declare it as a named function of this project and call that by its name (\`function format(...) { ... }\`, ` +
        `\`format(${(call as Ast.CallExpression).arguments.map((argument) => this.text(argument)).join(', ')})\`)`;
    }
    const callee = this.skipOuter((call as Ast.CallExpression).expression);
    const member = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : undefined;
    if ((member === 'call' || member === 'apply') && (call as Ast.CallExpression).arguments.some((argument) => same(argument, fn))) {
      const method = this.skipOuter((callee as Ast.PropertyAccessExpression).expression);
      const methodName = method.kind === k.PropertyAccessExpression ? (method as Ast.PropertyAccessExpression).name.text : undefined;
      const self = (call as Ast.CallExpression).arguments[0];
      const instead = methodName && self && !same(self, fn) ? ` (\`${this.text(self)}.${methodName}(...)\`)` : '';
      return `"${name}" is a parameter of a function handed to "${this.text(callee)}", and the compiler does not follow what a method ` +
        `run through .${member}() hands it. Call the method on the data itself${instead}`;
    }
    return undefined;
  }

  /**
   * For a read below a parameter typed by a union of props objects (`props.todo.text`, `todo.text` of `{ todo }`), why the
   * prop it reads gets no fragment (see `unionPropWhy`).
   */
  private unionMemberWhy(read: Ast.Node, root: Ast.Node): string | undefined {
    const k = this.kind;
    const declaration = this.declarationOf(root);
    let parameter: Ast.Node | undefined;
    let prop: string | undefined;
    if (declaration?.kind === k.Parameter) {
      parameter = declaration;
      let first = read;
      while (first.kind === k.PropertyAccessExpression || first.kind === k.ElementAccessExpression || first.kind === k.NonNullExpression) {
        const inner = this.skipOuter((first as Ast.PropertyAccessExpression).expression);
        if (same(inner, root)) break;
        first = inner;
      }
      prop = first.kind === k.PropertyAccessExpression ? (first as Ast.PropertyAccessExpression).name.text : undefined;
    } else if (declaration?.kind === k.BindingElement && declaration.parent?.parent?.kind === k.Parameter && !(declaration as Ast.BindingElement).dotDotDotToken) {
      const element = declaration as Ast.BindingElement;
      parameter = declaration.parent.parent;
      prop = this.nameOfProperty(element.propertyName ?? element.name);
    }
    return parameter && prop !== undefined ? this.unionPropWhy(this.typeAt(parameter), prop) : undefined;
  }

  /**
   * Why a read below a parameter of a function of the project is lost where the parameter holds the data inside a type of
   * the project's own (`todo.author` of `{ todo }: { todo: { text: string; author: User | null } }`, of `{ data: { todo:
   * Pick<Todo, 'author'> } }`): a fragment is made for a parameter typed by a schema type or some of its fields, or a prop
   * of a props object typed so (see `projectedSlots`), not for what a type of the project's holds deeper. Not "receive the
   * data as a parameter": it is one.
   */
  private parameterMemberWhy(node: Ast.Node): string | undefined {
    const k = this.kind;
    const read = this.skipOuter(node);
    let root = read;
    while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression || root.kind === k.NonNullExpression) {
      root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
    }
    if (root.kind !== k.Identifier || same(root, read) || !this.facts.carried(this.typeAt(read)).length || this.facts.carried(this.typeAt(root)).length) return undefined;
    // (A parameter is this module's: a declaration of another file is no parameter of a function read here.)
    const parameterOf = (name: Ast.Node): FnNode | undefined => {
      let declaration = this.declarationOf(name);
      if (!declaration || declaration.getSourceFile().fileName !== this.file) return undefined;
      while (declaration?.kind === k.BindingElement) declaration = declaration.parent?.parent;
      return declaration?.kind === k.Parameter && declaration.parent && this.isFnNode(declaration.parent) ? declaration.parent as FnNode : undefined;
    };
    let fn = parameterOf(root);
    if (!fn) return undefined;
    // An item of a list the parameter holds, read in a function handed to a method of the list (`todo.map((item) =>
    // item.author)` of `{ todo }: { todo: readonly { author: User | null }[] }`): the list's parameter is the one to type.
    if (!this.functionName(fn) && this.isFunctionLiteral(fn)) {
      let argument: Ast.Node = fn;
      while (argument.parent && this.isWrapper(argument.parent)) argument = argument.parent;
      const call = argument.parent;
      const callee = call?.kind === k.CallExpression && (call as Ast.CallExpression).arguments.some((each) => same(each, argument))
        ? this.skipOuter((call as Ast.CallExpression).expression) : undefined;
      const list = callee?.kind === k.PropertyAccessExpression ? this.skipOuter((callee as Ast.PropertyAccessExpression).expression) : undefined;
      const outer = list?.kind === k.Identifier && this.facts.isList(this.withoutNullish(this.typeAt(list))) &&
        !this.facts.carried(this.typeAt(list)).length ? parameterOf(list) : undefined;
      if (outer) [root, fn] = [list!, outer];
    }
    const name = this.functionName(fn);
    if (!name || !fn.body) return undefined;
    const holder = this.text(root);
    // An event (`(e: Event) => (e as CustomEvent<Todo>).detail`): what is put in its detail where it is dispatched is not
    // followed to here, however "e" is typed.
    const event = this.typeAt(root).getSymbol?.();
    if (event && /Event$/.test(event.name) && /\bdetail\b/.test(this.text(read)) &&
      (event.declarations ?? []).some((each) => /[\\/]lib\.[\w.]+\.d\.ts$/.test(each.path)) && (event.declarations ?? []).every((each) => isExternalPath(each.path))) {
      return `"${holder}" is an event, and the compiler does not follow what is put in its detail where it is dispatched to where it is ` +
        'read here. Put a plain object of the fields it reads in detail where the event is made (`new CustomEvent(type, { detail: { ... } })`), ' +
        'or call a function of this project with the data where it is dispatched';
    }
    // A member of a union of props objects (`{ todo: Todo; kind: 'a' } | { todo: object; kind: 'b' }`): which member, by the
    // parameter's declared type (where it is read, it may be narrowed to one member).
    const member = this.unionMemberWhy(read, root);
    if (member) return `"${holder}" is a parameter of "${name}", and ${member}`;
    return `"${holder}" is a parameter of "${name}", but it holds the data inside a type of the project's own, and only a parameter ` +
      `typed by a schema type or by some of its fields (Pick<>, Omit<>), or a prop typed so, gets a fragment. Type "${holder}" by the ` +
      'schema type, or by the fields it reads';
  }

  /**
   * Why data read from a parameter of a function put in a list or a Map after it is made (`renders.push((todo) => ...)`,
   * `byKind.set('done', (todo) => ...)`) is lost: a call of what the list or Map holds is followed to what is written
   * where it is declared, and not when something changes it (TACTIQL1055 there names the change). Written there, it is.
   */
  private keptFunctionWhy(node: Ast.Node): string | undefined {
    const k = this.kind;
    // (The read's origin is the list it is put in, whose items it is taken for: the parameter is the name the read starts at.)
    let root = this.skipOuter(node);
    while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression || root.kind === k.CallExpression) {
      root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
    }
    const parameter = (root.kind === k.Identifier ? this.declarationOf(root) : undefined) as Ast.ParameterDeclaration | undefined;
    if (parameter?.kind !== k.Parameter || parameter.name.kind !== k.Identifier) return undefined;
    const fn = parameter.parent;
    if (!fn || !this.isFunctionLiteral(fn)) return undefined;
    let argument: Ast.Node = fn;
    while (argument.parent && this.isWrapper(argument.parent)) argument = argument.parent;
    const call = argument.parent as Ast.CallExpression | undefined;
    if (call?.kind !== k.CallExpression || !call.arguments.some((each) => same(each, argument))) return undefined;
    const member = this.calleeMember(call.expression);
    const map = member?.name === 'set' && call.arguments.length === 2 && same(call.arguments[1], argument);
    if (!member?.receiver || !(map || ((member.name === 'push' || member.name === 'unshift') && !call.arguments.some((each) => each.kind === k.SpreadElement)))) return undefined;
    const holder = this.text(member.receiver);
    const written = map ? `new Map([[${this.text(call.arguments[0]!)}, ${this.text(fn)}], ...])` : `[${this.text(fn)}, ...]`;
    return `"${this.text(parameter.name)}" is a parameter of a function put in "${holder}" at ${this.host.position(call)} (\`${this.shortText(call)}\`), ` +
      `and a call of what "${holder}" holds is followed to the functions written where it is declared, not to ones put in it after. ` +
      `Write it there with the others: ${holder} = ${written}`;
  }

  /**
   * Why data read from a parameter of a function kept in state (`useState(() => (t: Todo) => t.text)`, called `fmt(todo)`) is
   * lost: a call of what a state holds is not followed to the function. A const or a ref holding it is.
   */
  private stateFunctionWhy(node: Ast.Node): string | undefined {
    const k = this.kind;
    let root = this.skipOuter(node);
    while (root.kind === k.PropertyAccessExpression || root.kind === k.ElementAccessExpression || root.kind === k.CallExpression) {
      root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
    }
    const parameter = (root.kind === k.Identifier ? this.declarationOf(root) : undefined) as Ast.ParameterDeclaration | undefined;
    if (parameter?.kind !== k.Parameter || parameter.name.kind !== k.Identifier) return undefined;
    const fn = parameter.parent;
    if (!fn || !this.isFunctionLiteral(fn)) return undefined;
    // The function itself, or what a function given to useState returns (its initializer: `() => (t) => ...`).
    let given: Ast.Node = fn;
    while (given.parent && this.isWrapper(given.parent)) given = given.parent;
    if (given.parent && this.isFunctionLiteral(given.parent) && same((given.parent as Ast.ArrowFunction).body, given)) {
      given = given.parent;
      while (given.parent && this.isWrapper(given.parent)) given = given.parent;
    }
    const call = given.parent as Ast.CallExpression | undefined;
    if (call?.kind !== k.CallExpression || !same(call.arguments[0], given) || this.hookName(call.expression) !== 'useState') return undefined;
    let held: Ast.Node = call;
    while (held.parent && this.isWrapper(held.parent)) held = held.parent;
    const pattern = held.parent?.kind === k.VariableDeclaration ? (held.parent as Ast.VariableDeclaration).name : undefined;
    const first = pattern?.kind === k.ArrayBindingPattern ? (pattern as Ast.ArrayBindingPattern).elements[0] : undefined;
    const bound = first?.kind === k.BindingElement ? (first as Ast.BindingElement).name : undefined;
    const name = bound?.kind === k.Identifier ? this.text(bound) : 'fn';
    return `"${this.text(parameter.name)}" is a parameter of a function kept in state at ${this.host.position(call)} (\`${this.shortText(call)}\`), ` +
      `and a call of what a state holds, ${name}(...), is not followed to the function. Keep it in a const, \`const ${name} = ${this.shortText(fn)}\`, ` +
      `or a ref, \`const ${name} = useRef(${this.shortText(fn)})\` called as ${name}.current(...), and the compiler follows each call of it`;
  }

  /** The `?:` a `const` holds whose branch is the function `node`'s data is a parameter of (see `chosenFunctionWhy`). */
  private chosenFunctionOf(node: Ast.Node): { parameter: Ast.ParameterDeclaration; conditional: Ast.ConditionalExpression; declaration: Ast.VariableDeclaration } | undefined {
    const k = this.kind;
    const parameter = this.originNodeOf(node) as Ast.ParameterDeclaration;
    if (parameter.kind !== k.Parameter || parameter.name.kind !== k.Identifier) return undefined;
    const fn = parameter.parent;
    if (!fn || !this.isFunctionLiteral(fn)) return undefined;
    let branch: Ast.Node = fn;
    while (branch.parent && this.isWrapper(branch.parent)) branch = branch.parent;
    const conditional = branch.parent as Ast.ConditionalExpression | undefined;
    if (conditional?.kind !== k.ConditionalExpression || same(conditional.condition, branch)) return undefined;
    let held: Ast.Node = conditional;
    while (held.parent && this.isWrapper(held.parent)) held = held.parent;
    const declaration = held.parent as Ast.VariableDeclaration | undefined;
    if (declaration?.kind !== k.VariableDeclaration || !same(declaration.initializer, held) || declaration.name.kind !== k.Identifier) return undefined;
    return { parameter, conditional, declaration };
  }

  /**
   * Why data read from a parameter of a function a `const` holds as one branch of `?:`
   * (`const run = flag ? a.remove : (t) => rename(t)`) is lost: a call of the `const` is
   * not followed into the functions it chooses between. Named, each is called where it is
   * chosen.
   */
  private chosenFunctionWhy(node: Ast.Node): string | undefined {
    const k = this.kind;
    const found = this.chosenFunctionOf(node);
    if (!found) return undefined;
    const { parameter, conditional, declaration } = found;
    const holder = (declaration.name as Ast.Identifier).text;
    const calls = this.usesOf(declaration.name as Ast.Identifier).filter((use) =>
      use.parent?.kind === k.CallExpression && same((use.parent as Ast.CallExpression).expression, use));
    if (calls.length !== 1) return undefined;
    const args = (calls[0]!.parent as Ast.CallExpression).arguments.map((argument) => this.text(argument)).join(', ');
    const named: string[] = [];
    const callOf = (option: Ast.Node, suffix: string): string => {
      const inner = this.skipOuter(option);
      if (!this.isFunctionLiteral(inner)) return `${this.text(option)}(${args})`;
      const name = `${holder}${suffix}`;
      named.push(`const ${name} = ${this.text(inner)};`);
      return `${name}(${args})`;
    };
    const chosen = `${this.text(conditional.condition)} ? ${callOf(conditional.whenTrue, 'A')} : ${callOf(conditional.whenFalse, 'B')}`;
    return `"${this.text((parameter as Ast.ParameterDeclaration).name)}" is a parameter of one of the two functions "${holder}" chooses between with ` +
      `"${this.text(conditional.condition)} ? ... : ...", and a call of "${holder}" is not followed into a function chosen that way. Give each function a name and call the one chosen where it is chosen: ` +
      `${named.join(' ')} then ${chosen} in place of ${holder}(${args})`;
  }

  /**
   * Why data read from a rest parameter (`(...list: Todo[]) => list.map((t) => t.text)`) is
   * lost: the items are not followed back to the arguments a call passes. Taken as one
   * parameter, the list a call passes is.
   */
  private restParameterWhy(node: Ast.Node): string | undefined {
    const k = this.kind;
    const parameter = this.originNodeOf(node) as Ast.ParameterDeclaration;
    if (parameter.kind !== k.Parameter || !parameter.dotDotDotToken || parameter.name.kind !== k.Identifier) return undefined;
    const fn = parameter.parent;
    if (!fn || !this.isFnNode(fn) || isExternalPath(fn.getSourceFile().fileName)) return undefined;
    const name = this.text(parameter.name);
    // A list the query gives is readonly: the parameter takes one (`readonly Todo[]`), as a list of any kind passes there.
    const one = this.text(parameter).replace(/^\.\.\.\s*/, '').replace(/:\s*(?!readonly\b)([^=]*\[\])$/, ': readonly $1');
    const index = (fn as FnNode).parameters.indexOf(parameter);
    // Where it is called, written with the list: `remove(...todos)` → `remove(todos)`, `f(a, b)` → `f([a, b])`.
    let call: Ast.CallExpression | undefined;
    const visit = (child: Ast.Node): void => {
      if (call) return;
      if (child.kind === k.CallExpression) {
        const candidate = child as Ast.CallExpression;
        const callee = this.skipOuter(candidate.expression);
        const declared = callee.kind === k.Identifier ? this.declarationOf(callee) : undefined;
        const held = declared?.kind === k.VariableDeclaration && (declared as Ast.VariableDeclaration).initializer &&
          same(this.skipOuter((declared as Ast.VariableDeclaration).initializer!), fn);
        if ((same(declared, fn) || held || this.actionsOf(callee)?.some((run) => same(run, fn))) && candidate.arguments.length > index) call = candidate;
      }
      child.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    let where = `f(list) in place of f(...list), f([a, b]) in place of f(a, b)`;
    if (call) {
      const items = call.arguments.slice(index);
      const spread = items.length === 1 && items[0]!.kind === k.SpreadElement;
      const list = spread ? this.text((items[0] as Ast.SpreadElement).expression)
        : `[${items.map((item) => this.text(item)).join(', ')}]`;
      const head = call.arguments.slice(0, index).map((argument) => this.text(argument));
      where = `${this.text(call.expression)}(${[...head, list].join(', ')}) in place of ${this.text(call)}`;
    }
    return `"${name}" is a rest parameter, whose items the compiler does not follow back to the arguments a call passes. ` +
      `Take the list as one parameter, (${one}) in place of (${this.text(parameter)}), and pass a list where it is called: ${where}`;
  }

  /**
   * TACTIQL1001 once per origin (see `originOf`): the first read in the module says why, and
   * the others are listed with it, so one lost value is one diagnostic however often it
   * is read.
   */
  protected groupUntraced(): void {
    const groups = new Map<string, Diagnostic[]>();
    for (const [diagnostic, origin] of this.untracedOrigins) groups.set(origin, [...(groups.get(origin) ?? []), diagnostic]);
    const dropped = new Set<Diagnostic>();
    for (const [origin, group] of groups) {
      if (group.length < 2) continue;
      const [first, ...rest] = [...group].sort((a, b) => a.start - b.start || a.end - b.end);
      const chosen = origin.startsWith('chosen:');
      const also = rest.map((other) => ({
        file: this.file, start: other.start, end: other.end, line: other.line, column: other.column,
        message: chosen
          ? `also read here, in the other function chosen: "${this.sourceFile.text.slice(other.start, other.end)}"`
          : `also read here, from the same data: "${this.sourceFile.text.slice(other.start, other.end)}"`,
      }));
      first!.related = [...(first!.related ?? []), ...also];
      first!.message += chosen
        ? ' The other function chosen reads it too (listed as related): this fixes both.'
        : ` The same data is read in ${rest.length} other place${rest.length > 1 ? 's' : ''} (listed as related), which this fixes too.`;
      for (const other of rest) dropped.add(other);
    }
    if (!dropped.size) return;
    const kept = this.diagnostics.filter((diagnostic) => !dropped.has(diagnostic));
    this.diagnostics.splice(0, this.diagnostics.length, ...kept);
  }

  /**
   * One state or store, one diagnostic. Schema data put in `useState` or in a store
   * (`create(...)` of zustand, kept in a module-level `use...` const) is reported where it is
   * read, where it is handed to the setter, and inside the store's own actions: one cause the
   * user fixes in one place. The diagnostics whose subject is the same state or store are
   * folded into one, at the place the query's data is handed to it (`setSelected(todo)`,
   * `useState(todos)`, `add(todo)`), with a message for the kind of holder and the others as
   * related locations. Every one stays an error: folding changes what is said, not whether
   * the module compiles. A store read in another module is reported there, with the same message.
   */
  protected groupKept(): void {
    const groups = new Map<string, { holder: KeptHolder; members: Diagnostic[] }>();
    for (const diagnostic of this.diagnostics) {
      if (diagnostic.severity !== 'error' || !KEPT_CODES.has(diagnostic.code)) continue;
      let node = this.nodeAt(diagnostic.start, diagnostic.end);
      // `{ columns }`: the value is the name's.
      if (node?.kind === this.kind.ShorthandPropertyAssignment) node = (node as Ast.ShorthandPropertyAssignment).name;
      const holder = node && this.keptHolderOf(node);
      if (!holder) continue;
      const group = groups.get(holder.key) ?? { holder, members: [] };
      group.members.push(diagnostic);
      groups.set(holder.key, group);
    }
    const replaced = new Map<Diagnostic, Diagnostic | undefined>();
    for (const { holder, members } of groups.values()) {
      members.sort((a, b) => a.start - b.start || a.end - b.end);
      const handoff = this.keptHandoff(holder);
      const at = handoff ?? this.nodeAt(members[0]!.start, members[0]!.end)!;
      const types = [...new Set([...(handoff ? this.carriedAt(handoff) : []), ...members.flatMap((member) => {
        const node = this.nodeAt(member.start, member.end);
        return node ? this.carriedAt(node) : [];
      })])];
      const start = at.getStart(this.sourceFile);
      const others = members.filter((member) => member.start !== start || member.end !== at.end);
      // A place once: the members by where they start (`fn` and `fn(s.todos)` are one), the
      // places they listed already by their span (`todo` and `todo.author` are two reads).
      const starts = new Set<number>([start]);
      const spans = new Set<string>();
      const related = [
        ...others.filter((other) => !starts.has(other.start) && !!starts.add(other.start)).map((other) => this.host.locate(this.file, other.start, other.end,
          `also here, the same ${holder.kind === 'class' ? 'class component' : holder.kind === 'callback' ? `function handed to "${holder.name}"` : this.dataHandedToHook(holder) ? `result of ${holder.hook}` : holder.kind}: "${this.sourceFile.text.slice(other.start, other.end)}"`)),
        ...members.flatMap((member) => member.related ?? [])
          .filter((location) => location.file !== this.file || !starts.has(location.start)),
      ].filter((location) => location.file !== this.file || !spans.has(`${location.start}:${location.end}`) && !!spans.add(`${location.start}:${location.end}`));
      const count = related.filter((location) => location.message.startsWith('also ')).length;
      // (A function handed to a library: the type of its parameter, the rows, also a part of the data's type, not that of a
      // field read of it.)
      const row = holder.kind === 'callback' ? holder.fn?.parameters[0]?.name : undefined;
      const callbackType = row ? this.rowsTypename(row) : undefined;
      let message = this.keptMessage(holder, callbackType ?? types[0] ?? 'schema');
      if (count) message += ` It is ${holder.kind === 'store' ? 'used' : holder.kind === 'class' || holder.kind === 'callback' ? 'read' : 'read or set'} in ${count} other place${count > 1 ? 's' : ''} (listed as related), which this fixes too.`;
      const recipe: RecipeId<'TACTIQL1001'> = holder.kind === 'callback' || this.handedToHook(holder) ? 'plain-rows' : holder.kind === 'class' ? 'function-component' : holder.kind === 'store' ? 'store-ids-or-rows' :
        holder.list ? (holder.hook === 'useRef' && this.stateRefusals.has(holder.key) ? 'readonly-ref' : 'keep-the-order') : 'keep-the-id';
      const folded = this.diagnostic('error', codes.untraceable, start, at.end, message, { recipe, related: related.length ? related : undefined });
      replaced.set(members[0]!, folded);
      for (const member of members.slice(1)) replaced.set(member, undefined);
    }
    if (!replaced.size) return;
    const kept = this.diagnostics.flatMap((diagnostic) => replaced.has(diagnostic) ? (replaced.get(diagnostic) ? [replaced.get(diagnostic)!] : []) : [diagnostic]);
    this.diagnostics.splice(0, this.diagnostics.length, ...kept);
  }

  /**
   * For a message: the schema type of the rows a library hands a function, by its parameter (`row`): its own type, or the
   * type some of whose fields it has (`Pick<Repository, 'name' | 'owner'>`, also through an alias, `projectedFrom`). Else a
   * type the rows hold (one of a field's, `heldTypenames`).
   */
  private rowsTypename(row: Ast.Node): string | undefined {
    const type = this.withoutNullish(this.typeAt(row));
    return this.facts.direct(type)[0] ?? this.projectedFrom(this.checker.getPropertiesOfType(type)) ??
      this.heldTypenames(type)[0] ?? this.carriedAt(row)[0];
  }

  /**
   * How a state hook keeps `ids` (`todos.map((todo) => todo.id)`) in place of the list, written for the hook's own
   * arguments: the initial value where each takes it, with what else it is given (a reducer, an update) written as
   * a placeholder that says it now keeps ids.
   */
  private idsKept(holder: KeptHolder, ids: string, kept = 'the ids'): string {
    const args = holder.call?.arguments ?? [];
    switch (holder.hook) {
      case 'useState':
        return `useState(() => ${ids})`;
      case 'useRef':
      case 'useDeferredValue':
        return `${holder.hook}(${ids})`;
      case 'useReducer':
        return `useReducer(<reducer of ids>, ${ids}) (in place of <reducer of ids>, a reducer that takes and gives back the ids)`;
      case 'useActionState':
        return `useActionState(<action of ids>, ${ids}) (in place of <action of ids>, an action that takes and gives back ${kept})`;
      case 'useOptimistic':
        return args.length > 1
          ? `useOptimistic(${ids}, <update of ids>) (in place of <update of ids>, an update that takes and gives back ${kept})`
          : `useOptimistic(${ids})`;
      case 'useSyncExternalStore':
        return `put ${ids} in the store, and give them back from its snapshot${args[1] ? ` (${this.shortText(args[1])})` : ''}`;
      default:
        return `${ids}, in what ${holder.hook} keeps`;
    }
  }

  private keptMessage(holder: KeptHolder, type: string): string {
    if (holder.kind === 'class') return this.classComponentMessage(holder);
    if (holder.kind === 'callback') return this.libraryCallbackMessage(holder, type);
    const one = type === 'schema' ? 'row' : type.charAt(0).toLowerCase() + type.slice(1);
    const many = `${one}s`;
    const data = type === 'schema' ? 'schema data' : `${type} data`;
    if (holder.kind === 'store') {
      return `The store "${holder.name}" keeps ${data} outside the component, and the compiler cannot see who reads a store, ` +
        'so it cannot tell which fields to fetch for it. ' +
        `Put ids in the store (${many}.map((${one}) => ${one}.id)) and look the ${many} up in the query's data where they are read, ` +
        `or put plain objects with the fields that are read: set({ ${many}: ${many}.map((${one}) => ({ id: ${one}.id, ... })) }).`;
    }
    const hook = holder.hook;
    const refused = this.stateRefusals.get(holder.key);
    if (holder.pages) {
      return `"${holder.name}" keeps pages of ${type} appended one after another (${hook}), ` +
        (refused ? `and ${refused}. ` : 'so where they are read the compiler cannot tell which query\'s data they hold, or whether that query has changed since. ') +
        `Pages appended to state one after another are what ${START_PAGES}() is for: it reads each page from its query and keeps them all current.`;
    }
    const handed = this.handedToHook(holder);
    if (handed) {
      return `"${holder.name}" holds ${data} that ${hook} gives back from what it was handed ("${this.shortText(handed)}"), and the compiler cannot see into ${hook}, ` +
        `so where "${holder.name}" is read it cannot tell which query's data that is. Hand ${hook} plain rows made from the query's data, ` +
        `const rows = ${many}.map((${one}) => ({ id: ${one}.id, ... })), and read the fields of those rows instead.`;
    }
    const ref = hook === 'useRef';
    const reduced = hook === 'useReducer';
    const followed = ref
      ? `A ref is followed when this component uses it only as "${holder.name}.current", which it reads and assigns whole with data of a query it starts or of its props; then a read of "${holder.name}.current" is fetched like a read of that data. `
      : reduced
        ? `A reducer's state is followed when its reducer is a function of this module handed to this useReducer alone, and ${holder.setter ?? 'dispatch'} is only called here, with data of a query it starts or of its props; then a read of "${holder.name}" is fetched like a read of that data. `
        : `State is followed when this component is the only place it is set, with data of a query it starts or of its props; then a read of "${holder.name}" is fetched like a read of that data. `;
    const setHere = ref ? `Assign it whole only here (${holder.name}.current = ${one})` : reduced ? `Call ${holder.setter ?? 'dispatch'} only here` : 'Set it only here';
    if (holder.list) {
      return `"${holder.name}" keeps a list of ${type} across renders (${hook}), ` +
        // (A ref that collects rows is followed typed as a list that cannot change, assigned whole: `useRef<Todo[]>` with
        // `seen.current = [...seen.current, todo]` is refused, `useRef<readonly Todo[]>` with it is not.)
        (refused ? `and ${refused}. ${followed}${ref ? `Type it as a list that cannot be changed in place and assign it whole only here: useRef<readonly ${type}[]>([]), ` +
          `with ${holder.name}.current = [...${holder.name}.current, ${one}]` : setHere}, or keep` : 'so where it is read the compiler cannot tell which query\'s data it holds, or whether that query has changed since. Keep') +
        ' ' +
        `the order as ids: ${this.idsKept(holder, `${many}.map((${one}) => ${one}.id)`)}, and look each ${one} up in the query's current data ` +
        `(${many}.find((${one}) => ${one}.id === id)). A ${one} the query brings later is not in the order until its id is added.`;
    }
    const id = `${holder.name}Id`;
    if (refused) {
      return `"${holder.name}" keeps a ${type === 'schema' ? 'schema object' : type} across renders (${hook}), and ${refused}. ${followed}` +
        `${setHere}, or keep the id instead (${reduced ? `${holder.setter ?? 'dispatch'}({ type: 'pick', id: ${one}.id })` : holder.setter ? `${holder.setter}(${one}.id)` : `${hook}(${one}.id)`}) and look the ${one} up in the query's current data: ` +
        `${many}.find((${one}) => ${one}.id === ${id}).`;
    }
    // What these give back is what the action or update returns, not what their second value is called with (a form's data).
    const from = hook === 'useActionState' ? holder.call?.arguments[1] : hook === 'useOptimistic' ? holder.call?.arguments[0] : undefined;
    const first = from && this.facts.direct(this.withoutNullish(this.typeAt(from))).length && !this.shortText(from).includes('...') ? `${this.shortText(from)}.id` : `${one}.id`;
    return `"${holder.name}" keeps a ${type === 'schema' ? 'schema object' : type} across renders (${hook}), so where it is read the compiler cannot tell which query's data it holds, ` +
      'or whether that query has changed since. ' +
      `Keep the id instead (${hook === 'useActionState' || hook === 'useOptimistic' ? this.idsKept(holder, first, 'the id') : holder.setter ? `${holder.setter}(${one}.id)` : hook === 'useRef' || hook === 'useState' ? `${hook}(${one}.id)` : `${one}.id, in what ${hook} keeps`}), and look the ${one} up in the query's current data: ` +
      `${many}.find((${one}) => ${one}.id === ${id}).`;
  }

  /** `dataHandedToHook`, except for a ref or a reducer's state the compiler would follow but for the refusal it says: that is the cause. */
  private handedToHook(holder: KeptHolder): Ast.Node | undefined {
    if (holder.kind === 'state' && (holder.hook === 'useRef' || holder.hook === 'useReducer') && this.stateRefusals.has(holder.key)) return undefined;
    return this.dataHandedToHook(holder);
  }

  /**
   * The schema data a hook is handed as a member of an object of options (TanStack's `useReactTable({ data: todos })`,
   * downshift's `useSelect({ items })`), where what it gives back holds it: the data itself, a schema object or a list of
   * them. Not data handed as the argument itself (`useState(todo)`, `useRef(todo)`), which the hook keeps across renders,
   * nor a value that holds it (jotai's `useAtomValue(todoAtom)` gives back what the atom keeps). Decided by the call as
   * written and the types, not by the hook's name.
   */
  private dataHandedToHook(holder: KeptHolder): Ast.Node | undefined {
    const k = this.kind;
    if (holder.kind !== 'state' || !holder.call) return undefined;
    const data = (node: Ast.Node): boolean => {
      const type = this.withoutNullish(this.typeAt(node));
      return this.facts.direct(type).length > 0 || (this.facts.isList(type) && this.listItemTypes(type).some((item) => this.facts.direct(this.withoutNullish(item)).length > 0));
    };
    for (const argument of holder.call.arguments) {
      const plain = this.skipOuter(argument);
      if (plain.kind !== k.ObjectLiteralExpression) continue;
      for (const property of (plain as Ast.ObjectLiteralExpression).properties) {
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
        if (value && data(this.skipOuter(value))) return this.skipOuter(value);
      }
    }
    return undefined;
  }

  private libraryCallbackMessage(holder: KeptHolder, type: string): string {
    const k = this.kind;
    const fn = holder.fn!;
    const parameter = fn.parameters[0]!.name as Ast.Identifier;
    // What it reads of its parameter: the longest paths (`author.name` of `todo.author.name`), and the paths a library call
    // names of it (`get(todo, 'author.name')`).
    const paths: string[] = [];
    for (const use of this.usesOf(parameter)) {
      for (const path of this.untracedNames.get(use.getStart(this.sourceFile)) ?? []) if (!paths.includes(path)) paths.push(path);
      let read: Ast.Node = use;
      const names: string[] = [];
      while (read.parent?.kind === k.PropertyAccessExpression && same((read.parent as Ast.PropertyAccessExpression).expression, read)) {
        read = read.parent;
        names.push((read as Ast.PropertyAccessExpression).name.text);
      }
      if (names.length && !paths.includes(names.join('.'))) paths.push(names.join('.'));
    }
    const one = parameter.text;
    const many = `${type.charAt(0).toLowerCase()}${type.slice(1)}`.replace(/([^aeiou])y$/, '$1ie').replace(/(s|x|ch|sh)$/, '$1e') + 's';
    // The plain row keeps each path where it was (see `plainFields`).
    const fields = this.plainFields([type], one, paths.filter((path) => path !== 'id'));
    const reads = paths.length ? paths.map((path) => `"${path}"`).join(', ') : 'fields';
    return `The function handed to "${holder.name}" reads ${reads} of ${/^[AEIOU]/.test(type) ? 'an' : 'a'} ${type}, but the compiler cannot see which query's ${many} the library gives it, ` +
      'so it cannot add those fields to the query. ' +
      `Give the library plain rows made from the query's data, const rows = ${many}.map((${one}) => ({ id: ${one}.id${fields.length ? `, ${fields.join(', ')}` : ''} })), ` +
      `and type what reads them by that row instead of ${type}.`;
  }

  private classComponentMessage(holder: KeptHolder): string {
    const k = this.kind;
    const owner = holder.store as Ast.ClassLikeDeclaration;
    const names = new Set<string>();
    const elements = (pattern: Ast.ObjectBindingPattern): void => {
      for (const element of pattern.elements) {
        const key = element.propertyName ?? element.name;
        if (key?.kind === k.Identifier) names.add((key as Ast.Identifier).text);
      }
    };
    // The props React or Preact hands a method (`componentDidUpdate(prev)`, Preact's `render(props)`).
    for (const fn of this.calledByReact(owner)) {
      const given = fn.parameters[0]?.name;
      if (given?.kind === k.ObjectBindingPattern) elements(given as Ast.ObjectBindingPattern);
      if (given?.kind !== k.Identifier || !fn.body) continue;
      const read = (at: Ast.Node): void => {
        if (at.kind === k.PropertyAccessExpression) {
          const inner = this.skipOuter((at as Ast.PropertyAccessExpression).expression);
          if (inner.kind === k.Identifier && (inner as Ast.Identifier).text === (given as Ast.Identifier).text) names.add((at as Ast.PropertyAccessExpression).name.text);
        }
        at.forEachChild(read);
      };
      read(fn.body);
    }
    const visit = (at: Ast.Node): void => {
      if (at.kind === k.PropertyAccessExpression) {
        const inner = this.skipOuter((at as Ast.PropertyAccessExpression).expression);
        if (inner.kind === k.PropertyAccessExpression && this.skipOuter((inner as Ast.PropertyAccessExpression).expression).kind === k.ThisKeyword &&
            (inner as Ast.PropertyAccessExpression).name.text === 'props') names.add((at as Ast.PropertyAccessExpression).name.text);
      }
      if (at.kind === k.VariableDeclaration && (at as Ast.VariableDeclaration).name.kind === k.ObjectBindingPattern) {
        const initializer = (at as Ast.VariableDeclaration).initializer;
        const plain = initializer && this.skipOuter(initializer);
        if (plain?.kind === k.PropertyAccessExpression && this.skipOuter((plain as Ast.PropertyAccessExpression).expression).kind === k.ThisKeyword &&
            (plain as Ast.PropertyAccessExpression).name.text === 'props') elements((at as Ast.VariableDeclaration).name as Ast.ObjectBindingPattern);
      }
      at.forEachChild(visit);
    };
    visit(owner);
    const extended = owner.heritageClauses?.flatMap((clause) => clause.types as readonly Ast.ExpressionWithTypeArguments[]).find((type) => type.typeArguments?.length);
    const props = extended ? this.shortText(extended.typeArguments![0]!) : 'Props';
    const fields = names.size ? `{ ${[...names].join(', ')} }` : 'props';
    return `"${holder.name}" is a class component, and the compiler follows the props of function components only: it cannot tell which query the props of a class come from, ` +
      'so it cannot add the fields the class reads. ' +
      `Write it as a function component that takes its props as a parameter, function ${holder.name}(${fields}: ${props}) { ... }, with the body of render() ` +
      '(state goes to useState, componentDidMount and componentDidUpdate to useEffect).';
  }

  /**
   * The first place in this module where the query's data is handed to the holder: the
   * setter or an action called with schema data, or the state hook called with it.
   */
  private keptHandoff(holder: KeptHolder): Ast.Node | undefined {
    const k = this.kind;
    if (holder.kind === 'class' || holder.kind === 'callback') return undefined;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (found) return;
      if (holder.store && same(node, holder.store)) return;
      if (node.kind === k.CallExpression) {
        const call = node as Ast.CallExpression;
        const root = this.keptRoot(call.expression);
        const own = root && this.holderOfIdentifier(root, 0);
        const self = same(holder.call, call);
        if ((own?.key === holder.key || self) && !(holder.store && this.within(call, holder.store))) {
          const argument = call.arguments.find((argument) => !this.isFunctionLiteral(this.skipOuter(argument)) &&
            (this.carriedAt(argument).length || this.typeHolds(this.typeAt(argument))));
          if (argument && (!self || holder.kind === 'state')) {
            found = argument;
            return;
          }
        }
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    return found;
  }

  protected within(node: Ast.Node, outer: Ast.Node): boolean {
    for (let at: Ast.Node | undefined = node; at; at = at.parent) if (same(at, outer)) return true;
    return false;
  }

  /** The identifier a callee or a read starts at: `useStore` of `useStore.getState().add`, `order` of `order.map`. */
  private keptRoot(expression: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let node = this.skipOuter(expression);
    for (let steps = 0; steps < 16; steps++) {
      if (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression || node.kind === k.CallExpression) {
        node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
      } else return node.kind === k.Identifier ? node : undefined;
    }
    return undefined;
  }

  /** The state or store a diagnostic at `node` is about (see `groupKept`). */
  protected keptHolderOf(node: Ast.Node): KeptHolder | undefined {
    const k = this.kind;
    const component = this.classComponentReading(node);
    if (component) return component;
    const kept = this.stateOrStoreOf(node);
    return kept ?? this.libraryCallbackReading(node);
  }

  private stateOrStoreOf(node: Ast.Node): KeptHolder | undefined {
    const k = this.kind;
    // Inside a store's own code (its actions, a slice it spreads in), or in what is handed to
    // a setter, an action or a store's own methods (`setSelected(todo)`, `useStore.setState(...)`).
    for (let at: Ast.Node | undefined = node; at && at.kind !== k.SourceFile; at = at.parent) {
      if (at.kind === k.VariableDeclaration) {
        const store = this.storeDeclaration(at) ?? this.sliceOf(at);
        if (store) return store;
      }
      if (at.kind === k.CallExpression && at !== node) {
        const call = at as Ast.CallExpression;
        const argument = call.arguments.find((each) => this.within(node, each));
        const root = argument ? this.keptRoot(call.expression) : undefined;
        const holder = root && this.holderOfIdentifier(root, 0);
        // The hook a library made, called with the data as a value (`const useStyles = makeStyles(...)`, `useStyles(props)`), not
        // with a selector or a function it runs: data handed to a library, as to a hook imported (TACTIQL1007 says so), not kept.
        if (holder && holder.kind === 'store' && holder.name === this.text(root!) && same(this.skipOuter(call.expression), root) &&
          !this.isFunctionLiteral(this.skipOuter(argument!)) &&
          !this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(argument!))).length) continue;
        if (holder) return holder;
      }
    }
    // Read from what the state or the store holds.
    const origin = this.originNodeOf(node);
    const direct = origin.kind === k.CallExpression ? this.holderOfHookCall(origin as Ast.CallExpression)
      : origin.kind === k.BindingElement || origin.kind === k.VariableDeclaration ? this.holderOfDeclaration(origin, 0) : undefined;
    if (direct) return direct;
    let found: KeptHolder | undefined;
    const visit = (inner: Ast.Node): void => {
      if (found) return;
      if (inner.kind === k.Identifier) found = this.holderOfIdentifier(inner, 0);
      else inner.forEachChild(visit);
    };
    visit(node);
    return found;
  }

  /**
   * The class component a diagnostic at `node` is in, when it is about `this.props`: the
   * compiler follows a function component's props parameter, and not the props React
   * gives a class (`class Row extends Component<{ todo: Todo }>`), also as a parameter of a
   * method it calls (`componentDidUpdate(prev)`).
   */
  protected classComponentReading(node: Ast.Node, depth = 0): KeptHolder | undefined {
    const k = this.kind;
    let owner: Ast.Node | undefined = node;
    while (owner && owner.kind !== k.ClassDeclaration && owner.kind !== k.ClassExpression) owner = owner.parent;
    if (!owner || !this.isClassComponent(owner as Ast.ClassLikeDeclaration)) return undefined;
    // What React or Preact hands the class: its constructor's parameters, and those of the methods they call.
    const given = new Set<Ast.Node>((owner as Ast.ClassLikeDeclaration).members.filter((member) => member.kind === k.Constructor)
      .concat(this.calledByReact(owner as Ast.ClassLikeDeclaration) as Ast.Node[] as Ast.ClassElement[])
      .flatMap((member) => [...(member as Ast.ConstructorDeclaration).parameters]));
    const props = (inner: Ast.Node): boolean => {
      let found = false;
      const visit = (at: Ast.Node): void => {
        if (found) return;
        if (at.kind === k.PropertyAccessExpression && this.skipOuter((at as Ast.PropertyAccessExpression).expression).kind === k.ThisKeyword &&
            (at as Ast.PropertyAccessExpression).name.text === 'props') found = true;
        else at.forEachChild(visit);
      };
      visit(inner);
      return found;
    };
    let reads = props(node) || this.classReads.has(keyOf(node));
    if (!reads) {
      // `const { todo } = this.props`, then `todo.text`.
      let origin: Ast.Node | undefined = this.originNodeOf(node);
      for (let at = origin; at && at !== owner && !reads; at = at.parent) reads = given.has(at);
      // An item of a list of the props: `this.props.rows.map((row) => ...)`, `for (const row of this.props.rows)`.
      const declared = origin?.kind === k.Identifier ? this.declarationOf(origin) ?? origin : origin;
      for (let at = declared?.parent, steps = 0; at && at !== owner && !reads && steps < 4; at = at.parent, steps++) {
        if (at.kind === k.CallExpression) {
          const callee = (at as Ast.CallExpression).expression;
          const member = this.calleeMember(callee);
          reads = props(callee) || (depth < 2 && !!member && this.skipOuter(member.receiver).kind === k.Identifier && !!this.classComponentReading(member.receiver, depth + 1));
        } else if (at.kind === k.ForOfStatement) reads = props((at as Ast.ForOfStatement).expression);
      }
      // A list of the class filled with them: `const list: Todo[] = []; for (const row of this.props.rows) list.push(row)`.
      // (What the read comes from is the list's initializer, `[]`, or the list's name.)
      const variable = origin?.parent?.kind === k.VariableDeclaration && same((origin.parent as Ast.VariableDeclaration).initializer, origin) ? origin.parent
        : this.skipOuter(node).kind === k.Identifier ? this.declarationOf(this.skipOuter(node)) : undefined;
      if (!reads && depth < 2 && variable?.kind === k.VariableDeclaration && (variable as Ast.VariableDeclaration).name.kind === k.Identifier) {
        const declared = variable;
        const name = ((variable as Ast.VariableDeclaration).name as Ast.Identifier).text;
        const visit = (at: Ast.Node): void => {
          if (reads) return;
          const member = at.kind === k.CallExpression ? this.calleeMember((at as Ast.CallExpression).expression) : undefined;
          const receiver = member && this.skipOuter(member.receiver);
          if (receiver?.kind === k.Identifier && (receiver as Ast.Identifier).text === name && same(this.declarationOf(receiver), declared) &&
              ['push', 'unshift', 'add', 'set'].includes(member!.name ?? '')) {
            reads = (at as Ast.CallExpression).arguments.some((argument) => !!this.classComponentReading(argument, depth + 1));
          }
          at.forEachChild(visit);
        };
        visit(owner);
      }
      while (origin && origin.kind !== k.VariableDeclaration && (origin.kind === k.BindingElement || origin.kind === k.ObjectBindingPattern || origin.kind === k.ArrayBindingPattern)) origin = origin.parent;
      const initializer = origin?.kind === k.VariableDeclaration ? (origin as Ast.VariableDeclaration).initializer : undefined;
      reads ||= !!initializer && props(initializer);
    }
    if (!reads) return undefined;
    const name = (owner as Ast.ClassDeclaration).name?.text ?? 'This class';
    return { key: `class:${owner.getStart(this.sourceFile)}`, kind: 'class', name, store: owner };
  }

  /**
   * A function handed to a library whose parameter is schema data the library gives it
   * (`helper.accessor((todo) => todo.author.name)` of TanStack Table): the compiler cannot
   * see which query's data the library calls it with. A diagnostic about a read of that
   * parameter, or about the value the function is kept in (`columns`, handed on to the
   * table), is about it.
   */
  private libraryCallbackReading(node: Ast.Node): KeptHolder | undefined {
    const k = this.kind;
    // The parameter (TACTIQL1018), or a read of it (`todo.author.name`).
    if (node.kind === k.Parameter) return this.libraryCallbackOf(node.parent);
    const root = this.keptRoot(node);
    const parameter = root && this.declarationOf(root);
    if (parameter?.kind === k.Parameter) {
      const holder = this.libraryCallbackOf(parameter.parent);
      if (holder) return holder;
    }
    const plain = this.skipOuter(node);
    const declaration = plain.kind === k.Identifier ? this.declarationOf(plain) : undefined;
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file || !(declaration as Ast.VariableDeclaration).initializer) return undefined;
    let found: KeptHolder | undefined;
    const visit = (inner: Ast.Node): void => {
      if (found) return;
      if (this.isFunctionLiteral(inner)) found = this.libraryCallbackOf(inner);
      if (!found) inner.forEachChild(visit);
    };
    visit((declaration as Ast.VariableDeclaration).initializer!);
    return found;
  }

  private libraryCallbackOf(fn: Ast.Node | undefined): KeptHolder | undefined {
    const k = this.kind;
    if (!fn || !this.isFunctionLiteral(fn)) return undefined;
    // memo's comparator says what to do itself (see `comparatorWhy`).
    if (this.comparatorWhy(fn as FnNode)) return undefined;
    let argument: Ast.Node = fn;
    while (argument.parent && this.isWrapper(argument.parent)) argument = argument.parent;
    const call = argument.parent;
    if (call?.kind !== k.CallExpression || !(call as Ast.CallExpression).arguments.some((each) => same(each, argument))) return undefined;
    const declaration = this.signatureOf(call as Ast.CallExpression).declaration;
    // The language's own (`todos.map(...)`) are followed.
    if (declaration && /[\\/]lib\.[\w.]*\.d\.ts$/.test(declaration.path)) return undefined;
    // A function of the project with code is followed; a declaration without it is out of sight.
    const external = declaration !== undefined && isExternalPath(declaration.path);
    const target = declaration && !external ? declaration.resolve() : undefined;
    if (target && this.isFnNode(target) && target.body) return undefined;
    // One the project declares itself, outside a `declare module '...'`, is not a library's: its
    // TACTIQL1018 says how to let the compiler see it.
    if (declaration && !external && !this.inAmbientModule(target)) return undefined;
    const parameter = fn.parameters[0];
    // (Typed with the data's type or a part of it, `createColumnHelper<Pick<Repository, 'name' | 'owner'>>()`.)
    if (!parameter || parameter.name.kind !== k.Identifier || (!this.carriedAt(parameter.name).length &&
      !this.projectedFrom(this.checker.getPropertiesOfType(this.withoutNullish(this.typeAt(parameter.name)))))) return undefined;
    let kept: Ast.Node | undefined = call;
    while (kept && kept.kind !== k.VariableDeclaration && !this.isFnNode(kept)) kept = kept.parent;
    const at = kept?.kind === k.VariableDeclaration ? kept : call;
    return { key: `callback:${at.getStart(this.sourceFile)}`, kind: 'callback', name: this.text((call as Ast.CallExpression).expression), call: call as Ast.CallExpression, fn };
  }

  /** Whether a declaration is inside a `declare module 'name' { ... }`: a library's types, written in the project. */
  private inAmbientModule(node: Ast.Node | undefined): boolean {
    const k = this.kind;
    for (let at = node; at; at = at.parent) {
      if (at.kind === k.ModuleDeclaration && (at as Ast.ModuleDeclaration).name.kind === k.StringLiteral) return true;
    }
    return false;
  }

  /** A class that extends React's or Preact's `Component` or `PureComponent`. */
  private isClassComponent(owner: Ast.ClassLikeDeclaration): boolean {
    const k = this.kind;
    for (const clause of owner.heritageClauses ?? []) {
      if (clause.token !== k.ExtendsKeyword) continue;
      for (const type of clause.types) {
        const base = this.skipOuter((type as Ast.ExpressionWithTypeArguments).expression);
        const name = base.kind === k.Identifier ? (base as Ast.Identifier).text : base.kind === k.PropertyAccessExpression ? (base as Ast.PropertyAccessExpression).name.text : undefined;
        if (name !== 'Component' && name !== 'PureComponent') continue;
        const declaration = this.declarationOf(base.kind === k.PropertyAccessExpression ? (base as Ast.PropertyAccessExpression).name : base);
        if (!declaration || isExternalPath(declaration.getSourceFile().fileName)) return true;
      }
      // Under another name, or through a class of the project or a library (`class Base<P> extends Component<P> {}`).
      const base = clause.types[0];
      if (base && ['setState', 'forceUpdate', 'props'].every((name) => this.facts.propertySymbol(this.typeAt(base), name))) return true;
    }
    return false;
  }

  /** The reads `checkClassMethods` reported, for the diagnostic of their class. */
  private readonly classReads = new Set<string>();

  /** The methods of a class component that React or Preact calls with its props or its state, where the class writes them. */
  private calledByReact(owner: Ast.ClassLikeDeclaration): FnNode[] {
    const k = this.kind;
    return owner.members.flatMap((member): FnNode[] => {
      const named = (member as Ast.MethodDeclaration | Ast.PropertyDeclaration).name as Ast.PropertyName | undefined;
      const name = named && this.nameOfProperty(named);
      if (!name || !CLASS_METHODS.has(name)) return [];
      if (member.kind === k.MethodDeclaration) return [member as Ast.MethodDeclaration];
      const written = member.kind === k.PropertyDeclaration ? (member as Ast.PropertyDeclaration).initializer : undefined;
      const fn = written && this.skipOuter(written);
      return fn && this.isFunctionLiteral(fn) ? [fn as FnNode] : [];
    });
  }

  /**
   * TACTIQL1001 for a method of a class component that reads schema data React or Preact hands it (the props of
   * `componentDidUpdate(prev)`, of Preact's `render(props)`): no place in the project calls it, so its reads are in no
   * query. Said once for a class, with its reads of `this.props` (`groupKept`).
   */
  protected checkClassMethods(): void {
    const k = this.kind;
    for (const [fragment, fn] of this.fragmentFns) {
      const member = fn.parent?.kind === k.PropertyDeclaration ? fn.parent : fn;
      const owner = member.parent;
      if (owner?.kind !== k.ClassDeclaration && owner?.kind !== k.ClassExpression || (!fragment.set.fields.size && !fragment.set.spreads.size && !fragment.set.inline.size)) continue;
      if (!this.calledByReact(owner as Ast.ClassLikeDeclaration).includes(fn) || !this.isClassComponent(owner as Ast.ClassLikeDeclaration)) continue;
      const slot = this.entryOf(fn)?.slots.find((candidate) => candidate.fragment === fragment.name);
      const read = this.readsOf(fragment).sort((a, b) => a.start - b.start || b.end - a.end)[0];
      const at = (read && this.nodeAt(read.start, read.end)) ?? fn.parameters[slot?.index ?? 0]?.name;
      if (!at) continue;
      this.classReads.add(keyOf(at));
      this.report('error', codes.untraceable, at, `Cannot tell where "${this.text(at)}" comes from: React calls "${this.functionName(fn) ?? 'this method'}".`, { recipe: 'function-component' });
    }
  }

  private holderOfIdentifier(identifier: Ast.Node, depth: number): KeptHolder | undefined {
    if (depth > 8) return undefined;
    const declaration = this.declarationOf(identifier);
    return declaration && this.holderOfDeclaration(declaration, depth);
  }

  private holderOfDeclaration(declaration: Ast.Node, depth: number): KeptHolder | undefined {
    const k = this.kind;
    if (declaration.kind === k.VariableDeclaration) {
      const store = this.storeDeclaration(declaration);
      if (store) return store;
      const variable = declaration as Ast.VariableDeclaration;
      if (!variable.initializer || !this.isConstName(variable.name)) return undefined;
      const initializer = this.skipOuter(variable.initializer);
      if (initializer.kind === k.CallExpression) {
        const holder = this.holderOfHookCall(initializer as Ast.CallExpression);
        if (holder) return holder;
      }
      const root = this.keptRoot(initializer);
      return root && root !== initializer ? this.holderOfIdentifier(root, depth + 1) : undefined;
    }
    if (declaration.kind === k.BindingElement) {
      let pattern: Ast.Node | undefined = declaration.parent;
      while (pattern && pattern.kind !== k.VariableDeclaration && (pattern.kind === k.ArrayBindingPattern || pattern.kind === k.ObjectBindingPattern || pattern.kind === k.BindingElement)) pattern = pattern.parent;
      const initializer = pattern?.kind === k.VariableDeclaration && (pattern as Ast.VariableDeclaration).initializer;
      const call = initializer && this.skipOuter(initializer);
      return call && call.kind === k.CallExpression ? this.holderOfHookCall(call as Ast.CallExpression) : undefined;
    }
    return undefined;
  }

  /**
   * A call of a state hook whose code is out of sight (`useState`, `useReducer`), or of a
   * store (`useStore(selector)`): what it keeps. A hook of the project is followed instead.
   */
  /** The name of a store's hook called (`useStore` of `const useStore = create(...)`), else undefined. */
  protected storeHookName(callee: Ast.Node): string | undefined {
    const k = this.kind;
    const node = this.skipOuter(callee);
    if (node.kind !== k.Identifier || !/^use[A-Z0-9]/.test((node as Ast.Identifier).text)) return undefined;
    const target = this.declarationOf(node);
    return target?.kind === k.VariableDeclaration && this.storeDeclaration(target) ? (node as Ast.Identifier).text : undefined;
  }

  private holderOfHookCall(call: Ast.CallExpression): KeptHolder | undefined {
    const k = this.kind;
    const hook = this.stateHook(call.expression);
    // Context is followed (`useContext(Session)`, `use(Session)`).
    if (!hook || hook === 'useContext' || hook === 'use') return undefined;
    const callee = this.skipOuter(call.expression);
    const target = callee.kind === k.Identifier ? this.declarationOf(callee) : undefined;
    if (target?.kind === k.VariableDeclaration) {
      const store = this.storeDeclaration(target);
      if (store) return store;
    }
    // The hook itself, through aliases and namespaces (`const state = R.useState`): one of the project with code is followed.
    const declared = this.calleeTarget(call.expression)?.symbol?.declarations.find((declaration) => !isExternalPath(declaration.path))?.resolve();
    if (declared && !(this.isFnNode(declared) && !declared.body)) return undefined;
    let declaration: Ast.Node | undefined = call.parent;
    while (declaration && this.isWrapper(declaration)) declaration = declaration.parent;
    if (declaration?.kind !== k.VariableDeclaration) return undefined;
    const name = (declaration as Ast.VariableDeclaration).name;
    const elements = name.kind === k.ArrayBindingPattern ? (name as Ast.ArrayBindingPattern).elements : undefined;
    const first = elements?.[0]?.kind === k.BindingElement ? (elements[0] as Ast.BindingElement).name : name.kind === k.Identifier ? name : undefined;
    const second = elements?.[1]?.kind === k.BindingElement ? (elements[1] as Ast.BindingElement).name : undefined;
    const setter = second?.kind === k.Identifier ? (second as Ast.Identifier).text : undefined;
    if (!first || first.kind !== k.Identifier) return undefined;
    // (What a ref holds: the type of its `current`.)
    const held = hook === 'useRef' ? this.facts.propertyType(this.typeAt(first), 'current') ?? this.typeAt(first) : this.typeAt(first);
    // State of plain values (a count, an id) is not the subject.
    if (!this.carriedAt(first).length && !this.typeHolds(held)) return undefined;
    return {
      key: `state:${declaration.getStart(this.sourceFile)}`, kind: 'state', name: (first as Ast.Identifier).text, hook, setter, call,
      list: this.isListType(held),
      ...(this.accumulates(call) ? { pages: true } : {}),
    };
  }

  /**
   * A store: a module-level `const useTodos = create(...)(...)`, a hook made by a call rather
   * than declared with code of its own.
   */
  private storeDeclaration(declaration: Ast.Node): KeptHolder | undefined {
    const k = this.kind;
    const variable = declaration as Ast.VariableDeclaration;
    if (declaration.kind !== k.VariableDeclaration || variable.name.kind !== k.Identifier || !variable.initializer) return undefined;
    const name = (variable.name as Ast.Identifier).text;
    if (!/^use[A-Z0-9]/.test(name) || this.skipOuter(variable.initializer).kind !== k.CallExpression) return undefined;
    const statement = declaration.parent?.parent;
    if (statement?.kind !== k.VariableStatement || statement.parent?.kind !== k.SourceFile) return undefined;
    return { key: `store:${declaration.getSourceFile().fileName}:${declaration.pos}`, kind: 'store', name, store: declaration };
  }

  /** A module-level function a store of this module is made with (`createTodoSlice(...a)`): that store. */
  private sliceOf(declaration: Ast.Node): KeptHolder | undefined {
    const k = this.kind;
    const statement = declaration.parent?.parent;
    if (statement?.kind !== k.VariableStatement || statement.parent?.kind !== k.SourceFile) return undefined;
    for (const other of (statement.parent as Ast.SourceFile).statements) {
      if (other.kind !== k.VariableStatement) continue;
      for (const variable of (other as Ast.VariableStatement).declarationList.declarations) {
        const store = this.storeDeclaration(variable);
        if (!store) continue;
        let uses = false;
        const visit = (inner: Ast.Node): void => {
          if (uses) return;
          if (inner.kind === k.Identifier && same(this.declarationOf(inner), declaration)) uses = true;
          else inner.forEachChild(visit);
        };
        visit(variable.initializer!);
        if (uses) return store;
      }
    }
    return undefined;
  }

  private reportUntraceable(node: Ast.Node, why: string | undefined, at: Lost | undefined): void {
    why = this.restParameterWhy(node) ?? why ?? this.prototypeMethodWhy(node) ?? this.chosenFunctionWhy(node) ?? this.keptFunctionWhy(node) ?? this.stateFunctionWhy(node) ??
      this.parameterMemberWhy(node) ?? this.unfollowedSourceWhy(node) ?? this.libraryPathWhy(node) ?? this.callbackPlaceWhy(node) ?? this.moduleMemberWhy(node);
    const reason = why ? `: ${why}.` : '.';
    // (memo's comparator is a parameter, and so are the ones `unfollowedSourceWhy` names: their reason says what to do instead.)
    const message = `Cannot tell where "${this.text(node)}" comes from${reason}` + (why && (/is memo's comparator/.test(why) || UNFOLLOWED_SOURCE.test(why)) ? '' : ` Schema data has to be read from ${START_QUERY}() or from a ` +
      'parameter of the function it is used in, so the compiler knows which query to add the fields to.');
    // Lost right in the expression, whose reason is already given: nothing to add.
    const inside = at && at.file === this.file && at.start >= node.getStart(this.sourceFile) && at.end <= node.end;
    // (Object.assign() onto an object made before it: the reason names the call, which is no code out of sight.)
    const copied = why !== undefined && whyRecipe(why) === 'copy-into-new';
    if (!at || copied || (inside && (why || (at.start === node.getStart(this.sourceFile) && at.end === node.end)))) {
      // Read where it is, from what a call returned somewhere else (`const rows = getRows()`): that call is what to change.
      const origin = why ? this.originNodeOf(node) : undefined;
      const call = origin && (origin.kind === this.kind.CallExpression || origin.kind === this.kind.NewExpression) &&
        !(origin.getStart(this.sourceFile) >= node.getStart(this.sourceFile) && origin.end <= node.end) ? origin : undefined;
      const recipe = why ? whyRecipe(why) : at ? LOSS_RECIPE[at.cause] : 'pass-as-parameter';
      this.report('error', codes.untraceable, node, message, call ? {
        related: [this.host.locate(this.file, call.getStart(this.sourceFile), call.end, `the data comes from here: "${this.shortText(call)}"`)],
        recipe,
      } : { recipe });
      return;
    }
    const where = this.host.locate(at.file, at.start, at.end, `the compiler loses the data here: ${LOSS_CAUSES[at.cause](at)}`);
    // (A reason with a recipe of its own, `return { first, box }` returned: what to change is what the reason says, not
    // where the data comes from. Its help is the place's only where the two agree.)
    const own = why !== undefined ? whyRecipe(why) : undefined;
    const recipe = own && own !== 'pass-as-parameter' ? own : LOSS_RECIPE[at.cause];
    this.report('error', codes.untraceable, node,
      `${message} "${at.text}" at ${basename(at.file)}:${where.line} is where the compiler loses it: ${LOSS_CAUSES[at.cause](at)}.`,
      recipe === LOSS_RECIPE[at.cause] ? { related: [where], help: LOSS_HELP[at.cause](at), recipe } : { related: [where], recipe });
  }

  /**
   * Where the data in an untraceable expression was lost: walking in from the
   * expression (through member reads, calls, casts and `const` bindings), the first
   * expression whose inside is traced. Inside an array callback, its return. Undefined
   * when nothing inside is traced either.
   */
  protected lossIn(expression: Ast.Node, depth = 0): Lost | undefined {
    const k = this.kind;
    const traced = (value: Value) =>
      value.targets.length > 0 || !!(value.param || value.members || value.lazy || value.result || value.feed || value.page || value.computed);
    let node = expression;
    for (let steps = 0; steps < 16 && depth < 4; steps++) {
      // Lost inside a function it calls, which says where.
      const own = this.resolve(node).lost;
      if (own) return own;
      const inner = this.lossInner(node);
      if (!inner) return undefined;
      if (node.kind === k.CallExpression) {
        // `feed.pages.flatMap((page) => page.slice(0, 3))`: lost in what the callback returns.
        for (const arg of (node as Ast.CallExpression).arguments) {
          const fn = this.skipOuter(arg);
          if (!this.isFunctionLiteral(fn)) continue;
          for (const returned of this.returnsOf(fn)) {
            if (!this.carriedAt(returned).length || traced(this.resolve(returned))) continue;
            const deeper = this.lossIn(returned, depth + 1);
            if (deeper) return deeper;
          }
        }
      }
      if (traced(this.resolve(inner))) return this.lostAt(node);
      node = inner;
    }
    return undefined;
  }

  /** The expression inside one that `lossIn` walks into: what a read, call or cast is made of. */
  private lossInner(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    switch (node.kind) {
      case k.ParenthesizedExpression:
      case k.NonNullExpression:
      case k.SatisfiesExpression:
      case k.AsExpression:
      case k.TypeAssertionExpression:
      case k.AwaitExpression:
      case k.PropertyAccessExpression:
      case k.ElementAccessExpression:
        return (node as Ast.PropertyAccessExpression).expression;
      case k.CallExpression: {
        const call = node as Ast.CallExpression;
        const callee = this.skipOuter(call.expression);
        const receiver = callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression
          ? (callee as Ast.PropertyAccessExpression).expression
          : undefined;
        // The receiver or argument that carries the data.
        const candidates = [...(receiver ? [receiver] : []), ...call.arguments.filter((arg) => !this.isFunctionLiteral(this.skipOuter(arg)))];
        return candidates.find((candidate) => this.carriedAt(candidate).length > 0 || this.typeHolds(this.typeAt(candidate)));
      }
      case k.Identifier: {
        const declaration = this.declarationOf(node);
        if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return undefined;
        const variable = declaration as Ast.VariableDeclaration;
        return variable.initializer && variable.name.kind === k.Identifier && this.isConstName(variable.name) ? variable.initializer : undefined;
      }
    }
    return undefined;
  }

  /** `node` as the place data is lost, with what kind of expression loses it. */
  protected lostAt(node: Ast.Node): Lost {
    const k = this.kind;
    const base = { file: this.file, start: node.getStart(this.sourceFile), end: node.end, text: this.shortText(node) };
    if (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) return { ...base, cause: 'cast' };
    if (node.kind === k.ElementAccessExpression) return { ...base, cause: 'key' };
    if (node.kind !== k.CallExpression) return { ...base, cause: 'value' };
    const call = node as Ast.CallExpression;
    const callee = this.skipOuter(call.expression);
    const name = this.calleeName(call);
    const label = name ? this.text(name) : this.text(callee);
    if (!this.isExternalCall(call) && this.calleeBodies(call).length) return { ...base, cause: 'function', callee: label };
    const member = this.calleeMember(callee);
    const list = member && this.facts.isList(this.withoutNullish(this.typeAt(member.receiver)));
    return { ...base, cause: list ? 'array' : 'library', callee: label };
  }

  protected lineOf(node: Ast.Node): number {
    return this.sourceFile.getLineAndCharacterOfPosition(node.getStart(this.sourceFile)).line + 1;
  }

  /**
   * Whether a list or object written in the code names a value in a member, at any depth (`[{ label: 'Todos', options:
   * todos }]`), so it may be made around data: told by syntax alone, as column definitions of literals and functions are not.
   */
  protected madeAround(at: Ast.Node, depth: number): boolean {
    const k = this.kind;
    const value = this.skipOuter(at);
    if (depth > 3 || this.isFunctionLiteral(value) || [k.StringLiteral, k.NumericLiteral, k.NoSubstitutionTemplateLiteral, k.TemplateExpression,
      k.TrueKeyword, k.FalseKeyword, k.NullKeyword].includes(value.kind)) return false;
    if (value.kind === k.ObjectLiteralExpression) {
      return (value as Ast.ObjectLiteralExpression).properties.some((property) => property.kind === k.PropertyAssignment
        ? this.madeAround((property as Ast.PropertyAssignment).initializer, depth + 1)
        : property.kind === k.ShorthandPropertyAssignment || property.kind === k.SpreadAssignment);
    }
    if (value.kind === k.ArrayLiteralExpression) return (value as Ast.ArrayLiteralExpression).elements.some((element) => this.madeAround(element, depth + 1));
    // A name or a call at the top is not an object written here (see `writtenValue`); below one, any value it holds.
    return depth > 0 && !(value.kind === k.Identifier && (value as Ast.Identifier).text === 'undefined');
  }

  /**
   * Whether a name is a `const` of this module holding an object literal that is only placed: each use of it besides its
   * declaration is an element of a list written there (`[open, closed]`) or a prop's value (`rowProps={rowProps}`). Then
   * what is written in the literal is what it holds wherever it is read. Not where anything may write it or what it holds:
   * a member assigned (`own.items = closed`, also through an alias, `const alias = own`), `Object.assign(own, ...)`, handed
   * to a function or to code out of sight (`keep(own)`), a member read, a spread: each of those is a use that is not a
   * placement, so the object counts as one from elsewhere and its members' reads are said (TACTIQL1001).
   */
  protected placedObject(expression: Ast.Node): boolean {
    const k = this.kind;
    const name = this.skipOuter(expression);
    if (name.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(name);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return false;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || !variable.initializer ||
      this.skipOuter(variable.initializer).kind !== k.ObjectLiteralExpression) return false;
    const symbol = this.symbolAt(variable.name);
    if (!symbol) return false;
    const uses = this.referencesTo(symbol)
      .map((handle) => handle.resolve())
      .filter((reference) => !reference || !same(reference, variable.name));
    return uses.every((reference) => {
      if (!reference) return false;
      let use: Ast.Node = reference;
      while (use.parent && (use.parent.kind === k.ParenthesizedExpression || use.parent.kind === k.AsExpression || use.parent.kind === k.SatisfiesExpression)) use = use.parent;
      const parent = use.parent;
      return parent?.kind === k.ArrayLiteralExpression || (parent?.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute);
    });
  }

  /** What an expression is written as: itself, or the value a `const` of this module is declared with. */
  protected writtenValue(expression: Ast.Node): Ast.Node {
    const value = this.skipOuter(expression);
    if (value.kind !== this.kind.Identifier) return value;
    const declaration = this.declarationOf(value);
    return declaration?.kind === this.kind.VariableDeclaration && declaration.getSourceFile().fileName === this.file &&
      this.isConstName((declaration as Ast.VariableDeclaration).name) && (declaration as Ast.VariableDeclaration).initializer
      ? (declaration as Ast.VariableDeclaration).initializer! : value;
  }

  /** Data of `typenames` in the members of objects the code made (see `resolveParameter`'s callbacks), a few levels down. */
  protected heldWithin(value: Value, typenames: readonly string[], at: Ast.Node, depth: number): readonly Target[] {
    const found = [...this.compatible(value.targets, typenames)];
    if (depth > 3) return found;
    for (const name of new Set([...(value.members?.keys() ?? []), ...(value.lazy?.keys() ?? [])])) {
      for (const target of this.heldWithin(this.memberOf(value, name, at, undefined), typenames, at, depth + 1)) {
        if (!found.includes(target)) found.push(target);
      }
    }
    return found;
  }

  protected compatible(targets: readonly Target[], typenames: readonly string[]): readonly Target[] {
    return targets.filter((target) =>
      this.schema.possibleTypes(target.set.type).some((name) => typenames.includes(name)),
    );
  }

  /** Expressions a function can return. */
  protected returnsOf(fn: FnNode): Ast.Node[] {
    const k = this.kind;
    if (!fn.body) return [];
    if (fn.body.kind !== k.Block) return [fn.body];
    const out: Ast.Node[] = [];
    const visit = (node: Ast.Node) => {
      if (this.isFunctionBoundary(node)) return;
      if (node.kind === k.ReturnStatement) {
        const expression = (node as Ast.ReturnStatement).expression;
        if (expression) out.push(expression);
        return;
      }
      node.forEachChild(visit);
    };
    fn.body.forEachChild(visit);
    return out;
  }

  /** Whether a TACTIQL1092 already covers `node` (an argument it is part of). */
  private definitionReadReported(node: Ast.Node): boolean {
    const start = node.getStart(this.sourceFile);
    return this.diagnostics.some((diagnostic) => diagnostic.code === codes.definitionReads && diagnostic.start <= start && diagnostic.end >= node.end);
  }

  /**
   * What the functions of a `startPages()` call may not do: start other operations
   * (they run once per page, while rendering), let the query root out of the page
   * function (it is the data of one page), take schema data as the page parameter (it
   * becomes variables), or read nothing from the query.
   */
  protected checkPages(operation: OperationIR): void {
    const meta = this.operationMeta.get(operation)?.pages;
    if (!meta) return;
    const k = this.kind;
    const starts = new Set([START_QUERY, START_PAGES, START_MUTATION, START_SUBSCRIPTION, DEFINE_QUERY]);
    const query = meta.page.parameters[0];
    const root = query?.name.kind === k.Identifier ? query : undefined;
    const owner = meta.kind === 'pages' ? `a function of ${START_PAGES}()` : meta.kind === 'definition' ? `the definition "${meta.name ?? DEFINE_QUERY}"` : 'the function of api.query()';
    // The query root handed on (TACTIQL1062) is why the page reads nothing: one error, not two.
    let escaped = false;
    const visit = (node: Ast.Node) => {
      // Signals are state, known in a component when its query starts; a definition runs
      // outside components (TACTIQL1092), also where the signal decides what is read.
      const signal = meta.kind === 'definition' && this.signalRead(node);
      if (signal && !this.readsArgument(signal, meta) && !this.definitionReadReported(node)) {
        this.definitionReads(node, meta);
        return;
      }
      if (node.kind === k.CallExpression) {
        const entry = this.generatedEntry(node as Ast.CallExpression);
        if (entry && starts.has(entry) && meta.kind === 'pages') {
          this.report('error', codes.startInPages, node,
            `${entry}() cannot run inside a function of ${START_PAGES}(): those run once per page, and every page is read from ` +
            'the one query the page function is given. Read what the page needs from that query, or start the other operation ' +
            'in the component (or in a child component that renders a page).');
        } else if (entry && starts.has(entry)) {
          this.report('error', codes.startInDefinition, node,
            `${entry}() cannot run inside ${owner}: its body is the body of one operation, read from the query it is given. ` +
            'Read what it needs from that query, or define the other query on its own and run both.');
        } else if (meta.kind !== 'pages' && this.startsOperation(node as Ast.CallExpression)) {
          // connect(client)'s ways of running an operation, the same as startQuery().
          const name = this.text((node as Ast.CallExpression).expression).replace(/\s+/g, '');
          this.report('error', codes.startInDefinition, node,
            `${name}() cannot run inside ${owner}: its body is the body of one operation, read from the query it is given, and ` +
            `runs again for every response. Read what it needs from that query, or run ${name}() on its own, before or after.`);
        } else {
          // A function of this module called here that starts one: `const load = () => api.fetch(def)`.
          const started = this.startedThrough(node as Ast.CallExpression, starts, meta.kind !== 'pages');
          if (started) {
            const name = this.text((node as Ast.CallExpression).expression).replace(/\s+/g, '');
            const inner = started.entry ?? this.text(started.call.expression).replace(/\s+/g, '');
            this.report('error', meta.kind === 'pages' ? codes.startInPages : codes.startInDefinition, node,
              `${name}() cannot run inside ${owner}: it runs ${inner}(), which starts another operation, every time this runs. ` +
              `Read what it needs from the query it is given, or call ${name}() on its own, before or after.`);
          }
        }
      }
      if (root && node.kind === k.Identifier && (node as Ast.Identifier).text === (root.name as Ast.Identifier).text &&
          !same(node, root.name) && same(this.declarationOf(node), root)) {
        const parent = node.parent;
        const read = parent && (parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) &&
          same((parent as Ast.PropertyAccessExpression).expression, node);
        if (!read) {
          escaped = true;
          this.report('error', codes.queryRootEscapes, node,
            meta.kind === 'pages'
              ? `"${this.text(node)}" is the query root of one page; read fields from it here (${this.text(node)}.field(...)) rather than ` +
                'handing it on or keeping it: what the page function returns is the page, and its fields are what gets fetched.'
              : `"${this.text(node)}" is the query root of ${owner}; read fields from it here (${this.text(node)}.field(...)) rather than ` +
                'handing it on or returning it whole: what the function returns is read from it, and its fields are what gets fetched.');
        }
      }
      node.forEachChild(visit);
    };
    visit(meta.page);
    if (meta.next) visit(meta.next);
    if (meta.nested) this.checkNested(operation, meta, meta.nested);
    const param = meta.param;
    if (param && (this.carriedAt(param).length || this.typeHolds(this.typeAt(param)))) {
      this.report('error', codes.pageParameterData, param,
        meta.kind === 'pages'
          ? `The page parameter "${this.text(param.name)}" holds schema data, but it becomes variables of the query that ` +
            'fetches the page. Make it what the server takes to find the page, such as a cursor, an offset or an id.'
          : `The argument "${this.text(param.name)}" of ${owner} holds schema data, but it becomes variables of its query. ` +
            'Pass what the server takes to find the data, such as an id.');
    }
    const returns = this.returnsOf(meta.page);
    if (!escaped && !returns.some((node) => this.carriedAt(node).length || this.typeHolds(this.typeAt(node)) || this.readsFromRoot(node, meta))) {
      this.report('error', codes.pageReadsNothing, meta.page,
        meta.kind === 'pages'
          ? `The page function of ${START_PAGES}() returns nothing read from its query, so there is nothing to fetch per page. ` +
            'Return what the page reads: (query, after = null) => query.todoPages({ first: 10, after }).'
          : `${owner[0]!.toUpperCase()}${owner.slice(1)} returns nothing read from its query, so there is nothing to fetch. ` +
            'Return what it reads: (query, id: string) => query.todo({ id }).');
    }
  }

  /**
   * What a nested feed's page function may not do: read data other than its first
   * parameter (it is in neither of the places page one and later pages are read from),
   * and have a page parameter without a literal default (page one is written into the
   * parent's document with it). Builds the refetch path, which reports its own errors.
   */
  private checkNested(operation: OperationIR, meta: PagesMeta, nested: NestedMeta): void {
    this.nestedPath(operation, meta);
    const param = meta.param;
    if (param && !this.constantDefault(param)) {
      this.report('error', codes.pageDefault, param.initializer ?? param,
        `The page parameter "${this.text(param.name)}" needs a literal default: the first page is part of the parent's query with ` +
        `the page parameter at its default, which is written into that document${param.initializer ? `, and "${this.text(param.initializer)}" is not a literal` : ''}. ` +
        `Write (${this.text(meta.page.parameters[0]!.name)}, ${this.text(param.name)}${param.type ? `: ${this.text(param.type)}` : ''} = null) => ... for a cursor, = 0 for an offset.`);
    }
    const first = meta.page.parameters[0];
    const reported = new Set<string>();
    for (const node of meta.page.body ? this.foreignDataIn(meta.page.body, meta) : []) {
      const name = node.text;
      if (reported.has(name)) continue;
      reported.add(name);
      const combined = this.withPageParameter(node, meta);
      this.report('error', codes.pagesForeignData, node,
        `The page function reads "${name}", data from outside its first parameter${first ? ` ("${this.text(first.name)}")` : ''}: page one is ` +
        `read where the function reads ${this.text(nested.source)}, and later pages from ${this.text(nested.source)} read again, so "${name}" is in ` +
        (combined
          ? `neither. Here it is where the list starts (${this.text(combined)}), and page one is part of the parent's query, which cannot start ` +
            'at a value of its own response: start the list as a query of its own, startPages((query, after = null) => ...), with the value as a prop.'
          : 'neither. Read what you need of it outside the page function and pass the value in as a prop.'),
        { recipe: combined ? 'own-query' : 'pass-as-prop' });
    }
  }

  /**
   * The argument value of the page function that reads `node` together with the page
   * parameter (`after ?? viewer.name`): where page one starts is the outside value.
   */
  private withPageParameter(node: Ast.Node, meta: PagesMeta): Ast.Node | undefined {
    const k = this.kind;
    const param = meta.param;
    if (!param || param.name.kind !== k.Identifier) return undefined;
    const target = this.symbolAt(param.name);
    // The value of the argument the read is in: a property of the arguments object, or an argument.
    let value: Ast.Node = node;
    while (value.parent && !same(value.parent, meta.page) && value.parent.kind !== k.PropertyAssignment && value.parent.kind !== k.CallExpression) value = value.parent;
    if (!value.parent || same(value.parent, meta.page)) return undefined;
    let reads = false;
    const visit = (child: Ast.Node) => {
      if (reads) return;
      if (child.kind === k.Identifier && target && this.symbolAt(child)?.id === target.id) reads = true;
      child.forEachChild(visit);
    };
    visit(value);
    return reads ? value : undefined;
  }

  /** References under `node` to schema data declared outside a nested feed's page function. */
  protected foreignDataIn(node: Ast.Node, meta: PagesMeta): Ast.Identifier[] {
    const k = this.kind;
    const out: Ast.Identifier[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.Identifier && this.isValueReference(node)) {
        const declaration = this.declarationOf(node);
        if (declaration && !within(declaration, meta.page) && this.carriedAt(node).length) out.push(node as Ast.Identifier);
      }
      node.forEachChild(visit);
    };
    visit(node);
    return out;
  }

  /** Whether a page parameter's default is a literal, its own or its destructuring's. */
  private constantDefault(param: Ast.ParameterDeclaration): boolean {
    const k = this.kind;
    if (!param.initializer || !this.literalOf(param.initializer) || this.literalOf(param.initializer)!.value === undefined) return false;
    const visit = (node: Ast.Node): boolean =>
      (node.kind !== k.ObjectBindingPattern && node.kind !== k.ArrayBindingPattern) ||
      (node as Ast.ObjectBindingPattern).elements.every((element) =>
        element.kind !== k.BindingElement || (!(element as Ast.BindingElement).initializer && visit((element as Ast.BindingElement).name!)));
    return visit(param.name);
  }

  /**
   * Whether an expression a definition returns reads a field of its query (a scalar:
   * `query.viewer.name`), directly, through locals of the callback computed from it
   * (`const name = query.viewer?.name; return name`), or from a destructured root.
   */
  private readsFromRoot(node: Ast.Node, meta: PagesMeta): boolean {
    if (meta.kind === 'pages') return false;
    const k = this.kind;
    const root = meta.page.parameters[0];
    if (!root) return false;
    const seen = new Set<string>();
    let found = false;
    const visit = (child: Ast.Node) => {
      if (found) return;
      if (child.kind === k.Identifier && this.isValueReference(child)) {
        const declaration = this.declarationOf(child);
        if (declaration && within(declaration, root)) found = true;
        else if (declaration && within(declaration, meta.page) && !seen.has(keyOf(declaration))) {
          seen.add(keyOf(declaration));
          // A local of the callback: what it was computed from.
          let holder: Ast.Node | undefined = declaration;
          while (holder && holder.kind !== k.VariableDeclaration && holder.kind !== k.Parameter && within(holder, meta.page)) holder = holder.parent;
          const initializer = holder?.kind === k.VariableDeclaration ? (holder as Ast.VariableDeclaration).initializer : undefined;
          if (initializer) visit(initializer);
        }
      } else child.forEachChild(visit);
    };
    visit(node);
    return found;
  }

  /**
   * A call that starts an operation other than through the generated entries: `api.fetch`,
   * `api.preload`, `api.watch`, `api.query` and the executors of `connect(client)`.
   */
  /**
   * The call that starts an operation in the body of a function of this module that
   * `call` calls, or in one that function calls in turn (a few hops): the entries in
   * `starts`, and with `connected`, connect(client)'s ways of running one. Functions
   * defined in those bodies (run later, or never) are not followed.
   */
  private startedThrough(
    call: Ast.CallExpression,
    starts: ReadonlySet<string>,
    connected: boolean,
    depth = 0,
    seen = new Set<string>(),
  ): { call: Ast.CallExpression; entry?: string } | undefined {
    if (depth >= 4) return undefined;
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.Identifier && callee.kind !== k.PropertyAccessExpression) return undefined;
    const fn = this.functionFromExpression(callee);
    if (!fn?.body || seen.has(keyOf(fn))) return undefined;
    let file: Ast.Node | undefined = fn;
    while (file && file.kind !== k.SourceFile) file = file.parent;
    if (!same(file, this.sourceFile)) return undefined;
    seen.add(keyOf(fn));
    let found: { call: Ast.CallExpression; entry?: string } | undefined;
    const visit = (node: Ast.Node) => {
      if (found || this.isFnNode(node)) return;
      if (node.kind === k.CallExpression) {
        const inner = node as Ast.CallExpression;
        const entry = this.generatedEntry(inner);
        if (entry && starts.has(entry)) found = { call: inner, entry };
        else if (connected && this.startsOperation(inner)) found = { call: inner };
        else found = this.startedThrough(inner, starts, connected, depth + 1, seen);
        if (found) return;
      }
      node.forEachChild(visit);
    };
    visit(fn.body);
    return found;
  }

  private startsOperation(call: Ast.CallExpression): boolean {
    if (this.definitionUse(call)) return true;
    const operation = this.operationFor(call);
    const meta = operation && this.operationMeta.get(operation);
    return !!meta && same(meta.call, call);
  }


  /** One page of a `startPages()` call: what its page function returns. */
  protected pageValue(meta: PagesMeta): Value {
    return this.pagesOfResult(this.union(this.returnsOf(meta.page)));
  }

  /** The pages of a feed, from what its page function returns: indexing and array callbacks keep its members. */
  protected pagesOfResult(value: Value): Value {
    return value.members || value.lazy ? { ...value, page: true } : value;
  }

  private resolveCall(call: Ast.CallExpression): Value {
    const k = this.kind;
    // What a form gives back (`getValues()`, `useWatch({ control, name })`), and the form itself: see `formValue`.
    const form = this.formSite(call);
    if (form) return this.formValue(this.typeAt(call), form.made, form.keys, call, 0);
    // React's `use(promise)` waits for the promise as `await` does: its value is the promise's.
    const waited = this.promiseUse(call);
    if (waited) {
      const value = this.resolve(waited);
      if (!value.why || value.targets.length || value.param) return value;
      return {
        ...value,
        why: `use() waits for the promise "${this.text(waited)}", and the compiler cannot follow where it is made: ${value.why}. ` +
          'A promise is followed from api.fetch(definition, arg) (awaited or not, .then() with a callback written there) through ' +
          'props and the variables it is kept in: start it in a server component and pass it as a prop',
      };
    }
    // `signal.peek()`: what `.value` reads.
    const peeked = this.signalRead(call);
    if (peeked) return this.resolveMember(call, peeked, 'value');
    // `computed(() => ...)`: a signal of what the function returns.
    const computed = this.computedCallback(call);
    if (computed) return this.computedValue(computed);
    const operation = this.operationFor(call);
    const pages = operation && this.operationMeta.get(operation)?.pages;
    // A definition is not data: what runs it is (see `definitionUse`).
    if (pages?.kind === 'definition') return EMPTY;
    // `await api.query((query) => ...)`: what the function returns.
    if (pages?.kind === 'adhoc') return this.union(this.returnsOf(pages.page));
    if (pages) {
      return {
        targets: EMPTY.targets,
        feed: operation,
        lazy: new Map([['pages', lazyValue(() => this.pageValue(pages))]]),
        // Only its pages are data: passed whole, nothing says what is read from them.
        why: `it is what ${START_PAGES}() returned, not data. Pass the component feed.pages, or the items it renders, and ` +
          'functions for what it does with the feed: onMore={() => feed.loadMore()}',
      };
    }
    if (operation && this.operationMeta.get(operation)?.keyed) {
      const path = this.keyedPath(operation);
      return path ? { targets: [{ set: path.entity, root: operation }] } : { targets: EMPTY.targets, why: REPORTED };
    }
    if (operation?.operation === 'query') return { targets: [{ set: operation.set, root: operation }] };
    if (operation) return this.executorResult(call, operation);

    // `startQuery(issue, n)`, `await api.fetch(issue, n)`: what the definition's callback
    // returns, read through consumer fragments its operation spreads.
    const use = this.definitionUse(call);
    // `fetch(def)` after `const { fetch } = api`: reported where the method was taken (TACTIQL1120).
    if (!use && this.takenMethods.size && this.isTakenMethod(call.expression)) return { targets: EMPTY.targets, why: REPORTED };
    if (use) {
      if (use.kind === 'preload' || use.kind === 'watch') return EMPTY;
      // A feed definition read by a kind that does not read its pages is reported (see `checkDefinitionUses`).
      if (this.mismatchedUse(use)) return { targets: EMPTY.targets, why: REPORTED };
      // Not bound where its readers find it, which is reported (see `checkLive`).
      if (use.kind === 'live') return { targets: EMPTY.targets, why: REPORTED };
      if (!use.fn) return { targets: EMPTY.targets, why: REPORTED };
      if (use.kind === 'pages') {
        // `startPages(feedDefinition, arg)`: its pages are what the page function returns, read through consumer fragments.
        const fn = use.fn;
        return {
          targets: EMPTY.targets,
          definition: true,
          lazy: new Map([['pages', lazyValue(() => this.pagesOfResult(this.callResult(call, fn) ?? EMPTY))]]),
          why: `it is what ${START_PAGES}() returned, not data. Pass the component feed.pages, or the items it renders, and ` +
            'functions for what it does with the feed: onMore={() => feed.loadMore()}',
        };
      }
      // `api.pages(feedDefinition, arg)`: an async iterable of pages, read with `for await`.
      if (use.kind === 'iterate') return this.pagesOfResult(this.callResult(call, use.fn) ?? EMPTY);
      const result = this.callResult(call, use.fn) ?? EMPTY;
      if (use.kind !== 'start') return result;
      for (const target of result.targets) if (this.consumers.has(target.root as FragmentIR) && target.set === target.root.set) this.wholeResults.add(target.root as FragmentIR);
      return { ...result, definition: true };
    }

    const callee = this.skipOuter(call.expression);
    let receiver: Ast.Node | undefined;
    if (callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression) {
      receiver = (callee as Ast.PropertyAccessExpression).expression;
      const typenames = this.facts.direct(this.typeAt(receiver));
      const names =
        callee.kind === k.PropertyAccessExpression
          ? [(callee as Ast.PropertyAccessExpression).name.text]
          : typenames.length
            ? this.keysOf((callee as Ast.ElementAccessExpression).argumentExpression, callee, false)
            : undefined;
      // A field with arguments: `x.todos({ limit: 10 })`.
      if (names?.some((name) => typenames.some((typename) => this.schema.field(typename, name)))) {
        return this.resolve(callee);
      }
    }

    // `run(...)` of `const [run] = useAction(fn)`, kept or handed back by a hook: what `fn` returns (or `undefined`, when it fails).
    {
      const actions = this.actionsOf(callee);
      const results = actions?.map((action) => this.callResult(call, action));
      if (results?.length && results.every((result) => !!result)) return this.mergeLost(results as Value[]);
    }

    // A function a call returned (`const add = useAddTodo(); add('x')`): what calling it returns.
    if (this.isCallResult(callee)) {
      const made = this.resolve(callee);
      if (made.result) return made.result();
    }

    // Either of two functions (`(mine ? useViewer : useOther)()`): what either returns.
    if (callee.kind === k.ConditionalExpression) {
      const results = this.calledFunctions(callee)?.map((fn) => this.callResult(call, fn));
      if (results?.length && results.every((result) => !!result)) return this.mergeLost(results as Value[]);
    }
    // A callback parameter: what the functions bound to it return.
    const slot = this.callbackSlot(call);
    if (slot) return this.callbackResult(call, slot.param);
    // A method whose receiver may be of several classes or objects of the project (an override, an
    // implementation of an interface): what each one that may run returns.
    {
      const dispatched = this.dispatchedMethods(call);
      if (dispatched) return dispatched;
    }


    // A function written where it is called (`(() => { switch (x) { ... } })()`): what it returns, read where it is.
    // (Given no schema data: what its parameters get, the call passes; nothing of it is read there.)
    if (this.isFunctionLiteral(callee) && !(callee as Ast.FunctionExpression).asteriskToken && (callee as FnNode).parameters.every((parameter) =>
      !this.carriedAt(parameter).length && !this.typeHolds(this.typeAt(parameter)) && !this.heldTypenames(this.typeAt(parameter)).length)) {
      return this.union(this.returnsOf(callee as FnNode));
    }

    // What `.bind()` made (`f.bind(self, a)(b)`, `const g = f.bind(self); g(todo)`): what each function `f` may be returns,
    // given the arguments bound and then the call's. A function with its own `this` parameter is not followed here.
    {
      const bound = this.boundOf(call.expression);
      if (bound) {
        const fns = this.followedFunctions(bound.fn);
        const args = [...bound.args, ...call.arguments];
        const results = fns && !fns.some((fn) => this.hasOwnThis(fn)) ? fns.map((fn) => this.callResult(call, fn, args)) : [];
        if (results.length && results.every((result) => !!result)) return this.mergeLost(results as Value[]);
        if (!this.carriedAt(call).length && !this.typeHolds(this.typeAt(call))) return EMPTY;
        return {
          targets: EMPTY.targets,
          why: `"${this.text(call.expression)}" runs what .bind() made of "${this.text(bound.fn)}", and the compiler follows what it returns only ` +
            `where it sees every function it may be, none with a \`this\` parameter. Call "${this.text(bound.fn)}" by its name where its result is read`,
        };
      }
    }

    // A callee that does not name the function the checker resolves it to, a value (`read` of `const read = flag ? fa : fb`,
    // `fns.get(key)!`, `pick(flag)`): what each function it may be returns, not what the first of them does.
    {
      const values = this.valueCallees(call);
      if (values) {
        const results = values.unknown ? [] : values.fns.map((fn) => this.callResult(call, this.implementationOf(fn) ?? fn));
        if (results.length && results.every((result) => !!result)) return this.mergeLost(results as Value[]);
        if (!this.carriedAt(call).length && !this.typeHolds(this.typeAt(call))) return EMPTY;
        const text = this.text(call.expression);
        const factory = values.unknown ? this.contextFactoryWhy(call.expression) : undefined;
        if (factory) return { targets: EMPTY.targets, why: factory };
        const one = !values.unknown && values.fns.length === 1 ? values.fns[0]! : undefined;
        const named = one && this.functionName(one);
        if (one && named) {
          // One function it may be (`const handleSubmit = useHandleSubmit(...)`): say which, and what to write instead.
          let around: Ast.Node | undefined = one.parent;
          while (around && !this.isFnNode(around)) around = around.parent;
          const writer = around && this.functionName(around);
          return {
            targets: EMPTY.targets,
            why: writer
              ? `"${text}" is ${text === named ? 'the function of that name' : `"${named}"`}, a function written in "${writer}" (${this.host.position(one)}), and the compiler follows what such a ` +
                `function returns of the data it is given only where it is called by name in the function that writes it. Write "${named}" ` +
                `at module level, with what it uses of "${writer}" as parameters, and call it by name: ${named}(data, ...)`
              : `"${text}" is "${named}" (${this.host.position(one)}), and the compiler follows what a call returns only where the function is ` +
                `called by name. Call "${named}" by its name where its result is read`,
          };
        }
        return {
          targets: EMPTY.targets,
          why: `"${text}" may be ${values.unknown ? 'any function of its type' : `any of ${values.fns.map((fn) => `"${this.functionName(fn) ?? this.foreignText(fn)}"`).join(', ')}`}, ` +
            'and the compiler follows what a call returns only where it is called by name, through a const, a property of a const object, or a conditional. ' +
            `Call each function by its name where its result is read`,
        };
      }
    }

    // A project function: what it returns says where the data comes from.
    const signature = this.signatureOf(call);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    if (declaration && !isExternalPath(declaration.path)) {
      const fn = declaration.resolve();
      // An overload signature runs its implementation.
      const body = fn && this.isFnNode(fn) ? this.implementationOf(fn) : undefined;
      const result = body ? this.callResult(call, body) : undefined;
      if (result) return result;
      // A function whose code is out of sight (a function-typed value, a declaration), or
      // that sees no schema data in what it returns, can return data from anywhere,
      // unless it is declared to return what it is given (`<T>(items: T[]) => T`), or
      // a promise of it (`async <T>(make: () => Promise<T>) => await make()`).
      const typenames = this.carriedAt(call);
      if (!typenames.length && !this.typeHolds(this.typeAt(call))) return EMPTY;
      // A test's helper that makes a fixture of `mock()` (`makeTodo('x')`): data of no query.
      if (body && this.isMockValue(call)) return EMPTY;
      const declared = fn ? this.facts.declaredSignature(fn) : undefined;
      const returned = declared ? this.checker.getReturnTypeOfSignature(declared) : undefined;
      // The ids of its own type parameters.
      const own = new Set<number>(declared?.typeParameters ?? []);
      const awaited = returned && !this.isGenericData(returned, own) ? this.checker.getAwaitedType(returned) : undefined;
      if (!returned || !(this.isGenericData(returned, own) || (awaited && awaited.id !== returned.id && this.isGenericData(awaited, own)))) {
        const callee = this.text(call.expression);
        const name = this.calleeName(call);
        const declared = name && this.declarationOf(name);
        // A function passed in (a prop, a parameter): any caller may pass any function.
        const passed = declared && (declared.kind === k.Parameter || declared.kind === k.BindingElement || declared.kind === k.PropertySignature);
        // A method an interface or type declares (`getter.get()` of `Getter<Todo>`): which object's runs is not followed to what it returns.
        const member = !body && !passed && (fn?.kind === k.MethodSignature || fn?.kind === k.PropertySignature) ? fn : undefined;
        const calleeNode = this.skipOuter(call.expression);
        if (member && calleeNode.kind === k.PropertyAccessExpression && this.reportAddedMember(calleeNode as Ast.PropertyAccessExpression)) {
          return { targets: EMPTY.targets, why: REPORTED };
        }
        return {
          targets: EMPTY.targets,
          why: body && (body as Ast.FunctionDeclaration).asteriskToken
            ? `"${callee}" is a generator, and the compiler does not follow what it yields to where it is read. Have it return a ` +
              'list made with array methods instead (`return rows.map((row) => ...)`), or read the fields where the data is'
            : body
            ? this.contextFactoryWhy(call.expression) ?? `"${callee}" returns schema data from somewhere the compiler cannot follow`
            : member
              ? `"${callee}" is a method of a type of the project (${this.foreignText(member)}), and the compiler does not follow which object's ` +
                'method runs to what it returns. Pass the data itself (a parameter typed with it) instead of an object whose method returns it, ' +
                'or call a function of the project by its name'
            : passed
              ? `"${callee}" is a function passed in, so the compiler cannot tell which function runs or where its data comes from. ` +
                'Call it where the function is named (for a hook, in the component that passes it) and pass what it returns instead'
              : call.arguments.some((arg) => this.carriedAt(arg).length > 0)
                ? `the code of "${callee}" is out of sight, so the compiler cannot tell what it returns of what it is given. Transform the data ` +
                  'with code the compiler follows instead (array methods such as toSorted, filter and map; a loop; Map.groupBy), or hand ' +
                  `"${callee}" plain values read from it (${this.plainValuesExample(call)}, with each field "${callee}" reads in place of <field>)`
                : `the code of "${callee}" is out of sight (a function-typed value, say), so it may return data from anywhere. ` +
                  // (What to do first by what it returns: schema data, `loadTodo()`, is to come from a query or a parameter;
                  // anything else, `columns={makeColumns()}`, from a function whose code is in sight.)
                  (this.returnsSchemaData(call)
                    ? `Read the data from startQuery() where it is used or receive it as a parameter, or ${WRITE_IN_SIGHT}`
                    : `${WRITE_IN_SIGHT[0]!.toUpperCase()}${WRITE_IN_SIGHT.slice(1)}, or read the data from startQuery() where it is used or receive it as a parameter`),
        };
      }
    }

    // A context that carries schema data: what is read from it is added to its providers' queries.
    const read = this.contextRead(call);
    if (read) return read;

    // Hooks keep values across renders (state, refs, stores): what they return may come
    // from an earlier render's query, so it is not traced at all. Context is followed.
    const hook = this.stateHook(callee);
    if (hook && (this.carriedAt(call).length || this.typeHolds(this.typeAt(call)))) {
      const pages = this.accumulates(call)
        ? `. Pages appended to state one after another are what ${START_PAGES}() is for: it reads each page from its query and ` +
          'keeps them all current'
        : '';
      return { targets: EMPTY.targets, why: this.acrossRenders(`"${hook}"`) + pages };
    }

    // `todos.map((todo) => ({ todo, label: todo.text }))`: a list of the objects the callback
    // makes, read like the pages of a feed (indexing and array callbacks keep their members).
    const objects = receiver && this.listOfObjects(call, receiver);
    if (objects) return objects;

    // A library function cannot make up schema data: what it returns can only be data
    // it was given, so the result reads from the same selections as its receiver and
    // arguments.
    const library = this.libraryResult(call, receiver);
    // `useMemo(() => todo, [])`: the value may be the one an earlier render computed.
    return library.targets.length && RENDER_HOOKS.has(this.hookName(callee) ?? '') ? { targets: lateTargets(library.targets) } : library;
  }

  /**
   * A `const` of this module made by a library call that no code hands data to (`const column =
   * createColumnHelper<Todo>()`): every use of it is a call of one of its methods given no schema data, and what each
   * returns goes only where nothing puts data in it either (`quietPlace`: `column.accessor('text', { cell })` in a list of
   * columns handed to the table). Whatever its type arguments name, it holds no data of a query: the functions it is
   * given are called with the data where what it makes meets it. Not exported, not a `let`, not handed to project code.
   */
  protected sealedHelper(node: Ast.Node): boolean {
    const k = this.kind;
    const inner = this.skipOuter(node);
    if (inner.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(inner);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return false;
    const key = keyOf(declaration);
    const known = this.sealed.get(key);
    if (known !== undefined) return known;
    this.sealed.set(key, false);
    const variable = declaration as Ast.VariableDeclaration;
    const statement = variable.parent?.parent;
    const exported = statement?.kind === k.VariableStatement &&
      ((statement as Ast.VariableStatement).modifiers ?? []).some((modifier) => modifier.kind === k.ExportKeyword);
    const own = (each: Ast.Node) => this.skipOuter(each).kind === k.Identifier && same(this.declarationOf(this.skipOuter(each)), variable);
    if (exported || variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || !variable.initializer) return false;
    // Made by calls of a package, given no data (`createColumnHelper<Todo>()`, `columnsOf<Todo>().group('a')`): not by the
    // schema module (`startQuery().todos()`), and not a library handed rows (`useTable({ data: todos })`).
    let made: Ast.Node | undefined = this.skipOuter(variable.initializer);
    if (made.kind !== k.CallExpression) return false;
    while (made?.kind === k.CallExpression) {
      const call = made as Ast.CallExpression;
      // (Each function the callee may be is a package's: `mayBeProjectFunction`, which the schema module is not.)
      if (this.mayBeProjectFunction(call.expression) || call.arguments.some((argument) => this.handsData(argument, own))) return false;
      const callee = this.skipOuter(call.expression);
      made = callee.kind === k.CallExpression ? callee
        : callee.kind === k.PropertyAccessExpression ? this.skipOuter((callee as Ast.PropertyAccessExpression).expression)
        : undefined;
    }
    // (Rooted at a name, `lib.make()`, that is no data itself: not `todos.slice()`.)
    if (made && (made.kind !== k.Identifier || this.heldTypenames(this.typeAt(made)).length > 0)) return false;
    const free = this.usesOf(variable.name as Ast.Identifier).every((use) => {
      let access = use.parent;
      while (access && (access.kind === k.NonNullExpression || access.kind === k.ParenthesizedExpression)) access = access.parent;
      return access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, use) &&
        access.parent?.kind === k.CallExpression && same((access.parent as Ast.CallExpression).expression, access) && this.quietPlace(use, own, 0);
    });
    this.sealed.set(key, free);
    return free;
  }

  /**
   * Whether schema data is in an argument: a value whose type holds a schema type, outside what a helper `own` makes
   * (`column.columns([column.accessor('text')])`, only whose arguments are looked into). A function there hands data
   * only through a name of data declared outside it (`(id) => todos.filter(...)`): what it is given (`(info) =>
   * info.row.original`) is data where what it makes meets it.
   */
  private handsData(argument: Ast.Node, own: (node: Ast.Node) => boolean): boolean {
    const k = this.kind;
    let found = false;
    const closes = (fn: Ast.Node): boolean => {
      let closed = false;
      const look = (each: Ast.Node): void => {
        if (closed) return;
        if (each.kind === k.Identifier && !(each.parent?.kind === k.PropertyAccessExpression && same((each.parent as Ast.PropertyAccessExpression).name, each))) {
          const declared = this.declarationOf(each);
          const inside = !!declared && declared.getSourceFile().fileName === this.file && declared.pos >= fn.pos && declared.end <= fn.end;
          if (!inside && !own(each) && this.heldTypenames(this.typeAt(each)).length > 0) closed = true;
          return;
        }
        each.forEachChild(look);
      };
      fn.forEachChild(look);
      return closed;
    };
    const visit = (each: Ast.Node): void => {
      if (found) return;
      if (this.isFunctionLiteral(each)) {
        if (closes(each)) found = true;
        return;
      }
      const callee = each.kind === k.CallExpression ? this.skipOuter((each as Ast.CallExpression).expression) : undefined;
      if (callee?.kind === k.PropertyAccessExpression && own((callee as Ast.PropertyAccessExpression).expression)) {
        for (const inner of (each as Ast.CallExpression).arguments) visit(inner);
        return;
      }
      if ((each.kind === k.Identifier || each.kind === k.PropertyAccessExpression || each.kind === k.ElementAccessExpression ||
        each.kind === k.CallExpression) && !own(each) && this.heldTypenames(this.typeAt(each)).length > 0) {
        found = true;
        return;
      }
      each.forEachChild(visit);
    };
    visit(argument);
    return found;
  }

  /**
   * Where a helper's value goes, nothing puts data in it (see `sealedHelper`): a call of its methods given no data
   * (`group.add(...todos)` is one that is), whose result goes on the same way; a member read; an item of a list or object
   * that goes on the same way; an argument of a package's function (`useTable({ columns })`) or a tag of the DOM or a
   * package; a `const` whose every use is such a place; what a function handed to a package's function returns
   * (`useMemo(() => [...], [])`), where that call's result goes on the same way; a statement of its own. Anything else
   * (a `let`, a return, a function or component of the project) may put data in it.
   */
  private quietPlace(expression: Ast.Node, own: (node: Ast.Node) => boolean, depth: number): boolean {
    const k = this.kind;
    if (depth > 8) return false;
    let at: Ast.Node = expression;
    let parent = at.parent;
    while (parent && (parent.kind === k.ParenthesizedExpression || parent.kind === k.NonNullExpression || parent.kind === k.AsExpression ||
      parent.kind === k.SatisfiesExpression)) {
      at = parent;
      parent = parent.parent;
    }
    if (!parent) return false;
    if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, at)) {
      const call = parent.parent;
      if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, parent)) return true;
      return !(call as Ast.CallExpression).arguments.some((argument) => this.handsData(argument, own)) && this.quietPlace(call, own, depth + 1);
    }
    if (parent.kind === k.ArrayLiteralExpression || parent.kind === k.SpreadElement || parent.kind === k.SpreadAssignment) return this.quietPlace(parent, own, depth + 1);
    if ((parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, at)) || parent.kind === k.ShorthandPropertyAssignment) {
      return !!parent.parent && this.quietPlace(parent.parent, own, depth + 1);
    }
    if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && ((parent as Ast.CallExpression).arguments ?? []).some((argument) => same(argument, at))) {
      return !this.mayBeProjectFunction((parent as Ast.CallExpression).expression);
    }
    if (parent.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) {
      const tag = parent.parent.parent?.parent as Ast.JsxOpeningLikeElement | undefined;
      if (!tag?.tagName) return false;
      return (tag.tagName.kind === k.Identifier && /^[a-z]/.test((tag.tagName as Ast.Identifier).text)) || !this.mayBeProjectFunction(tag.tagName);
    }
    if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, at)) {
      const name = (parent as Ast.VariableDeclaration).name;
      if (name.kind !== k.Identifier || !this.isConstName(name)) return false;
      return this.usesOf(name as Ast.Identifier).every((use) => this.quietPlace(use, own, depth + 1));
    }
    // Returned by a function handed to a package's function (`useMemo(() => [column.display(...)], [])`).
    let fn: Ast.Node | undefined = this.isFunctionLiteral(parent) && same((parent as FnNode).body, at) ? parent : undefined;
    if (!fn && parent.kind === k.ReturnStatement) {
      fn = parent.parent;
      while (fn && !this.isFunctionLiteral(fn) && fn.kind !== k.FunctionDeclaration && fn.kind !== k.MethodDeclaration) fn = fn.parent;
      if (fn && !this.isFunctionLiteral(fn)) return false;
    }
    if (fn) {
      let outer = fn.parent;
      while (outer && (outer.kind === k.ParenthesizedExpression)) outer = outer.parent;
      return outer?.kind === k.CallExpression && !this.mayBeProjectFunction((outer as Ast.CallExpression).expression) &&
        this.quietPlace(outer, own, depth + 1);
    }
    return parent.kind === k.ExpressionStatement;
  }

  /**
   * What a library call or constructor returns: only data it was given, the same
   * objects in another box (`Object.groupBy`, `new Map(entries)`, `Array.from(set)`),
   * so it reads from the selections of its receiver and arguments, for the schema types
   * the result can hold.
   */
  private libraryResult(call: Ast.CallExpression | Ast.NewExpression, receiver: Ast.Node | undefined): Value {
    let typenames = this.heldTypenames(this.typeAt(call));
    // A copy the library computes of the data (`mergeRight(todo, extra)`): the data's type, beside what it holds in its
    // fields (its author).
    if (call.kind === this.kind.CallExpression) {
      const copy = this.libraryCopy(call as Ast.CallExpression);
      if (Array.isArray(copy)) typenames = [...new Set([...typenames, ...copy])];
    }
    if (!typenames.length) return this.genericResult(call, receiver) ?? this.heldLoosely(call, receiver) ?? EMPTY;
    const passed = this.returnSources(call.arguments ?? []);
    if (typeof passed === 'string') return { targets: EMPTY.targets, why: passed };
    const given = this.union([receiver, ...passed]);
    // Made from a helper no code hands data to, given none itself (`column.accessor('text')`), and going only where nothing
    // puts data in it (`quietPlace`; not `const group = helper.group(); group.add(...todos)`): it holds none either.
    if (receiver && this.sealedHelper(receiver) && !given.targets.length && !given.why && this.quietPlace(call, (node) => this.sealedHelper(node), 0) &&
      passed.every((node) => this.resolve(node).sealed || !this.heldTypenames(this.typeAt(node)).length)) return { targets: EMPTY.targets, sealed: true };
    const targets = this.compatible(this.boxedTargets(given, 0), typenames);
    // Given a value that is being worked out (`m.get(key)` while `m` is filled with what it returns): that path adds nothing.
    if (!targets.length && !given.why && [receiver, ...passed].some((node) => node && this.resolve(node) === CYCLE)) return CYCLE;
    // Given data that cannot be traced (`new Set(getRows())`): what it hands back cannot either, for the same reason.
    return targets.length ? { targets } : given.why && !given.targets.length ? { targets, why: given.why } : EMPTY;
  }

  /**
   * A method of a Map, Set, list or iterator, or `Array.from`, that gives back what it holds, typed so that the type says
   * nothing of it (`m.get(key)` of a `Map<number, object>`, `m.keys()` of a `Map<object, number>`), where the code put
   * schema data in (`m.set(1, todo)`): the data comes back, but nothing ties what is read of it to the query, so it is
   * not followed, and a read of a field of it says why (TACTIQL1001). Undefined for any other call.
   */
  private heldLoosely(call: Ast.CallExpression | Ast.NewExpression, receiver: Ast.Node | undefined): Value | undefined {
    const k = this.kind;
    if (call.kind !== k.CallExpression) return undefined;
    const callee = this.skipOuter((call as Ast.CallExpression).expression);
    const method = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : undefined;
    if (!method || !HANDS_BACK.has(method)) return undefined;
    const inputs = method === 'from' ? (call as Ast.CallExpression).arguments.slice(0, 1) : receiver ? [receiver] : [];
    if (!inputs.length || !this.loosely(this.withoutNullish(this.typeAt(call)), 0)) return undefined;
    const given = this.union(inputs);
    if (!given.targets.length) return given.why ? { targets: EMPTY.targets, why: given.why } : undefined;
    const typenames = [...new Set(given.targets.map((target) => target.set.type))].join(' | ');
    const why = `"${this.shortText(call)}" gives back the ${typenames} data put into "${this.shortText(inputs[0]!)}" typed ` +
      `${this.checker.typeToString(this.typeAt(call))}, which says nothing of what is read of it (type what it holds as ${typenames})`;
    this.looseWhys.set(why, this.shortText(inputs[0]!));
    return { targets: EMPTY.targets, why };
  }

  /** The reasons `heldLoosely` gave, each with the container it names: a read of a field through any type says them (see `resolveMember`). */
  private looseWhys = new Map<string, string>();

  /** A reason of `heldLoosely`'s kind, given elsewhere (a callback's parameter typed loosely), for the container `held`. */
  protected looseWhy(why: string, held: string): string {
    this.looseWhys.set(why, held);
    return why;
  }

  /** Whether an error says a reason of `heldLoosely`'s kind for the container written `held`: what is put into it is said there. */
  protected looselyReported(held: string): boolean {
    const whys = [...this.looseWhys].filter(([, container]) => container === held).map(([why]) => why);
    return whys.length > 0 && this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && whys.some((why) => diagnostic.message.includes(why)));
  }

  /** Whether a reason is one of `heldLoosely`'s kind. */
  protected isLooseWhy(why: string | undefined): boolean {
    return why !== undefined && this.looseWhys.has(why);
  }

  /** Whether a type says nothing of what it holds: `object`, `unknown` or `any`, or a list, iterator, tuple, Map or Set of them. */
  private loosely(type: Sync.Type, depth: number): boolean {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    if (depth > 3) return false;
    if (this.saysNothing(type)) return true;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.loosely(member, depth));
    if (!(type.flags & TypeFlags.Object) || !((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference)) return false;
    return this.facts.typeArguments(type).some((argument) => this.loosely(this.withoutNullish(argument), depth + 1));
  }

  /** Whether a type is or holds (in type arguments, elements, properties and index signatures, 3 levels) a function. */
  protected holdsFunctions(type: Sync.Type | undefined, depth: number): boolean {
    const { TypeFlags, ObjectFlags, SignatureKind } = this.host.backend.sync;
    if (!type || depth > 3) return false;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.holdsFunctions(member, depth));
    if (!(type.flags & TypeFlags.Object)) return false;
    if (this.checker.getSignaturesOfType(type, SignatureKind.Call).length) return true;
    if ((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
      return this.facts.typeArguments(type).some((argument) => this.holdsFunctions(argument, depth + 1));
    }
    if (this.checker.getIndexInfosOfType(type).some((info) => this.holdsFunctions(info.valueType, depth + 1))) return true;
    const properties = this.checker.getPropertiesOfType(type);
    return properties.length <= 64 && this.facts.typesOfSymbols(properties).some((property) => this.holdsFunctions(property, depth + 1));
  }

  /** Whether a type is or holds (in type arguments, elements, properties and index signatures, 4 levels) an object that is not a function. */
  protected holdsObjects(type: Sync.Type, depth: number): boolean {
    const { TypeFlags, ObjectFlags, SignatureKind } = this.host.backend.sync;
    if (depth > 4) return false;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.holdsObjects(member, depth));
    if (!(type.flags & TypeFlags.Object) || this.checker.getSignaturesOfType(type, SignatureKind.Call).length) return false;
    if ((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
      return this.facts.typeArguments(type).some((argument) => this.holdsObjects(argument, depth + 1));
    }
    const indexes = this.checker.getIndexInfosOfType(type);
    if (indexes.length) return indexes.some((info) => this.holdsObjects(info.valueType, depth + 1));
    return this.checker.getPropertiesOfType(type).length > 0;
  }

  /**
   * In a generic function (`uniq<T>(items: T[]) { return new Set(items); }`), what a
   * library call returns of a value of a type parameter is that value's data: whatever
   * the caller passes. When it is given exactly one parameter of the function (and
   * functions besides), it hands that parameter on, and each caller reads the result as
   * what it passes for it. Undefined otherwise.
   */
  private genericResult(call: Ast.CallExpression | Ast.NewExpression, receiver: Ast.Node | undefined): Value | undefined {
    const fn = this.functionOf(call);
    if (!fn || !this.inGeneric(call) || !this.mentionsTypeParameter(this.typeAt(call), 0)) return undefined;
    const { SignatureKind } = this.host.backend.sync;
    const inputs = [...(receiver ? [receiver] : []), ...(call.arguments ?? [])].filter((node) => {
      const inner = this.skipOuter(node.kind === this.kind.SpreadElement ? (node as Ast.SpreadElement).expression : node);
      return !this.isFunctionLiteral(inner) && !this.primitiveOnly(inner) && !this.checker.getSignaturesOfType(this.typeAt(inner), SignatureKind.Call).length;
    });
    const params: ParamPath[] = [];
    for (const input of inputs) {
      const value = this.resolve(input.kind === this.kind.SpreadElement ? (input as Ast.SpreadElement).expression : input);
      if (value.targets.length || value.members || value.lazy) return undefined;
      if (value.param && same(value.param.fn, fn)) params.push(value.param);
    }
    return params.length === 1 ? { targets: EMPTY.targets, param: params[0]! } : undefined;
  }

  /** Whether code is inside a function with type parameters (`function uniq<T>(...)`), as the syntax says: no checker request. */
  protected inGeneric(node: Ast.Node): boolean {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (this.isFnNode(parent) && (parent as FnNode).typeParameters?.length) return true;
    }
    return false;
  }

  /** Whether a type is or holds a type parameter, through unions, type arguments and plain object types (4 levels). */
  protected mentionsTypeParameter(type: Sync.Type, depth: number): boolean {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.TypeParameter) return true;
    if (depth > 4) return false;
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.mentionsTypeParameter(member, depth + 1));
    }
    if (!(type.flags & TypeFlags.Object) || this.facts.direct(type).length) return false;
    if ((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
      return this.facts.typeArguments(type).some((argument) => this.mentionsTypeParameter(argument, depth + 1));
    }
    if (!((type as Sync.ObjectType).objectFlags & ObjectFlags.Anonymous)) return false;
    const indexes = this.checker.getIndexInfosOfType(type);
    if (indexes.some((info) => this.mentionsTypeParameter(info.valueType, depth + 1))) return true;
    const properties = this.checker.getPropertiesOfType(type);
    return properties.length > 0 && properties.length <= 64 && this.facts.typesOfSymbols(properties).some((property) => this.mentionsTypeParameter(property, depth + 1));
  }

  /**
   * The selections a value reads from, with those of what it holds when it is an object
   * the code makes (`{ item: todo }`): what a library hands on of it (`Object.entries`,
   * `structuredClone`) is its contents.
   */
  protected boxedTargets(value: Value, depth: number): readonly Target[] {
    if (depth > 3 || (!value.members && !value.lazy && !value.computed)) return value.targets;
    const targets = [...value.targets];
    for (const nodes of value.members?.values() ?? []) for (const node of nodes) targets.push(...this.boxedTargets(this.resolve(node), depth + 1));
    for (const get of value.lazy?.values() ?? []) targets.push(...this.boxedTargets(get(), depth + 1));
    for (const member of value.computed ?? []) targets.push(...this.boxedTargets(member.get(), depth + 1));
    return dedupeTargets(targets);
  }

  /**
   * The schema types a value of a library type may hold: in its type arguments
   * (`Map<string, Todo>`), or else in its properties and index signatures
   * (`Partial<Record<K, Todo[]>>`, what `Object.groupBy` returns).
   */
  protected heldTypenames(type: Sync.Type): readonly string[] {
    const known = this.held.get(type.id);
    if (known) return known;
    const held = this.heldTypenamesUncached(type);
    this.held.set(type.id, held);
    return held;
  }

  /** Reuse the walk for schema names to notice a member typed unknown. */
  protected holdsUnknown(type: Sync.Type): boolean {
    this.heldTypenames(type);
    return this.withUnknown.has(type.id);
  }

  private heldTypenamesUncached(type: Sync.Type): readonly string[] {
    const part = this.partOfSchemaType(type);
    if (part.length) return part;
    const carried = this.facts.carried(type);
    if (carried.length && this.facts.direct(this.withoutNullish(type)).length) return carried;
    // Beside the schema types it names, a type may hold boxes of others (`Map<User, { todo: Todo }[]>`).
    const names = new Set<string>(carried);
    if (this.collectHeld(type, names, 0, new Set())) this.withUnknown.add(type.id);
    return names.size > carried.length ? [...names].sort() : carried;
  }

  /**
   * A library's type made of some fields of a schema type (`Omit<Issue, 'body'>`, `Pick<T, K>`, lodash's
   * `PartialObject<T>`, what `omit()` and `pick()` return): an object type whose alias is given the schema type first and
   * whose properties are all fields of it. What it holds is that data, read where it is read. Empty otherwise.
   */
  protected partOfSchemaType(type: Sync.Type): readonly string[] {
    const { TypeFlags } = this.host.backend.sync;
    const object = this.withoutNullish(type);
    // (A mapped type that keeps every field, `Partial<Todo>`, is the data where it is read, and a part where it is made.)
    if (!(object.flags & TypeFlags.Object) || (this.facts.direct(object).length && !object.isMappedType())) return [];
    const source = object.getAliasTypeArguments()[0];
    const typenames = source ? this.facts.direct(this.withoutNullish(source)) : [];
    if (!typenames.length) return [];
    const properties = this.checker.getPropertiesOfType(object);
    const fields = properties.filter((property) => property.name !== '__typename');
    return fields.length && fields.every((property) => typenames.every((typename) => this.schema.field(typename, property.name))) ? typenames : [];
  }

  /**
   * The schema types in a type at any depth of plain objects the code makes around the
   * data, as far as 4 levels: the properties and index signatures of object types, the
   * elements of lists and tuples, and the type arguments of other generic types
   * (`Map<string, { todo: Todo }[]>`). A schema type is not looked into.
   */
  private collectHeld(type: Sync.Type, names: Set<string>, depth: number, seen: Set<number>): boolean {
    if (seen.has(type.id)) return false;
    seen.add(type.id);
    const { TypeFlags } = this.host.backend.sync;
    for (const name of this.facts.carried(type)) names.add(name);
    let hidden = !!(type.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive));
    if (type.flags & TypeFlags.Union) {
      for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) {
        if (this.collectHeld(member, names, depth, seen)) hidden = true;
      }
    } else if (depth < 4 && type.flags & TypeFlags.Object && !this.facts.direct(type).length) {
      for (const child of this.facts.containerChildren(type)) {
        if (this.collectHeld(child, names, depth + 1, seen)) hidden = true;
      }
    }
    return hidden;
  }

  /** Whether an expression is a list of objects the code makes (see `listOfObjects`), whose type says nothing of schema data. */
  protected madeList(node: Ast.Node): boolean {
    return this.facts.isList(this.withoutNullish(this.typeAt(node))) && !!this.resolve(node).page;
  }

  /**
   * A list of objects the code makes, from an array method of a list: `map` with a
   * callback returning object literals, and what keeps the elements of such a list
   * (`filter`, `slice`, `find`, ...). Undefined for anything else.
   */
  private listOfObjects(call: Ast.CallExpression, receiver: Ast.Node): Value | undefined {
    const member = this.calleeMember(this.skipOuter(call.expression));
    if (!member?.name) return undefined;
    // What the callback makes of each item: an object, or for `flatMap` a list of them.
    const made = (index: number, flat: boolean): Value | undefined => {
      const callback = call.arguments[index] && this.skipOuter(call.arguments[index]);
      if (!callback || !this.isFunctionLiteral(callback)) return undefined;
      const returned = this.returnsOf(callback as FnNode).flatMap((node) => {
        const inner = this.skipOuter(node);
        return flat && inner.kind === this.kind.ArrayLiteralExpression ? (inner as Ast.ArrayLiteralExpression).elements.filter((element) => element.kind !== this.kind.SpreadElement) : [node];
      });
      const value = this.union(returned);
      return value.members || value.lazy ? { ...value, page: true } : undefined;
    };
    // `Array.from(list, (item) => ({ item }))` is `list.map(...)`.
    if (member.name === 'from' && receiver.kind === this.kind.Identifier && (receiver as Ast.Identifier).text === 'Array' && call.arguments.length > 1) {
      const target = this.calleeTarget(call.expression);
      const handle = target?.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
      return !handle || isExternalPath(handle.path) ? made(1, false) : undefined;
    }
    if (!this.mayBeList(receiver)) return undefined;
    if (member.name === 'map' || member.name === 'flatMap') return made(0, member.name === 'flatMap');
    if (!ELEMENT_KEEPERS.has(member.name)) return undefined;
    const list = this.resolve(receiver);
    return list.page ? list : undefined;
  }
}
