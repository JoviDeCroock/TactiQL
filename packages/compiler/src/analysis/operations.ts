/**
 * Layer 10 of the chain listed at the top of analyze.ts, the section "Operations" of a
 * module's analysis: the calls that make an operation (`createOperation`: `api.query()`,
 * `defineQuery()` and its uses, `startPages()` feeds, `refetchFrom`, keyed and nested queries,
 * executors and their optimistic writes), which entry point of the generated module a call
 * calls (`generatedEntry`), and the promise an operation gives (`followPromise`). What it calls
 * in the rest of the analysis is declared as abstract members in `AnalysisSurface`, or here
 * when no other section calls it.
 */
import { getNamedType, getNullableType, isCompositeType, isInputObjectType, isListType, type GraphQLField, type GraphQLInputType } from 'graphql';
import { askedAgain } from '../link/again.ts';
import type { Edit, Entry, KeyedQuery, Slot } from './analysis-results.ts';
import type { CallLike, DefinitionUse, ExecutorCall, ExecutorMeta, FnNode, KeyedMeta, NestedMeta, NestedPath, PagesMeta, Target, Value } from './analysis-types.ts';
import { constant, isOptionalArgument, lazyValue, outermost, printDefault, responsePath, shortHash } from './analyze-functions.ts';
import { EMPTY, IS_TEMPORARY_BINDING, PROMISE_OWN_MEMBERS, REPORTED } from './analyze-tables.ts';
import type { ModuleAnalysis } from './analyze.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { isExternalPath } from './builtins.ts';
import { DEFINE_PAGES, DEFINE_QUERY, LIVE, START_PAGES, START_QUERY } from '../schema/codegen.ts';
import { codes, type ExtraArgs } from '../diagnostics/diagnostics.ts';
import { Hoisting } from './hoisting.ts';
import { createSelectionSet, type Argument, type ArgValue, type FeedOrigin, type FragmentIR, type JsLiteral, type OperationIR, type RootIR, type SelectionSet, type VariableDef } from '../ir.ts';
import { graphqlName } from '../project/module-names.ts';
import { keyOf, same } from '../shared/node-keys.ts';
import { nearestNames } from '../shared/nearest-names.ts';
import { alternatives, listed, MUTATION_OPTIONS, optimisticShape, patchShape, readOptions, refetchOption, type ListOptionsHost, type OptimisticHost } from './optimistic.ts';
import { listOptions } from './optimistic-lists.ts';
import { printArguments } from '../shared/print.ts';
import { refetchProblem } from '../schema/schema.ts';
import { framed } from '../checker/text-reads.ts';

/** The api's calls the runtime loads with `installApiCalls()` (see `readsOfApi`). */
const API_CALLS: ReadonlySet<string> = new Set(['preload', 'pages', 'watch', 'setDirectives']);
/** The api's members a module installs a part of the runtime for: `accept`, and its calls. */
const API_MEMBERS: readonly string[] = ['accept', ...API_CALLS];

export abstract class Operations extends Hoisting {
  /** Rewrites of field-with-arguments calls into reads of their response key; see `rewrites()` for all of them. */
  readonly edits: Edit[] = [];
  protected operationsByCall = new Map<string, OperationIR | null>();
  private definitionUses = new Map<string, DefinitionUse | null>();
  /** Functions of `startPages()` rejected for their shape (TACTIQL1063), by node key. */
  protected rejectedPages = new Set<string>();
  /** Field reads that name a list for `insert.into` (see `listOptions`): not reads, nothing is selected for them. */
  protected notReads = new Set<string>();
  /** The nodes of `insert.into` and `remove.from`: places, never data handed on (see `checkSerialized`). */
  protected placeOptions = new Set<string>();
  /** Schema data handed to `remove` or `insert` whose key fields the runtime reads: selected where it comes from. */
  protected keyReads: Ast.Node[] = [];
  /** Lists `insert.into` names with arguments known at runtime: read as usual, and named by the response key that gives. */
  protected keyedReads: { access: Ast.Node; emit: (key: string | undefined, paths: readonly string[] | undefined, fields?: readonly string[]) => void }[] = [];
  /** A `startQuery(todo)` compiles to the runtime's `again` (see `againDeclarations`). */
  protected usesAgain = false;
  protected collected:
    | { accesses: Ast.Node[]; bindings: Ast.BindingElement[]; stores: Ast.BinaryExpression[]; calls: CallLike[]; tags: Ast.TaggedTemplateExpression[]; flows: Ast.Node[]; casts: Ast.Node[] }
    | undefined;
  protected preparing = false;


  // What only this section calls in the rest of the analysis (the rest is in `AnalysisSurface`).
  /** The `useAction(fn)` call a function literal is given to (in `FragmentSpreads`). */
  protected abstract actionCall(fn: FnNode): Ast.CallExpression | undefined;
  /** Spreads a fragment where data is passed in (in `FragmentSpreads`). */
  protected abstract addSpread(targets: readonly Target[], slot: Slot, entry: Entry, site: Ast.Node, call: CallLike | undefined, merge?: boolean, component?: string): void;
  /** The binding compiled code declares for an operation's artifact. */
  abstract artifactBinding(operation: OperationIR): string;
  /** The targets whose type may be one of `typenames` (in `Resolution`). */
  protected abstract compatible(targets: readonly Target[], typenames: readonly string[]): readonly Target[];
  /** A value the checker knows exactly (`const PAGE = 5`) is as good as a literal (in `ArgumentSites`). */
  protected abstract constantValue(expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined;
  /** Where the feed an expression holds comes from: the `startPages()` calls it is what was returned by, or the parameter of the function it is in that it is handed in as (in `Callbacks`). */
  abstract feedOriginOf(node: Ast.Node): FeedOrigin;
  /** The arguments of a field call such as `x.todos({ limit: 10 })`, in printing order (in `ContextData`). */
  protected abstract fieldArguments(field: GraphQLField<unknown, unknown>, call: Ast.CallExpression, root: RootIR): Argument[] | undefined;
  /** The first call, `new` or tagged template in an expression, outside the functions in it and other than a signal read (in `BindingWrites`). */
  protected abstract firstCall(expression: Ast.Node): Ast.Node | undefined;
  /** Arithmetic and string concatenation over literals and constants (`PAGE + 1`, `` `%${PREFIX}%` ``), printed as the literal it always evaluates to (in `ArgumentSites`). */
  protected abstract foldedValue(expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined;
  /** The named function a node is in, or the module (in `FragmentOwners`). */
  protected abstract ownerName(node: Ast.Node): string | undefined;
  /** Collects what `run` works through and creates operations in source order, so that their names do not depend on which module asks for something first. */
  protected abstract prepare(): NonNullable<ModuleAnalysis['collected']>;
  /** Selects field `fieldName` (with the arguments of its call or of `known`) in each target that may be one of `typenames`, and gives the targets below it (in `Selections`). */
  protected abstract selectField(targets: readonly Target[], typenames: readonly string[], fieldName: string, access: Ast.Node, known?: { readonly args: readonly Argument[]; readonly key: string }, structural?: Sync.Symbol): readonly Target[];
  /** The references to a binding in its module, but its declaration (in `ArgumentSites`). */
  protected abstract usesOf(name: Ast.Identifier): Ast.Node[];

  // ---------------------------------------------------------------------------
  // Operations
  // ---------------------------------------------------------------------------

  /** Which entry point of the generated module a call calls (`startQuery`, `refetch`, ...), if any. */
  protected generatedEntry(call: Ast.CallExpression): string | undefined {
    const callee = this.skipOuter(call.expression);
    const k = this.kind;
    let nameNode: Ast.Node;
    const member = this.calleeMember(callee);
    if (callee.kind === k.Identifier) nameNode = callee;
    else if (member?.name !== undefined) nameNode = member.nameNode;
    else return undefined;
    let symbol = this.symbolAt(nameNode);
    if (!symbol) return undefined;
    if (symbol.flags & this.host.backend.sync.SymbolFlags.Alias) symbol = this.facts.aliased(symbol);
    return symbol.declarations.some((declaration) => declaration.path === this.host.generatedPath) ? symbol.name : undefined;
  }

  /**
   * `executor.field(...)` where the receiver is the generated `$Mutation` /
   * `$Subscription` interface. Detected by type, so an executor passed around (as a
   * prop, say) still compiles.
   */
  private executorCall(call: Ast.CallExpression): ExecutorCall | undefined {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.PropertyAccessExpression && callee.kind !== k.ElementAccessExpression) return undefined;
    const receiver = (callee as Ast.PropertyAccessExpression).expression;
    const kind = this.facts.executorKind(this.typeAt(receiver));
    if (!kind) return undefined;
    const name =
      callee.kind === k.PropertyAccessExpression
        ? this.nameOfProperty((callee as Ast.PropertyAccessExpression).name)
        : this.executorKey((callee as Ast.ElementAccessExpression).argumentExpression);
    const root = kind === 'mutation' ? this.schema.mutationType : this.schema.subscriptionType;
    const field = name === undefined || !root ? undefined : this.schema.field(root, name);
    return field && { kind, field, receiver };
  }

  /**
   * The field an element access on an executor picks: `executor['field']`, or a key
   * the checker types as one string literal. The key is dropped from the compiled
   * call, so it must not have effects; anything else cannot become an operation.
   */
  private executorKey(key: Ast.Node): string | undefined {
    const k = this.kind;
    const node = this.skipOuter(key);
    if (node.kind === k.StringLiteral || node.kind === k.NoSubstitutionTemplateLiteral) return (node as Ast.StringLiteral).text;
    const type = this.typeAt(node);
    if (this.isEffectFree(node) && type.flags & this.host.backend.sync.TypeFlags.StringLiteral) {
      return (type as Sync.StringLiteralType).value;
    }
    this.report('error', codes.executorKey, key,
      `"${this.text(key)}" does not name one mutation or subscription field. Call the field by name, like ` +
      'executor.field({ ... }), or index with a constant (const field = \'name\'): every call site is compiled into one operation.');
    return undefined;
  }

  /** An expression that can be evaluated any number of times, or not at all: a name or a property chain. */
  protected isEffectFree(expression: Ast.Node): boolean {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind === k.Identifier || node.kind === k.ThisKeyword) return true;
    return node.kind === k.PropertyAccessExpression && this.isEffectFree((node as Ast.PropertyAccessExpression).expression);
  }

  /**
   * An expression that dropping from the compiled code loses nothing: no calls,
   * assignments, updates, `delete`, `await` or `yield` anywhere in it.
   */
  protected isPure(expression: Ast.Node): boolean {
    const k = this.kind;
    let pure = true;
    const visit = (node: Ast.Node) => {
      if (!pure) return;
      switch (node.kind) {
        case k.CallExpression:
        case k.NewExpression:
        case k.TaggedTemplateExpression:
        case k.DeleteExpression:
        case k.AwaitExpression:
        case k.YieldExpression:
        case k.PostfixUnaryExpression:
          pure = false;
          return;
        case k.PrefixUnaryExpression: {
          const operator = (node as Ast.PrefixUnaryExpression).operator;
          if (operator === k.PlusPlusToken || operator === k.MinusMinusToken) pure = false;
          break;
        }
        case k.BinaryExpression:
          if (this.isAssignment(node)) pure = false;
          break;
      }
      // Function literals in a key are values; their bodies do not run here.
      if (!this.isFunctionBoundary(node)) node.forEachChild(visit);
    };
    visit(expression);
    return pure;
  }

  /**
   * Which members the module reads off what `connect(client)` returns that the runtime loads where
   * they are used, each installed in the module that reads it (see `compileModule`). `accept`
   * (`api.accept(result)`, `const { accept } = api`): the store of mutations applies the result.
   * Also off a type made of the api's (`Pick<typeof api, 'accept'>`), or one the project writes for
   * what it is handed (`{ accept(result: unknown): void }`), which an api may be: a store too many
   * costs its bytes, one too few throws. `calls`: `preload`, `pages`, `watch` or `setDirectives`,
   * read off the api or a type made of its (their names are common: `book.pages` is no call). Only
   * reads with these names ask the checker. One it cannot see (`api['accept']`) throws at run time,
   * naming the import.
   */
  readsOfApi(): { accept: boolean; calls: boolean } {
    const found = { accept: false, calls: false };
    const text = this.sourceFile.text;
    if (!API_MEMBERS.some((name) => text.includes(name))) return found;
    const k = this.kind;
    const ofApi = (holder: Sync.Type, name: string) =>
      this.facts.isApi(holder) || !!this.checker.getPropertyOfType(this.withoutNullish(holder), name)?.declarations.some((handle) => {
        if (handle.path === this.host.generatedPath) return true;
        if (name !== 'accept' || isExternalPath(handle.path)) return false;
        const kind = handle.resolve()?.kind;
        return kind === k.MethodSignature || kind === k.PropertySignature;
      });
    const note = (name: string, holder: () => Sync.Type) => {
      const which = name === 'accept' ? 'accept' : API_CALLS.has(name) ? 'calls' : undefined;
      if (which && !found[which] && ofApi(holder(), name)) found[which] = true;
    };
    const visit = (node: Ast.Node): void => {
      if (found.accept && found.calls) return;
      if (node.kind === k.PropertyAccessExpression) {
        const access = node as Ast.PropertyAccessExpression;
        note(access.name.text, () => this.typeAt(access.expression));
      } else if (node.kind === k.BindingElement && node.parent?.kind === k.ObjectBindingPattern) {
        const element = node as Ast.BindingElement;
        const name = this.nameOfProperty((element.propertyName ?? element.name) as Ast.PropertyName);
        if (name !== undefined) note(name, () => this.typeAt(node.parent!));
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    return found;
  }

  protected operationFor(call: Ast.CallExpression): OperationIR | undefined {
    const key = keyOf(call);
    let operation = this.operationsByCall.get(key);
    if (operation !== undefined) return operation ?? undefined;
    this.operationsByCall.set(key, null);
    const entry = this.schema.queryType ? this.generatedEntry(call) : undefined;
    if (entry === DEFINE_QUERY || entry === DEFINE_PAGES) return this.definitionOperation(call, entry);
    // `startQuery(definition, arg)` and `startPages(definition, arg)` run the definition's operation.
    if ((entry === START_QUERY || entry === START_PAGES) && call.arguments[0] && this.facts.isDefinition(this.typeAt(call.arguments[0]))) {
      this.checkHookPlace(call, entry);
      return undefined;
    }
    // `startQuery(todo)`: the object a component was given, read again by its key in a request of its own.
    if (entry === START_QUERY && call.arguments[0] && call.arguments.length <= 2 && this.isKeyedSource(call.arguments[0])) {
      this.checkHookPlace(call, entry);
      const operation = this.createOperation(call, 'query', 'Query', this.schema.queryType!);
      const meta = this.operationMeta.get(operation)!;
      meta.options = call.arguments[1];
      meta.keyed = { source: call.arguments[0] };
      return operation;
    }
    if (entry === START_QUERY && call.arguments.length <= 1 && call.arguments[0]?.kind !== this.kind.SpreadElement) {
      operation = this.createOperation(call, 'query', 'Query', this.schema.queryType!);
      this.operationMeta.get(operation)!.options = call.arguments[0];
      this.readStableUnder(operation, call.arguments[0], `${START_QUERY}()`);
      this.checkHookPlace(call, entry);
      return operation;
    }
    if (entry === START_PAGES) {
      this.checkHookPlace(call, entry);
      return this.pagesOperation(call);
    }
    if (this.schema.queryType && this.isAdhocCall(call)) return this.adhocOperation(call);
    const executor = this.executorCall(call);
    return executor && this.executorOperation(call, executor);
  }

  private createOperation(
    call: Ast.CallExpression,
    type: OperationIR['operation'],
    suffix: string,
    rootType: string,
    executor?: ExecutorMeta,
    named?: string,
  ): OperationIR {
    let boundary: Ast.Node | undefined;
    let name: string | undefined = named;
    for (let node = call.parent; node; node = node.parent) {
      if (!this.isFunctionBoundary(node)) continue;
      boundary ??= node;
      // An action goes by the function it is written in (not by the tuple `const action = useAction(fn)` declares).
      if (!name && this.isFnNode(node) && !this.actionCall(node)) name = this.functionName(node);
      if (name && boundary) break;
    }

    const base = this.qualifiedName(name) + suffix;
    let operationName = base;
    for (let index = 2; this.operations.some((other) => other.name === operationName); index++) {
      operationName = `${base}${index}`;
    }

    const operation: OperationIR = {
      kind: 'operation',
      operation: type,
      name: operationName,
      file: this.file,
      set: createSelectionSet(rootType),
      variables: [],
      start: call.getStart(this.sourceFile),
      end: call.end,
      argsStart: call.expression.end,
    };
    this.operations.push(operation);
    this.operationsByCall.set(keyOf(call), operation);
    this.operationMeta.set(operation, { call, callStart: operation.start, boundary, executor });
    return operation;
  }

  /**
   * TACTIQL1350: a member read off the promise a mutation's call returns (`mutation.addTodo(...).author`,
   * `const { author } = mutation.addTodo(...)`): undefined whatever is selected, so nothing to select. The promise
   * is followed where it goes in the module (QA12 #4): a `const` holding it, a function returning it and its calls,
   * either side of `?:`, `??`, `||`, `&&`, `Promise.all([...])` and its kin, which are promises too. `await` and
   * an argument of another call (`use(promise)`) end it; `.then`, `.catch`, `.finally` are the promise's own, also
   * written `['then']` (QA12 #5), as is what every object has (`toString`, a symbol: QA13 #12). A `let` set again later
   * may hold the promise or what replaced it: said, a warning. Followed too (QA13 #11): `Promise.resolve(promise)`,
   * `.finally(...)`, an element of an array it was put in (`const [pending] = [promise]`), a function called on the
   * spot that returns it. Where it goes beyond that (a ref, state), a read of a field of the result off a value typed
   * as the promise is reported by that type (`promiseTyped`). `Promise` is the library's only when it is the global.
   */
  private checkPromiseMember(call: Ast.CallExpression): void {
    this.followPromise(call, call, undefined, 0, new Set());
  }

  /** Members read off a mutation's promise already reported, by node (see `followPromise`, `promiseTyped`). */
  private promiseReported = new Set<string>();

  /** What a member read off a promise names: a name, a literal or constant key (QA13 #12); undefined for a symbol or a key the checker cannot name. */
  private promiseMemberName(node: Ast.Node): string | undefined {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    if (node.kind === k.PropertyAccessExpression) {
      const name = (node as Ast.PropertyAccessExpression).name;
      return this.nameOfProperty(name) ?? this.text(name);
    }
    const argument = this.skipOuter((node as Ast.ElementAccessExpression).argumentExpression);
    if (argument.kind === k.StringLiteral || argument.kind === k.NoSubstitutionTemplateLiteral || argument.kind === k.NumericLiteral) {
      return (argument as Ast.StringLiteral).text;
    }
    const type = this.typeAt(argument);
    if (type.flags & TypeFlags.StringLiteral) return (type as Sync.StringLiteralType).value;
    if (type.flags & (TypeFlags.ESSymbol | TypeFlags.UniqueESSymbol)) return undefined;
    return this.text(argument);
  }

  /** `Promise.<method>` of the global `Promise` (not a binding of the project's that spells it so: QA13 #17). */
  private globalPromiseCall(node: Ast.Node, methods: RegExp): boolean {
    const callee = this.skipOuter(node);
    if (callee.kind !== this.kind.PropertyAccessExpression) return false;
    const access = callee as Ast.PropertyAccessExpression;
    return methods.test(access.name.text) && this.isGlobalObject(access.expression, 'Promise');
  }

  /**
   * A field of a mutation's result read off a value typed as the promise of it, where following the promise did not
   * reach (a ref's `current`, state): undefined as well (QA13 #11). Only fields of the call's result type are looked
   * at, and only where the value's type is a promise of schema data that has no member of that name.
   */
  protected promiseTyped(call: Ast.CallExpression): void {
    const k = this.kind;
    const executor = this.operationMeta.get(this.operationsByCall.get(keyOf(call))!)?.executor;
    const target = executor?.target && this.schema.schema.getType(executor.target.type);
    const fields = target && 'getFields' in target ? new Set(Object.keys((target as { getFields(): object }).getFields())) : undefined;
    if (!fields?.size) return;
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.PropertyAccessExpression || (node.kind === k.ElementAccessExpression &&
          this.skipOuter((node as Ast.ElementAccessExpression).argumentExpression).kind === k.StringLiteral)) {
        const name = this.promiseMemberName(node);
        if (name !== undefined && fields.has(name) && !this.promiseReported.has(keyOf(node))) {
          const receiver = (node as Ast.PropertyAccessExpression).expression;
          const type = this.checker.getNonNullableType(this.typeAt(receiver));
          // Each type it may be a promise without that member, one of schema data: a `let` that may hold something else is a warning where it is followed.
          const members = type.flags & this.host.backend.sync.TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
          const awaited = members.map((member) => this.checker.getAwaitedType(member));
          if (members.every((member, index) => awaited[index] && awaited[index]!.id !== member.id && !this.facts.propertySymbol(member, name)) &&
              awaited.some((each) => each && this.facts.direct(this.checker.getNonNullableType(each)).length)) {
            this.promiseReported.add(keyOf(node));
            const text = this.text(receiver);
            const access = /^[A-Za-z_$][\w$]*$/.test(name) ? `.${name}` : `[${JSON.stringify(name)}]`;
            this.report('error', codes.mutationPromiseMember, node,
              `"${name}" is read off "${text}", which holds a promise (${this.checker.typeToString(type)}), as a mutation's call returns, not its result: ` +
              `it is undefined, whatever the mutation selects. Await it first, (await ${text})${access}, ` +
              `or take it in .then((result) => result${access}).`, { recipe: 'await-first' });
          }
        }
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
  }

  private followPromise(promise: Ast.Node, call: Ast.CallExpression, holder: string | undefined, depth: number, seen: Set<string>): void {
    const k = this.kind;
    const key = keyOf(promise);
    if (depth > 8 || seen.has(key)) return;
    seen.add(key);
    let node: Ast.Node = promise;
    while (node.parent && (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.NonNullExpression ||
      node.parent.kind === k.AsExpression || node.parent.kind === k.SatisfiesExpression)) node = node.parent;
    const parent = node.parent;
    if (!parent) return;
    const next = (to: Ast.Node, through?: string) => this.followPromise(to, call, through ?? holder, depth + 1, seen);
    // Either side of a choice: what the expression may give.
    if (parent.kind === k.ConditionalExpression && !same((parent as Ast.ConditionalExpression).condition, node)) return next(parent);
    if (parent.kind === k.BinaryExpression) {
      const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
      if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken) return next(parent);
      return;
    }
    // `Promise.all([call])` and its kin: a promise of a list of results.
    if (parent.kind === k.ArrayLiteralExpression && parent.parent?.kind === k.CallExpression &&
        this.globalPromiseCall((parent.parent as Ast.CallExpression).expression, /^(all|allSettled|race|any)$/)) {
      return next(parent.parent, this.text(parent.parent as Ast.Node));
    }
    // `Promise.resolve(promise)`: the same promise (QA13 #11).
    if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node) &&
        this.globalPromiseCall((parent as Ast.CallExpression).expression, /^resolve$/)) {
      return next(parent, `Promise.resolve(${this.text(node)})`);
    }
    // An element of an array it was put in: `const [pending] = [promise]`, or `list[0]` of `const list = [promise]`.
    if (parent.kind === k.ArrayLiteralExpression) {
      const elements = (parent as Ast.ArrayLiteralExpression).elements;
      const index = elements.findIndex((element) => same(element, node));
      if (index < 0 || elements.slice(0, index).some((element) => element.kind === k.SpreadElement)) return;
      let list: Ast.Node = parent;
      while (list.parent && this.isWrapper(list.parent)) list = list.parent;
      const declaration = list.parent?.kind === k.VariableDeclaration && same((list.parent as Ast.VariableDeclaration).initializer, list)
        ? list.parent as Ast.VariableDeclaration : undefined;
      if (!declaration || !this.isConstName(declaration.name)) return;
      if (declaration.name.kind === k.ArrayBindingPattern) {
        const element = (declaration.name as Ast.ArrayBindingPattern).elements[index] as Ast.BindingElement | undefined;
        if (!element || element.kind !== k.BindingElement || element.dotDotDotToken || element.name?.kind !== k.Identifier) return;
        for (const use of this.usesOf(element.name as Ast.Identifier)) next(use, (element.name as Ast.Identifier).text);
      } else if (declaration.name.kind === k.Identifier) {
        const name = declaration.name as Ast.Identifier;
        for (const use of this.usesOf(name)) {
          const user = use.parent;
          if (user?.kind !== k.ElementAccessExpression || !same((user as Ast.ElementAccessExpression).expression, use)) continue;
          const at = this.skipOuter((user as Ast.ElementAccessExpression).argumentExpression);
          if (at.kind === k.NumericLiteral && Number((at as Ast.NumericLiteral).text) === index) next(user, `${name.text}[${index}]`);
        }
      }
      return;
    }
    const members: { name: string; at: Ast.Node }[] = [];
    if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, node)) {
      const name = (parent as Ast.PropertyAccessExpression).name;
      members.push({ name: this.nameOfProperty(name) ?? this.text(name), at: parent });
    } else if (parent.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, node)) {
      const name = this.promiseMemberName(parent);
      if (name !== undefined) members.push({ name, at: parent });
    } else if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, node)) {
      const declaration = parent as Ast.VariableDeclaration;
      if (declaration.name.kind === k.ObjectBindingPattern) {
        for (const element of (declaration.name as Ast.ObjectBindingPattern).elements) {
          const name = (element.propertyName ?? element.name) as Ast.Node;
          members.push({ name: name.kind === k.StringLiteral ? (name as Ast.StringLiteral).text : this.text(name), at: element });
        }
      } else if (declaration.name.kind === k.ArrayBindingPattern) {
        (declaration.name as Ast.ArrayBindingPattern).elements.forEach((element, index) => {
          if ((element as Ast.Node).kind !== k.OmittedExpression) members.push({ name: String(index), at: element });
        });
      } else if (declaration.name.kind === k.Identifier) {
        // A name holding it: each place it is read. A `let` set again may hold something else there.
        const name = declaration.name as Ast.Identifier;
        const again = this.reassigned(declaration);
        const settled = again === undefined || (Array.isArray(again) && !again.length);
        for (const use of this.usesOf(name)) {
          if (settled) next(use, name.text);
          else this.followMaybePromise(use, call, name.text);
        }
      }
    } else if (parent.kind === k.ReturnStatement || (parent.kind === k.ArrowFunction && same((parent as Ast.ArrowFunction).body, node))) {
      // Returned: each call of the function in the module gives the promise (an async function's, a promise of it, the same).
      const fn = parent.kind === k.ArrowFunction ? parent : this.functionOf(parent);
      const name = fn && this.ownNameNode(fn);
      // Called on the spot: `(async () => mutation.addTodo(...))()` (QA13 #11).
      let called: Ast.Node | undefined = fn;
      while (called?.parent && this.isWrapper(called.parent)) called = called.parent;
      if (fn && !name && called?.parent?.kind === k.CallExpression && same((called.parent as Ast.CallExpression).expression, called)) {
        next(called.parent, this.text(called.parent));
      }
      if (name) {
        for (const use of this.usesOf(name)) {
          const user = use.parent;
          if (user?.kind === k.CallExpression && same((user as Ast.CallExpression).expression, use)) next(user, `${name.text}()`);
        }
      }
    }
    for (const member of members) {
      if (PROMISE_OWN_MEMBERS.has(member.name)) {
        // `.finally(...)` gives a promise of the same result.
        const user = member.at.parent;
        if (member.name === 'finally' && user?.kind === k.CallExpression && same((user as Ast.CallExpression).expression, member.at)) next(user, this.text(user));
        continue;
      }
      if (this.promiseReported.has(keyOf(member.at))) continue;
      this.promiseReported.add(keyOf(member.at));
      const callText = `${this.text(call.expression)}(...)`;
      const off = !holder ? `the promise ${callText} returns`
        : /^Promise\./.test(holder) ? `"${holder}", a promise of what ${callText} resolves to` : `"${holder}", the promise ${callText} returns`;
      const awaited = holder ?? callText;
      const access = /^[A-Za-z_$][\w$]*$/.test(member.name) ? `.${member.name}` : `[${/^\d+$/.test(member.name) ? member.name : JSON.stringify(member.name)}]`;
      this.report('error', codes.mutationPromiseMember, member.at,
        `"${member.name}" is read off ${off} (a mutation's call is sent and resolves later), not off its result: it is undefined, ` +
        `whatever the mutation selects. Await it first, (await ${awaited})${access}, or take it in .then((result) => result${access}).`,
        { recipe: 'await-first' });
    }
  }

  /** A read of a `let` that held a mutation's promise and is set again: the compiler cannot tell which it holds there (see `followPromise`). */
  private followMaybePromise(use: Ast.Node, call: Ast.CallExpression, name: string): void {
    const k = this.kind;
    const parent = use.parent;
    const member = parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, use)
      ? this.text((parent as Ast.PropertyAccessExpression).name)
      : parent?.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, use)
        ? this.text((parent as Ast.ElementAccessExpression).argumentExpression).replace(/^(['"`])(.*)\1$/, '$2')
        : undefined;
    if (member === undefined || PROMISE_OWN_MEMBERS.has(member) || this.promiseReported.has(keyOf(parent!))) return;
    this.promiseReported.add(keyOf(parent!));
    const callText = `${this.text(call.expression)}(...)`;
    this.report('warning', codes.mutationPromiseMember, parent!,
      `"${member}" is read off "${name}", which holds the promise ${callText} returns or what it is set to later: the compiler cannot tell which ` +
      `here, and off the promise it is undefined, whatever the mutation selects. Await the call where it is made (let ${name} = await ${callText}), ` +
      `or read it in .then((result) => result.${member}).`, { recipe: 'await-first' });
  }

  /** The name node a function is declared by: its own, or the variable it initializes. */
  private ownNameNode(fn: Ast.Node): Ast.Identifier | undefined {
    const k = this.kind;
    if ((fn.kind === k.FunctionDeclaration || fn.kind === k.FunctionExpression) && (fn as Ast.FunctionDeclaration).name) return (fn as Ast.FunctionDeclaration).name;
    let holder: Ast.Node = fn;
    while (holder.parent && (holder.parent.kind === k.ParenthesizedExpression || holder.parent.kind === k.AsExpression ||
      holder.parent.kind === k.SatisfiesExpression)) holder = holder.parent;
    const declaration = holder.parent?.kind === k.VariableDeclaration ? (holder.parent as Ast.VariableDeclaration) : undefined;
    return declaration?.name.kind === k.Identifier ? (declaration.name as Ast.Identifier) : undefined;
  }

  /** The name a function has of its own (a declaration's, or the variable it initializes); undefined for a callback. */
  private ownName(fn: Ast.Node): string | undefined {
    const k = this.kind;
    let name: string | undefined;
    if ((fn.kind === k.FunctionDeclaration || fn.kind === k.FunctionExpression) && (fn as Ast.FunctionDeclaration).name) {
      name = (fn as Ast.FunctionDeclaration).name!.text;
    } else if (fn.kind === k.MethodDeclaration) {
      name = this.nameOfProperty((fn as Ast.MethodDeclaration).name);
    } else if (fn.kind === k.ArrowFunction || fn.kind === k.FunctionExpression) {
      let holder: Ast.Node = fn;
      while (holder.parent && (holder.parent.kind === k.ParenthesizedExpression || holder.parent.kind === k.AsExpression ||
        holder.parent.kind === k.SatisfiesExpression)) holder = holder.parent;
      const declaration = holder.parent?.kind === k.VariableDeclaration ? (holder.parent as Ast.VariableDeclaration) : undefined;
      if (declaration?.name.kind === k.Identifier) name = (declaration.name as Ast.Identifier).text;
    }
    return name;
  }

  /** Whether a function's own name says it runs while rendering: a component's, or a hook's. */
  private rendersByName(name: string): boolean {
    return /^[A-Z]/.test(name) || /^use([A-Z0-9_$]|$)/.test(name);
  }

  /**
   * `startQuery()` and `startPages()` are hooks. In a named function that is neither a
   * component (a capitalized name) nor a hook (`use...`) and that this module calls
   * outside of rendering (in an event handler, an effect, at the top level), the call
   * compiles and then fails at runtime with an invalid hook call: said as a warning,
   * with what to use instead. Such a function called while rendering works, so it is
   * left alone, and so are callbacks.
   */
  private checkHookPlace(call: Ast.CallExpression, entry: string): void {
    const k = this.kind;
    let fn: Ast.Node | undefined = call.parent;
    while (fn && !this.isFunctionBoundary(fn)) fn = fn.parent;
    if (!fn) return;
    const name = this.ownName(fn);
    if (!name || this.rendersByName(name)) return;
    // Where this module calls it: outside of rendering when the call is at the top level, or
    // in a function without a name of its own (a handler) inside a component or hook.
    let outside: Ast.Node | undefined;
    const visit = (node: Ast.Node) => {
      if (outside) return;
      if (node.kind === k.CallExpression) {
        const callee = this.skipOuter((node as Ast.CallExpression).expression);
        if (callee.kind === k.Identifier && (callee as Ast.Identifier).text === name && same(this.declarationOf(callee) ?? callee, this.declaringNode(fn!))) {
          let around: Ast.Node | undefined = node.parent;
          while (around && !this.isFunctionBoundary(around)) around = around.parent;
          const caller = around && this.ownName(around);
          if (!around || (!caller && this.insideRendering(around))) outside = node;
        }
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    if (!outside) return;
    this.report('warning', codes.queryOutsideComponent, call,
      `${entry}() is a hook, and "${name}" is neither a component (a capitalized name) nor a hook (a name that starts with use), ` +
      `and it is called outside of rendering (${this.host.position(outside)}), where it fails at runtime with an invalid hook call. ` +
      `Rename it to use${name[0]!.toUpperCase()}${name.slice(1)} and call it while rendering; to load data outside of rendering, define ` +
      'the query with defineQuery() and run it with connect(client): api.fetch(definition, arg).');
  }

  /** The node a function's name is declared by: the variable for `const f = () => ...`. */
  private declaringNode(fn: Ast.Node): Ast.Node {
    let holder: Ast.Node = fn;
    while (holder.parent && (holder.parent.kind === this.kind.ParenthesizedExpression || holder.parent.kind === this.kind.AsExpression ||
      holder.parent.kind === this.kind.SatisfiesExpression)) holder = holder.parent;
    return holder.parent?.kind === this.kind.VariableDeclaration ? holder.parent : fn;
  }

  /** Whether a function without a name of its own is nested in a component or a hook (an event handler, an effect). */
  private insideRendering(fn: Ast.Node): boolean {
    for (let node = fn.parent; node; node = node.parent) {
      if (!this.isFunctionBoundary(node)) continue;
      const name = this.ownName(node);
      if (name) return this.rendersByName(name);
    }
    return false;
  }

  /**
   * `startPages(page, next)`: one query operation, run once per page. Named after the
   * binding it is assigned to (`const feed = ...` in `Feed` is `Feed_feedPagesQuery`),
   * so that two lists in one component get names of their own.
   */
  private pagesOperation(call: Ast.CallExpression): OperationIR | undefined {
    const k = this.kind;
    const all = call.arguments.map((arg) => this.skipOuter(arg));
    // `startPages(issue, (issue, after = null) => ..., next)`: schema data first, then the two functions.
    const source = all[0] && all[0].kind !== k.SpreadElement && !this.isFunctionLiteral(all[0]) && all[1] && this.isFunctionLiteral(all[1])
      ? call.arguments[0]!
      : undefined;
    const [page, then, options] = source ? all.slice(1) : all;
    const chain = this.pagingOf(then, START_PAGES);
    if (!chain) return undefined;
    const next = chain.fn;
    const plain = !options || (options.kind !== this.kind.SpreadElement && !this.isFunctionLiteral(options));
    if (call.arguments.length > (source ? 4 : 3) || !plain || !page || !next || !this.isFunctionLiteral(page) || !this.isFunctionLiteral(next)) {
      this.report('error', codes.pagesCallbacks, call,
        `${START_PAGES}() takes two functions written inline: the page, (query, after = null) => query.field({ ..., after }), ` +
        'and the parameter of the page after one, (page, after) => ... or undefined (or { previous: (page, before) => ... } for a list ' +
        'read from its end). The compiler builds the query from the first one ' +
        'and computes its variables per page, so it has to see both. For a list that belongs to an entity, its data comes first: ' +
        `${START_PAGES}(issue, (issue, after = null) => issue.comments({ first: 10, after }), next).`);
      return undefined;
    }
    const shape = (fn: Ast.ArrowFunction | Ast.FunctionExpression, what: string): boolean => {
      const flags = fn.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword) || (fn as Ast.FunctionExpression).asteriskToken;
      const rest = fn.parameters.find((parameter) => parameter.dotDotDotToken);
      if (!flags && !rest && fn.parameters.length <= 2) return true;
      this.rejectedPages.add(keyOf(fn));
      this.report('error', codes.pagesShape, rest ?? fn,
        `The ${what} of ${START_PAGES}() must be a plain function of at most two parameters, (query, after) for the page and ` +
        '(page, after) for the next parameter, without rest parameters, async or function*: it runs while rendering, once per page.');
      return false;
    };
    if (!shape(page, 'page function') || !shape(next, 'second function')) return undefined;
    // A source that may be missing has no first page to read: it is narrowed first, where a hook may still run.
    if (source && this.nullishPart(this.typeAt(source))) {
      this.rejectedPages.add(keyOf(page)).add(keyOf(next));
      const text = this.text(source);
      const type = this.withoutNullish(this.typeAt(source));
      const typeName = this.checker.typeToString(type);
      const prop = /^[A-Z]\w*$/.test(typeName) ? `${typeName[0]!.toLowerCase()}${typeName.slice(1)}` : 'item';
      this.report('error', codes.pagesSourceNullable, source,
        `"${text}" may be ${this.nullishPart(this.typeAt(source))} (its type is ${this.checker.typeToString(this.typeAt(source))}), and ${START_PAGES}() ` +
        `reads the list's first page from it and later pages by its key: while it is missing there is no list. Start the feed in a component ` +
        `rendered once it is there, {${text} && <Feed ${prop}={${text}} />}, calling ${START_PAGES}(${prop}, (${prop}, after = null) => ...) in Feed ` +
        `with the prop typed ${typeName}.`);
      return undefined;
    }

    let holder: Ast.Node = call;
    while (holder.parent && (holder.parent.kind === k.ParenthesizedExpression || holder.parent.kind === k.AsExpression ||
      holder.parent.kind === k.SatisfiesExpression || holder.parent.kind === k.NonNullExpression)) holder = holder.parent;
    const declaration = holder.parent?.kind === k.VariableDeclaration ? (holder.parent as Ast.VariableDeclaration) : undefined;
    const binding = declaration?.name.kind === k.Identifier ? `_${graphqlName((declaration.name as Ast.Identifier).text)}` : '';
    const operation = this.createOperation(call, 'query', `${binding}PagesQuery`, this.schema.queryType!);
    const nested = source ? { source, refetchFrom: this.refetchFromIn(options) } : undefined;
    this.operationMeta.get(operation)!.pages = { kind: 'pages', page, next, param: page.parameters[1], nested, stableUnder: this.stableUnderIn(options), ...(chain.previous ? { previous: true } : {}) };
    return operation;
  }

  /**
   * The second argument of `startPages()` and `definePages()`: the function itself, or an object
   * `{ next }` or `{ previous }` holding it (a list read from its end). Undefined once reported:
   * both together (TACTIQL1295), a feed pages one way for now.
   */
  private pagingOf(then: Ast.Node | undefined, entry: string): { fn: Ast.Node | undefined; previous: boolean } | undefined {
    const k = this.kind;
    if (!then || then.kind !== k.ObjectLiteralExpression) return { fn: then, previous: false };
    const properties = (then as Ast.ObjectLiteralExpression).properties;
    const named = (name: string) => properties.find((property) =>
      property.kind === k.PropertyAssignment && this.nameOfProperty((property as Ast.PropertyAssignment).name) === name) as Ast.PropertyAssignment | undefined;
    const next = named('next');
    const previous = named('previous');
    if (next && previous) {
      this.report('error', codes.pagesBothWays, then,
        `A feed pages one way for now: ${entry}() takes { next } or { previous }, not both. { previous } reads a list from its end ` +
        '(a chat, a log: it opens at the newest entries and loadPrevious() reads older ones); { next } reads it from its start. For both ' +
        'directions around an entry in the middle, start two feeds from its cursor, one with { previous } and one with { next }.',
        { recipe: 'one-direction' });
      return undefined;
    }
    const chosen = properties.length === 1 ? previous ?? next : undefined;
    // Anything else (another property, a method) is not a function the compiler sees: reported as one.
    return { fn: chosen ? this.skipOuter(chosen.initializer) : undefined, previous: !!previous && chosen === previous };
  }

  /** A `startPages()` options' `stableUnder`, as `PagesMeta` has it. */
  private stableUnderIn(options: Ast.Node | undefined): readonly string[] | 'none' | 'unknown' {
    const k = this.kind;
    if (!options) return 'none';
    if (options.kind !== k.ObjectLiteralExpression) return 'unknown';
    let found: readonly string[] | 'none' | 'unknown' = 'none';
    for (const property of (options as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) return 'unknown';
      if (property.kind === k.ShorthandPropertyAssignment && this.nameOfProperty((property as Ast.ShorthandPropertyAssignment).name) === 'stableUnder') return 'unknown';
      if (property.kind !== k.PropertyAssignment) continue;
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name === undefined) return 'unknown';
      if (name !== 'stableUnder') continue;
      const value = this.skipOuter((property as Ast.PropertyAssignment).initializer);
      if (value.kind !== k.ArrayLiteralExpression) return 'unknown';
      const fields: string[] = [];
      for (const element of (value as Ast.ArrayLiteralExpression).elements) {
        const item = this.skipOuter(element);
        if (item.kind !== k.StringLiteral && item.kind !== k.NoSubstitutionTemplateLiteral) return 'unknown';
        fields.push((item as Ast.StringLiteral).text);
      }
      found = fields;
    }
    return found;
  }

  /** The `refetchFrom` function literal of a nested feed's options object. */
  private refetchFromIn(options: Ast.Node | undefined): Ast.ArrowFunction | Ast.FunctionExpression | undefined {
    const k = this.kind;
    if (!options || options.kind !== k.ObjectLiteralExpression) return undefined;
    for (const property of (options as Ast.ObjectLiteralExpression).properties) {
      if (property.kind !== k.PropertyAssignment || this.nameOfProperty((property as Ast.PropertyAssignment).name) !== 'refetchFrom') continue;
      const value = this.skipOuter((property as Ast.PropertyAssignment).initializer);
      return this.isFunctionLiteral(value) ? (value as Ast.ArrowFunction) : undefined;
    }
    return undefined;
  }

  /** The `refetchFrom` property of a nested feed's options, when it is not a function written there (reported). */
  private refetchFromProperty(options: Ast.Node | undefined): Ast.PropertyAssignment | undefined {
    const k = this.kind;
    if (!options || options.kind !== k.ObjectLiteralExpression) return undefined;
    return (options as Ast.ObjectLiteralExpression).properties.find((property) =>
      (property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment) &&
      this.nameOfProperty((property as Ast.PropertyAssignment).name) === 'refetchFrom') as Ast.PropertyAssignment | undefined;
  }

  /**
   * The refetch path of a nested feed, built once: none for the query root itself; the
   * call's `refetchFrom`; the config's `refetch` field for the type; `node(id:)` for a type
   * that implements Node. Reported at the call when there is none.
   */
  protected nestedPath(operation: OperationIR, meta: PagesMeta): NestedPath | undefined {
    const nested = meta.nested!;
    if (nested.path !== undefined) return nested.path ?? undefined;
    nested.path = null;
    const built = this.buildNestedPath(operation, meta, nested);
    nested.path = built ?? null;
    if (built) {
      const parent = this.resolve(nested.source).targets[0]?.root.name ?? '';
      operation.feed = { path: built.path, keys: built.keys, type: built.type, via: built.via, parent };
    }
    return built;
  }

  /** An expression's text as the object of a member access (`${text}.id`): in parentheses unless a name or a member. */
  private memberBase(node: Ast.Node, text: string): string {
    const k = this.kind;
    const kind = node.kind;
    return kind === k.Identifier || kind === k.PropertyAccessExpression || kind === k.ElementAccessExpression || kind === k.ParenthesizedExpression || kind === k.ThisKeyword
      ? text
      : `(${text})`;
  }

  /** `startQuery(x)` where `x` is typed as an object of the schema (not options, not a definition). */
  private isKeyedSource(arg: Ast.Node): boolean {
    const k = this.kind;
    const node = this.skipOuter(arg);
    if (node.kind === k.SpreadElement || node.kind === k.ObjectLiteralExpression) return false;
    const carried = this.carriedAt(arg);
    return carried.length > 0 && !carried.includes(this.schema.queryType!);
  }

  /**
   * How `startQuery(todo)` reads `todo` again: its key fields become the variables of a root
   * field that takes them, the config's `refetch` field for the type or `node(id:)`, as later
   * pages of `startPages(author, ...)` are read (see `buildNestedPath`). Reported at the call
   * when there is no way. The root field is under `@include` of a variable that says every key is
   * one the server gave (not `temporaryId()`'s): with one that is not, nothing is sent.
   */
  protected keyedPath(operation: OperationIR): NestedPath | undefined {
    const meta = this.operationMeta.get(operation)!;
    const keyed = meta.keyed!;
    if (keyed.path !== undefined) return keyed.path ?? undefined;
    keyed.path = null;
    const built = this.buildKeyedPath(operation, meta.call, keyed);
    keyed.path = built ?? null;
    return built;
  }

  /** The `startQuery(todo)` calls of this module that compile (see `keyedPath`). */
  keyedQueries(): KeyedQuery[] {
    const out: KeyedQuery[] = [];
    for (const operation of this.operations) {
      const meta = this.operationMeta.get(operation);
      const path = meta?.keyed && this.keyedPath(operation);
      if (!meta?.keyed || !path) continue;
      const fn = this.functionOf(meta.call);
      out.push({
        operation,
        component: (fn && this.functionName(fn as FnNode)) ?? operation.name,
        text: this.text(meta.keyed.source),
        fragments: meta.keyed.fragments ?? [],
        keys: path.keys,
      });
    }
    return out;
  }

  private buildKeyedPath(operation: OperationIR, call: Ast.CallExpression, keyed: KeyedMeta): NestedPath | undefined {
    const { source } = keyed;
    const queryType = this.schema.queryType!;
    const text = this.text(source);
    const fn = this.functionOf(call);
    const own = (fn && this.functionName(fn as FnNode)) ?? 'this component';
    // In a list's callback, one call per item: a hook in a loop.
    if (fn && this.isArrayCallback(fn)) {
      this.report('error', codes.keyedNotHere, call,
        `${START_QUERY}(${text}) runs once per item here, in a callback of the list, and ${START_QUERY}() is a hook, which runs the same ` +
        `number of times on every render. Render each item with a component of its own and call ${START_QUERY}(${text.split('.').pop()}) in it: ` +
        `{items.map((item) => <Row key={item.id} item={item} />)}.`, { recipe: 'row-component' });
      return undefined;
    }
    const value = this.resolve(source);
    const typenames = this.carriedAt(source);
    keyed.fragments = [...new Set(value.targets.flatMap((target) => (target.root.kind === 'fragment' ? [target.root.name] : [])))];
    if (!value.targets.length) {
      if (value.why === REPORTED) return undefined;
      this.report('error', codes.keyedNotHere, source,
        `${START_QUERY}(${text}) reads "${text}" again by its key, and the compiler cannot tell where "${text}" comes from, so not which key ` +
        `to send. Pass schema data ${own} was given: a prop or parameter typed with a schema type (todo: Todo).` + (value.why ? ` (${value.why})` : ''), { recipe: 'given-object' });
      return undefined;
    }
    if (!this.canHoist(source, operation)) {
      this.report('error', codes.keyedNotHere, source,
        `"${text}" must be known where ${START_QUERY}() is called, because its key is what the query sends: pass a prop or parameter of ` +
        `${own}, or a const read from data before the call, without calling functions.`, { recipe: 'given-object' });
      return undefined;
    }
    const type = typenames.length === 1 ? typenames[0]! : this.schema.typeConditionFor(typenames);
    if (!type) {
      this.report('error', codes.keyedNotHere, source, `No GraphQL type covers ${typenames.join(' | ')}, the types "${text}" may be: ` +
        `pass one object of one type.`, { recipe: 'given-object' });
      return undefined;
    }
    const keyless = typenames.find((one) => this.host.keyless(one));
    if (keyless !== undefined) {
      this.report('error', codes.keyedNotHere, call,
        `${START_QUERY}(${text}) reads ${keyless} again by its key, and the config says ${keyless} has none (keys: { ${keyless}: null }), so ` +
        `nothing says which ${keyless} to ask for. Read what ${own} shows from "${text}" itself: it comes with the query of the component ` +
        `that renders ${own}, in the same request.`, { recipe: 'read-with-parent' });
      return undefined;
    }
    // (In parentheses unless a name or a member: `(primary ?? secondary).id`, not `primary ?? secondary.id`.)
    // Anything but a plain name is evaluated once, as the source does: the key variables read the object's binding (see `queryEdit`).
    if (this.skipOuter(source).kind !== this.kind.Identifier) keyed.once ??= this.binding('$tactiql_object');
    const sourceText = keyed.once ?? this.memberBase(source, this.hoistText(source));
    // `members`: a union's (or an interface's without the key), each of which node(id:) can ask: the keys are selected on each.
    const byKey = (name: string, via: string, members?: readonly string[]): NestedPath | undefined => {
      const field = this.schema.field(queryType, name)!;
      const keys = field.args.map((arg) => arg.name);
      const identity = this.host.identityOf(type);
      const missing = members ? [] : keys.filter((key) => !this.schema.field(type, key) && !(key === 'id' && identity.includes('id')));
      if (!keys.length || missing.length) {
        this.report('error', codes.keyedNotHere, call,
          `${START_QUERY}(${text}) reads ${type} again by its key, and ${name}(...) takes ${keys.length ? keys.join(', ') : 'no argument'}, ` +
          `${missing.length ? `which ${type} has no field for (${missing.join(', ')})` : 'so nothing says which one'}. ` +
          `Name a Query field that takes ${type}'s key fields in the config: refetch: { ${type}: '<field>' }.`, { recipe: 'config-refetch' });
        return undefined;
      }
      const args: Argument[] = field.args.map((arg) => ({
        name: arg.name,
        value: { kind: 'variable', name: this.addVariable(operation, arg.name, String(arg.type), `${sourceText}.${arg.name}`, source) },
      }));
      const key = `${name}_${shortHash(printArguments(args))}`;
      const real = keys.map((key) => `!${this.binding(IS_TEMPORARY_BINDING)}(${sourceText}.${key})`).join(' && ');
      this.guardNames.set(real, 'keyed');
      this.usesAgain = true;
      const node = { key, name, args, set: createSelectionSet(this.schema.compositeFieldType(field)!), cond: new Set([real]), note: `how ${operation.name} finds its entity` };
      operation.set.fields.set(key, node);
      let entity = node.set!;
      if (entity.type !== type) {
        let inline = entity.inline.get(type);
        if (!inline) entity.inline.set(type, (inline = createSelectionSet(type)));
        entity = inline;
      }
      for (const name of keys) {
        this.selectField(value.targets, typenames, name, source);
        for (const member of members ?? [undefined]) {
          let set = entity;
          if (member !== undefined) {
            let inline = entity.inline.get(member);
            if (!inline) entity.inline.set(member, (inline = createSelectionSet(member)));
            set = inline;
          }
          if (!set.fields.has(name)) set.fields.set(name, { key: name, name, args: [], set: undefined, cond: null, note: `how ${operation.name} finds its entity` });
        }
      }
      return { entity, path: [key], keys, type, via };
    };
    const configured = this.host.refetchFieldOf(type);
    if (configured !== undefined) {
      const problem = refetchProblem(this.schema, type, configured);
      if (problem) {
        this.report('error', codes.refetchConfig, call, `The config's refetch: { ${type}: '${configured}' } does not fit the schema: ${problem}`);
        return undefined;
      }
      return byKey(configured, `config:${configured}`);
    }
    const node = this.schema.field(queryType, 'node');
    if (node && !refetchProblem(this.schema, type, 'node') && this.schema.possibleTypes(getNamedType(node.type).name).includes(typenames[0]!)) {
      return byKey('node', 'node');
    }
    // A union (no fields of its own): node(id:) with a fragment per member, when every member can be asked so.
    if (node && this.schema.isAbstract(type) && refetchProblem(this.schema, type, 'node')) {
      const nodeType = getNamedType(node.type).name;
      const members = this.schema.possibleTypes(type);
      const problemOf = (member: string) => this.schema.possibleTypes(nodeType).includes(member)
        ? refetchProblem(this.schema, member, 'node')
        : `${member} does not implement ${nodeType}.`;
      const stuck = members.find((member) => problemOf(member) !== undefined);
      if (stuck === undefined) return byKey('node', 'node', members);
      this.report('error', codes.keyedNotHere, call,
        `${START_QUERY}(${text}) reads ${type} again by its key, through node(id:) as each of its members, and ${stuck}, one of them, cannot be ` +
        `asked so: ${problemOf(stuck)} Make ${stuck} implement ${nodeType} with an id, or read what ${own} shows from "${text}" itself: it comes ` +
        `with the query of the component that renders ${own}, in the same request.`, { recipe: 'read-with-parent' });
      return undefined;
    }
    // What the config could name (a Query field that returns the type and takes only fields of it), or nothing at all.
    const way = askedAgain(this.schema, type, undefined);
    if ('none' in way && !this.host.identityOf(type).length) {
      this.report('error', codes.keyedNotHere, call,
        `${START_QUERY}(${text}) reads ${type} again by its key, and ${type} has none: no id, and no Query field takes fields of it as ` +
        `arguments, so nothing says which ${type} to ask for. Read what ${own} shows from "${text}" itself: it comes with the query ` +
        `of the component that renders ${own}, in the same request.`, { recipe: 'read-with-parent' });
      return undefined;
    }
    const line = 'config' in way ? way.config : `refetch: { ${type}: '${graphqlName(type[0]!.toLowerCase() + type.slice(1))}' }`;
    this.report('error', codes.keyedNotHere, call,
      `${START_QUERY}(${text}) reads ${type} again by its key, and the compiler finds no way to: ${type} does not implement Node with a ` +
      `node(id:) query field, and the config names no field for it. Add one to tactiql.config.ts, ${line} ` +
      `(a Query field that returns ${type} and takes its key fields as arguments).`, { recipe: 'config-refetch' });
    return undefined;
  }

  private buildNestedPath(operation: OperationIR, meta: PagesMeta, nested: NestedMeta): NestedPath | undefined {
    const { source } = nested;
    const { call } = this.operationMeta.get(operation)!;
    const queryType = this.schema.queryType!;
    const value = this.resolve(source);
    const typenames = this.carriedAt(source);
    const text = this.text(source);
    const own = this.functionName(this.functionOf(call) as FnNode) ?? 'this function';
    if (!value.targets.length || !typenames.length) {
      if (value.why === REPORTED) return undefined;
      this.report('error', codes.pagesSource, source,
        `"${text}" is not schema data ${own} received, so ${START_PAGES}() cannot read its first page from the query it comes from. ` +
        `Pass a parameter or prop typed with a schema type (issue: Issue), data from ${START_QUERY}() in ${own}, or the query root; ` +
        `for a list of its own, leave it out: ${START_PAGES}((query, after = null) => query.field({ ..., after }), next).` +
        (value.why ? ` (${value.why})` : ''));
      return undefined;
    }
    // Its key becomes a variable of every later page: it must be known when the list starts.
    if (!this.canHoist(source, operation)) {
      this.report('error', codes.pagesSource, source,
        `"${text}" must be known where ${START_PAGES}() is called, because later pages are asked for with its key: pass a parameter ` +
        `of ${own}, or a const read from data before the call, without calling functions.`);
      return undefined;
    }
    if (value.targets.every((target) => target.root.kind === 'operation' && target.set === target.root.set && target.set.type === queryType)) {
      return { entity: operation.set, path: [], keys: [], type: queryType, via: 'root' };
    }
    const type = typenames.length === 1 ? typenames[0]! : this.schema.typeConditionFor(typenames);
    if (!type) {
      this.report('error', codes.pagesSource, source, `No GraphQL type covers ${typenames.join(' | ')}, the types "${text}" may be.`);
      return undefined;
    }
    // (In parentheses unless a name or a member: `(primary ?? secondary).id`, not `primary ?? secondary.id`.)
    const sourceText = this.memberBase(source, this.hoistText(source));
    const entityIn = (set: SelectionSet): SelectionSet => {
      if (set.type === type) return set;
      let inline = set.inline.get(type);
      if (!inline) set.inline.set(type, (inline = createSelectionSet(type)));
      return inline;
    };
    const selectKeys = (keys: readonly string[], entity: SelectionSet) => {
      for (const key of keys) {
        this.selectField(value.targets, typenames, key, source);
        if (!entity.fields.has(key)) entity.fields.set(key, { key, name: key, args: [], set: undefined, cond: null, note: `how ${operation.name} finds its entity` });
      }
    };
    /** A root field taking the entity's key fields: `node(id: $id)`, `issue(number: $number)`. */
    const byKey = (name: string, via: string): NestedPath => {
      const field = this.schema.field(queryType, name)!;
      const args: Argument[] = field.args.map((arg) => ({
        name: arg.name,
        value: { kind: 'variable', name: this.addVariable(operation, arg.name, String(arg.type), `${sourceText}.${arg.name}`, source) },
      }));
      const key = args.length ? `${name}_${shortHash(printArguments(args))}` : name;
      let node = operation.set.fields.get(key);
      if (!node) operation.set.fields.set(key, (node = { key, name, args, set: createSelectionSet(this.schema.compositeFieldType(field)!), cond: null, note: `how ${operation.name} finds its entity` }));
      const entity = entityIn(node.set!);
      const keys = field.args.map((arg) => arg.name);
      selectKeys(keys, entity);
      return { entity, path: [key], keys, type, via };
    };

    if (nested.refetchFrom) return this.refetchFromPath(operation, nested.refetchFrom, type, entityIn, selectKeys);
    const property = this.refetchFromProperty(call.arguments[3]);
    if (property) {
      this.report('error', codes.refetchFromType, property,
        `Write refetchFrom as a function in the call, refetchFrom: (query) => query.field({ ... }), so the compiler can build the query of ` +
        'later pages from it.');
      return undefined;
    }
    const configured = this.host.refetchFieldOf(type);
    if (configured !== undefined) {
      const problem = refetchProblem(this.schema, type, configured);
      if (problem) {
        this.report('error', codes.refetchConfig, call, `The config's refetch: { ${type}: '${configured}' } does not fit the schema: ${problem}`);
        return undefined;
      }
      return byKey(configured, `config:${configured}`);
    }
    const node = this.schema.field(queryType, 'node');
    if (node && !refetchProblem(this.schema, type, 'node') && this.schema.possibleTypes(getNamedType(node.type).name).includes(typenames[0]!)) {
      return byKey('node', 'node');
    }
    // No lookup by key: later pages read the entity again by the path each parent's query
    // took to it, replayed with the values that request was sent with (see `derivedRoutes`
    // in operation-link.ts, which reports TACTIQL1165 for a path it cannot replay). The entity's key
    // fields are selected on both sides: the runtime checks later pages against page one.
    const candidate = Object.values(this.schema.schema.getQueryType()!.getFields()).find((field) =>
      this.schema.possibleTypes(getNamedType(field.type).name).includes(type));
    const name = candidate?.name ?? graphqlName(type[0]!.toLowerCase() + type.slice(1));
    const args = candidate?.args.length ? `{ ${candidate.args.map((arg) => `${arg.name}: ${text}.${arg.name}`).join(', ')} }` : `{ ... }`;
    const entity = createSelectionSet(type);
    const keys = this.host.identityOf(type);
    selectKeys(keys, entity);
    operation.derived = {
      entity,
      advice: `${type} does not implement Node with a node(id:) query field, and the config names no field for it. Add one to tactiql.config.ts, ` +
        `refetch: { ${type}: '${name}' } (a Query field that returns ${type} and takes its key fields as arguments), or give the call one, ` +
        `{ refetchFrom: (query) => query.${name}(${args}) }.`,
    };
    return { entity, path: [], keys, type, via: 'path' };
  }

  /** The path `refetchFrom` returns: the entity of its type in the pages operation, with its key fields. */
  private refetchFromPath(
    operation: OperationIR,
    fn: Ast.ArrowFunction | Ast.FunctionExpression,
    type: string,
    entityIn: (set: SelectionSet) => SelectionSet,
    selectKeys: (keys: readonly string[], entity: SelectionSet) => void,
  ): NestedPath | undefined {
    const returned = this.union(this.returnsOf(fn));
    const sets = returned.targets.filter((target) => target.root === operation).map((target) => target.set);
    const set = sets.find((candidate) => this.schema.possibleTypes(candidate.type).includes(type) || candidate.type === type);
    if (!set) {
      const got = sets.length ? sets.map((candidate) => candidate.type).join(' | ') : 'nothing read from the query it is given';
      this.report('error', codes.refetchFromType, fn,
        `refetchFrom must return the ${type} the list belongs to, read from the query it is given, and returns ${got}. ` +
        `Read it by a root field: refetchFrom: (query) => query.${graphqlName(type[0]!.toLowerCase() + type.slice(1))}({ ... }).`);
      return undefined;
    }
    const entity = entityIn(set);
    const path = responsePath(operation.set, set);
    if (!path) return undefined;
    const keys = this.host.identityOf(type);
    selectKeys(keys, entity);
    return { entity, path, keys, type, via: 'refetchFrom' };
  }

  /**
   * The value an expression of a nested feed's page function has where page one is read
   * (any root but its pages operation): the page parameter at its default. Undefined for
   * any other expression; null when the default is not a constant (reported at the default).
   */
  protected pageDefault(expression: Ast.Node, root: RootIR): { value: JsLiteral } | null | undefined {
    const k = this.kind;
    const names: string[] = [];
    let node = this.skipOuter(expression);
    while (node.kind === k.PropertyAccessExpression) {
      names.unshift((node as Ast.PropertyAccessExpression).name.text);
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || (declaration.kind !== k.Parameter && declaration.kind !== k.BindingElement)) return undefined;
    let parameter: Ast.Node | undefined = declaration;
    const path: string[] = [];
    let plain = true;
    while (parameter && parameter.kind === k.BindingElement) {
      const element = parameter as Ast.BindingElement;
      if (element.parent.kind !== k.ObjectBindingPattern || element.initializer) plain = false;
      path.unshift(this.nameOfProperty((element.propertyName ?? element.name) as Ast.PropertyName) ?? '');
      parameter = element.parent.parent;
    }
    if (parameter?.kind !== k.Parameter) return undefined;
    const pages = this.pagesOf(parameter.parent);
    if (!pages || pages.role !== 0 || !pages.meta.nested || !same(pages.meta.param, parameter) || pages.operation === root) return undefined;
    if (!plain) return null;
    const initializer = (parameter as Ast.ParameterDeclaration).initializer;
    let value = initializer ? this.literalOf(initializer)?.value : undefined;
    for (const name of [...path, ...names]) {
      value = typeof value === 'object' && value !== null && !Array.isArray(value) && Object.hasOwn(value, name) ? (value as Record<string, JsLiteral>)[name] : undefined;
    }
    return value === undefined ? null : { value };
  }

  /** The page function of a nested feed an expression is in. */
  protected nestedPageAround(expression: Ast.Node): PagesMeta | undefined {
    for (let node = expression.parent; node; node = node.parent) {
      if (!this.isFunctionLiteral(node)) continue;
      const pages = this.pagesOf(node);
      if (pages?.role === 0 && pages.meta.nested) return pages.meta;
    }
    return undefined;
  }

  /** The nested feed whose `refetchFrom` a function literal is. */
  protected refetchFromOf(fn: Ast.Node): { operation: OperationIR; meta: PagesMeta } | undefined {
    const k = this.kind;
    if (!this.isFunctionLiteral(fn)) return undefined;
    let node: Ast.Node = fn;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const property = node.parent;
    if (property?.kind !== k.PropertyAssignment || this.nameOfProperty((property as Ast.PropertyAssignment).name) !== 'refetchFrom') return undefined;
    let options: Ast.Node = property.parent;
    while (options.parent && this.isWrapper(options.parent)) options = options.parent;
    const call = options.parent;
    if (call?.kind !== k.CallExpression || !(call as Ast.CallExpression).arguments.some((arg) => same(this.skipOuter(arg), this.skipOuter(options)))) return undefined;
    if (!this.collected && !this.preparing) this.prepare();
    const operation = this.operationFor(call as Ast.CallExpression);
    const meta = operation && this.operationMeta.get(operation)?.pages;
    return operation && meta?.nested && same(meta.nested.refetchFrom, fn) ? { operation, meta } : undefined;
  }

  /**
   * `export const issue = defineQuery((query, number: number) => query.issue({ number }))`:
   * the callback is the body of one query operation, named after the binding
   * (`issue_issueQuery` in `issue.ts` is `issueQuery`), and its argument is a page
   * parameter: what it computes becomes the variables, per argument. Readers anywhere in
   * the project add to it through consumer fragments, as callers of a hook do.
   */
  private definitionOperation(call: Ast.CallExpression, entry: string): OperationIR | undefined {
    const k = this.kind;
    const callback = call.arguments[0] && this.skipOuter(call.arguments[0]);
    const declaration = this.definitionBinding(call);
    const name = declaration && (declaration.name as Ast.Identifier).text;
    if (entry === DEFINE_PAGES) return this.feedDefinitionOperation(call, name, declaration);
    if (call.arguments.length < 1 || call.arguments.length > 2 || !callback || !this.isFunctionLiteral(callback)) {
      this.report('error', codes.definitionPlacement, call,
        `${DEFINE_QUERY}() takes one function written inline, (query, arg) => ..., and its options ({ stableUnder }) if any: the compiler ` +
        'builds the operation from its body and computes the variables from its argument, so it has to see the function itself.', { recipe: 'write-inline' });
      return undefined;
    }
    if (!name || !this.isModuleLevel(declaration!)) {
      this.report('error', codes.definitionPlacement, call,
        `A definition is a module-level const: export const ${name ?? 'issue'} = ${DEFINE_QUERY}((query, arg) => ...). The binding names the ` +
        'operation, and every reader in the project finds it by that name; one made inside a function, a component or a factory ' +
        'would be a new definition each time it runs. Move it to the top level of a module and pass what changes as its argument.', { recipe: 'define-top-level' });
    }
    const async = callback.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword) || (callback as Ast.FunctionExpression).asteriskToken;
    const rest = callback.parameters.find((parameter) => parameter.dotDotDotToken);
    if (async || rest || callback.parameters.length > 2) {
      this.report('error', codes.definitionShape, rest ?? callback.parameters[2] ?? callback,
        `The callback of ${DEFINE_QUERY}() takes the query and at most one argument, (query, arg) => ..., and returns synchronously. ` +
        'Pass several values as one object: (query, { owner, name }: { owner: string; name: string }) => query.repository({ owner, name }).');
    }
    const operation = this.createOperation(call, 'query', 'Query', this.schema.queryType!, undefined, name ?? this.ownerName(call));
    operation.definition = name ?? DEFINE_QUERY;
    operation.outsideRender = `the definition "${operation.definition}" runs outside components (api.preload, api.fetch, a route loader)`;
    this.operationMeta.get(operation)!.pages = { kind: 'definition', page: callback, next: undefined, param: callback.parameters[1], name };
    this.readStableUnder(operation, call.arguments[1], `${DEFINE_QUERY}()`);
    return operation;
  }

  /**
   * A query's `stableUnder`, where its definition writes it (`startQuery({ stableUnder })`,
   * `defineQuery(fn, { stableUnder })`): an array of strings written in the call, which its
   * artifact carries to every reader of the operation. A value the compiler cannot read there
   * (a variable, a spread, options passed whole) is TACTIQL1373: the declaration would be lost.
   */
  private readStableUnder(operation: OperationIR, options: Ast.Node | undefined, entry: string): void {
    const k = this.kind;
    if (!options) return;
    const node = this.skipOuter(options);
    const mayHold = (at: Ast.Node) => !!this.checker.getPropertyOfType(this.withoutNullish(this.typeAt(at)), 'stableUnder');
    const unread = (at: Ast.Node, what: string) => this.report('error', codes.stableUnderUnread, at,
      `The stableUnder of ${operation.name} is ${what}: the compiler reads it where ${entry} is written and carries it to every reader of ` +
      'the query, so it has to be an array of strings written there, { stableUnder: [\'done\'] }. Read from anywhere else it would be ' +
      'lost, and the list asked again after every mutation that returns one of its items, as any list.', { recipe: 'literal' });
    if (node.kind !== k.ObjectLiteralExpression) {
      if (mayHold(node)) unread(node, 'in options the call does not write as an object literal');
      return;
    }
    for (const property of (node as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) {
        if (mayHold((property as Ast.SpreadAssignment).expression)) unread(property, 'in a spread');
        continue;
      }
      const name = property.name && this.nameOfProperty(property.name);
      if (name === undefined) {
        unread(property, 'perhaps under a computed name');
        continue;
      }
      if (name !== 'stableUnder') continue;
      if (property.kind !== k.PropertyAssignment) {
        unread(property, property.kind === k.ShorthandPropertyAssignment ? 'a variable' : 'not a value written in the call');
        continue;
      }
      const value = this.skipOuter((property as Ast.PropertyAssignment).initializer);
      const items = value.kind === k.ArrayLiteralExpression ? (value as Ast.ArrayLiteralExpression).elements.map((element) => this.skipOuter(element)) : undefined;
      if (!items || items.some((item) => item.kind !== k.StringLiteral && item.kind !== k.NoSubstitutionTemplateLiteral)) {
        unread(value, items ? 'an array with a value that is not a string written there' : 'not an array written in the call');
        continue;
      }
      operation.stableUnder = { fields: items.map((item) => (item as Ast.StringLiteral).text), start: value.getStart(this.sourceFile), end: value.end };
    }
  }

  /**
   * `export const todoFeed = definePages((query, after = null, filter = {}) => query.todoPages({ ... }), next)`:
   * a definition read page by page. Its page function is the body of one query operation,
   * named after the binding (`todoFeedPagesQuery`), its page parameter and argument the
   * variables; readers anywhere in the project add to it, as a definition's do.
   */
  private feedDefinitionOperation(call: Ast.CallExpression, name: string | undefined, declaration: Ast.VariableDeclaration | undefined): OperationIR | undefined {
    const k = this.kind;
    const [page, then] = call.arguments.map((arg) => this.skipOuter(arg));
    const chain = this.pagingOf(then, DEFINE_PAGES);
    if (!chain) return undefined;
    const next = chain.fn;
    if (call.arguments.length !== 2 || !page || !next || !this.isFunctionLiteral(page) || !this.isFunctionLiteral(next)) {
      this.report('error', codes.definitionPlacement, call,
        `${DEFINE_PAGES}() takes two functions written inline: the page, (query, after = null, arg) => query.field({ ..., after }), ` +
        'and the parameter of the page after one, (page) => ... or null. The compiler builds the operation from the first one and ' +
        'computes its variables per page, so it has to see both.', { recipe: 'write-inline' });
      return undefined;
    }
    if (!name || !this.isModuleLevel(declaration!)) {
      this.report('error', codes.definitionPlacement, call,
        `A definition is a module-level const: export const ${name ?? 'feed'} = ${DEFINE_PAGES}((query, after = null) => ..., next). The binding ` +
        'names the operation, and every reader in the project finds it by that name; one made inside a function, a component or a ' +
        'factory would be a new definition each time it runs. Move it to the top level of a module and pass what changes as its argument.',
        { recipe: 'define-top-level' });
    }
    const shape = (fn: Ast.ArrowFunction | Ast.FunctionExpression, max: number, what: string): boolean => {
      const flags = fn.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword) || (fn as Ast.FunctionExpression).asteriskToken;
      const rest = fn.parameters.find((parameter) => parameter.dotDotDotToken);
      if (!flags && !rest && fn.parameters.length <= max) return true;
      this.rejectedPages.add(keyOf(fn));
      this.report('error', codes.definitionShape, rest ?? fn.parameters[max] ?? fn,
        `The ${what} of ${DEFINE_PAGES}() must be a plain function of at most ${max} parameters, ` +
        (max === 3 ? '(query, after, arg): the query root, the page parameter and at most one argument' : '(page, after): a page and its parameter') +
        ', without rest parameters, async or function*. Pass several values as one object: (query, after = null, { status, first }: Filter) => ....');
      return false;
    };
    if (!shape(page as Ast.ArrowFunction, 3, 'page function') || !shape(next as Ast.ArrowFunction, 2, 'second function')) return undefined;
    const pageFn = page as Ast.ArrowFunction | Ast.FunctionExpression;
    const operation = this.createOperation(call, 'query', 'PagesQuery', this.schema.queryType!, undefined, name ?? this.ownerName(call));
    operation.definition = name ?? DEFINE_PAGES;
    operation.outsideRender = `the definition "${operation.definition}" runs outside components (api.preload, api.pages, a route loader)`;
    this.operationMeta.get(operation)!.pages = {
      kind: 'definition', page: pageFn, next: next as Ast.ArrowFunction | Ast.FunctionExpression, param: pageFn.parameters[1], arg: pageFn.parameters[2], name,
      ...(chain.previous ? { previous: true } : {}),
    };
    return operation;
  }

  /** The `const` a `defineQuery()` call initializes, through parentheses and `as`. */
  private definitionBinding(call: Ast.CallExpression): Ast.VariableDeclaration | undefined {
    const k = this.kind;
    let holder: Ast.Node = call;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    const declaration = holder.parent;
    if (declaration?.kind !== k.VariableDeclaration) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    return variable.name.kind === k.Identifier && this.isConstName(variable.name) ? variable : undefined;
  }

  /** Whether a variable is declared at the top level of its module. */
  protected isModuleLevel(declaration: Ast.VariableDeclaration): boolean {
    const statement = declaration.parent?.parent;
    return statement?.kind === this.kind.VariableStatement && statement.parent?.kind === this.kind.SourceFile;
  }

  /** `api.query(callback)` on what `connect(client)` returned. */
  private isAdhocCall(call: Ast.CallExpression): boolean {
    const member = this.calleeMember(this.skipOuter(call.expression));
    return member?.name === 'query' && this.facts.isApi(this.typeAt(member.receiver));
  }

  /**
   * `api.query((query) => ...)`: an operation of its own, like a mutation call site.
   * Named after the binding it is assigned to, like a feed; the values the callback
   * captures are computed when the call runs.
   */
  private adhocOperation(call: Ast.CallExpression): OperationIR | undefined {
    const k = this.kind;
    const callback = call.arguments[0] && this.skipOuter(call.arguments[0]);
    if (!callback || !this.isFunctionLiteral(callback)) {
      this.report('error', codes.adhocCallback, call,
        'api.query() takes a function written inline, (query) => query.field(...): the call is compiled into an operation ' +
        'of its own, built from what the function reads.', { recipe: 'write-inline' });
      return undefined;
    }
    const async = callback.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword) || (callback as Ast.FunctionExpression).asteriskToken;
    if (async || callback.parameters.length > 1) {
      this.report('error', codes.adhocCallback, callback.parameters[1] ?? callback,
        'The function of api.query() takes the query root only and returns synchronously what it reads: (query) => query.todos({ limit }). ' +
        'Values it needs are captured from around the call, where they are evaluated when the call runs.', { recipe: 'query-root-only' });
    }
    let holder: Ast.Node = call;
    while (holder.parent && (this.isWrapper(holder.parent) || holder.parent.kind === k.AwaitExpression)) holder = holder.parent;
    const declaration = holder.parent?.kind === k.VariableDeclaration ? (holder.parent as Ast.VariableDeclaration) : undefined;
    const binding = declaration?.name.kind === k.Identifier ? `_${graphqlName((declaration.name as Ast.Identifier).text)}` : '';
    const operation = this.createOperation(call, 'query', `${binding}Query`, this.schema.queryType!);
    operation.outsideRender = 'api.query() computes its variables when it is called, outside rendering';
    this.operationMeta.get(operation)!.pages = { kind: 'adhoc', page: callback, next: undefined, param: undefined };
    return operation;
  }

  /**
   * The callback of the definition an expression names: a `const` initialized with
   * `defineQuery(...)`, by its name, through imports and namespace imports, or the call
   * itself. Undefined for anything else (a parameter, a property of an object).
   */
  definitionOf(expression: Ast.Node): (Ast.ArrowFunction | Ast.FunctionExpression) | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    let call: Ast.Node | undefined;
    if (node.kind === k.CallExpression) call = node;
    else {
      const name = node.kind === k.Identifier ? node : node.kind === k.PropertyAccessExpression ? (node as Ast.PropertyAccessExpression).name : undefined;
      const declaration = name && this.declarationOf(name);
      if (!declaration || declaration.kind !== k.VariableDeclaration) return undefined;
      const variable = declaration as Ast.VariableDeclaration;
      if (variable.name.kind !== k.Identifier || !this.isConstName(variable.name) || !variable.initializer) return undefined;
      call = this.skipOuter(variable.initializer);
    }
    const entry = call.kind === k.CallExpression ? this.generatedEntry(call as Ast.CallExpression) : undefined;
    if (entry !== DEFINE_QUERY && entry !== DEFINE_PAGES) return undefined;
    const callback = (call as Ast.CallExpression).arguments[0];
    const fn = callback && this.skipOuter(callback);
    return fn && this.isFunctionLiteral(fn) ? fn : undefined;
  }

  /**
   * How a call runs a definition: `startQuery(def, ...)`, or `preload`, `fetch` or
   * `watch` of what `connect(client)` returned. Undefined for any other call.
   */
  definitionUse(call: Ast.CallExpression): DefinitionUse | undefined {
    const key = keyOf(call);
    const known = this.definitionUses.get(key);
    if (known !== undefined) return known ?? undefined;
    const use = this.definitionUseUncached(call);
    this.definitionUses.set(key, use ?? null);
    return use;
  }

  private definitionUseUncached(call: Ast.CallExpression): DefinitionUse | undefined {
    const k = this.kind;
    const arg = call.arguments[0];
    if (!arg || arg.kind === k.SpreadElement || this.skipOuter(arg).kind === k.ObjectLiteralExpression) return undefined;
    const callee = this.skipOuter(call.expression);
    let kind: DefinitionUse['kind'] | undefined;
    const member = this.calleeMember(callee);
    if (member && (member.name === 'preload' || member.name === 'fetch' || member.name === 'watch' || member.name === LIVE || member.name === 'pages')) {
      if (this.facts.isApi(this.typeAt(member.receiver))) kind = member.name === 'pages' ? 'iterate' : member.name === LIVE ? 'live' : member.name;
    } else if (callee.kind === k.Identifier || member) {
      // The generated module's entry first: the type of the argument of every other call is a round trip to the checker for nothing.
      const entry = this.generatedEntry(call);
      if ((entry === START_QUERY || entry === START_PAGES) && this.facts.isDefinition(this.typeAt(arg))) kind = entry === START_QUERY ? 'start' : 'pages';
    }
    return kind && { kind, arg, fn: this.definitionOf(arg), feed: this.facts.isFeedDefinition(this.typeAt(arg)) };
  }

  /**
   * The feed definitions this module starts with a `stableUnder` (`startPages(todoFeed, { stableUnder: ['status'] })`),
   * by the definition's module and name: the option is the start's, and the operation is the definition's module's.
   */
  readonly stableStarts: { readonly file: string; readonly definition: string; readonly fields: readonly string[] }[] = [];

  private noteStableStarts(calls: readonly CallLike[]): void {
    for (const call of calls) {
      if (call.kind !== this.kind.CallExpression) continue;
      const use = this.definitionUse(call as Ast.CallExpression);
      if (use?.kind !== 'pages' || !use.feed || !use.fn) continue;
      let holder: Ast.Node = use.fn;
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const binding = holder.parent?.kind === this.kind.CallExpression ? this.definitionBinding(holder.parent as Ast.CallExpression) : undefined;
      if (binding?.name.kind !== this.kind.Identifier) continue;
      // `startPages(def, options)`, or `startPages(def, arg, options)` where the page function takes an argument.
      const fields = this.stableUnderIn((call as Ast.CallExpression).arguments.map((each) => this.skipOuter(each))[use.fn.parameters.length > 2 ? 2 : 1]);
      if (Array.isArray(fields)) this.stableStarts.push({ file: use.fn.getSourceFile().fileName, definition: (binding.name as Ast.Identifier).text, fields });
    }
  }

  /**
   * A definition is run by its name: the compiler links what each reader reads into its
   * operation, so it has to know which definition a call runs. A preload reads nothing,
   * so any definition will do there. A watch listener is read like a callback written
   * where the data is: inline.
   */
  protected checkDefinitionUses(calls: readonly CallLike[]): void {
    this.noteStableStarts(calls);
    const k = this.kind;
    for (const call of calls) {
      if (call.kind !== k.CallExpression) continue;
      this.checkStream(call as Ast.CallExpression);
      this.checkConnect(call as Ast.CallExpression);
      const use = this.definitionUse(call as Ast.CallExpression);
      if (!use) continue;
      const entry = this.useEntry(use);
      if (this.mismatchedUse(use)) {
        const text = this.text(use.arg);
        this.report('error', codes.feedDefinitionUse, call,
          use.feed
            ? `"${text}" is a feed definition (${DEFINE_PAGES}()), read page by page, and ${entry} runs a definition for one result. ` +
              `Read its pages: ${START_PAGES}(${text}, arg) in a component, for await (const page of api.pages(${text}, arg)) elsewhere, ` +
              `api.preload(${text}, arg) for its first page.`
            : `"${text}" is a definition of one result (${DEFINE_QUERY}()), and ${entry} reads a feed definition page by page. Run it with ` +
              `${use.kind === 'pages' ? `${START_QUERY}(${text}, arg)` : `api.fetch(${text}, arg)`}, or define the list with ` +
              `${DEFINE_PAGES}((query, after = null) => query.field({ ..., after }), next).`,
          { recipe: use.kind === 'fetch' || use.kind === 'watch' || use.kind === 'iterate' ? 'pages-loop' : 'start-pages' });
        continue;
      }
      if (!use.fn && !(use.kind === 'preload' && this.facts.isDefinition(this.typeAt(use.arg)))) {
        const define = use.feed ? `${DEFINE_PAGES}(...)` : `${DEFINE_QUERY}(...)`;
        const name = use.feed ? 'feed' : 'todo';
        this.report('error', codes.notADefinition, use.arg,
          `${entry} runs a definition, and the compiler cannot tell which one "${this.text(use.arg)}" is, so what is read from its result ` +
          `would not be fetched. Pass a definition by its name, as it is declared or imported: export const ${name} = ${define}, ` +
          `then ${entry.slice(0, -1)}${name}, ${use.feed ? 'arg' : 'id'}).`);
        continue;
      }
      if (use.kind === 'live') this.checkLive(call as Ast.CallExpression, use);
      if (use.kind !== 'watch') continue;
      const args = (call as Ast.CallExpression).arguments;
      const listener = args[args.length - 1];
      if (args.length >= 2 && listener && !this.isFunctionLiteral(this.skipOuter(listener))) {
        this.report('error', codes.watchListener, listener,
          `Write the listener of api.watch() inline, (state) => ..., so the compiler sees what it reads from state.data and fetches it.`);
      }
    }
  }

  /**
   * A subscription of `connect(client)` is read with `for await`, directly or through a
   * const: what the loop variable reads is selected. Iterated any other way (`.next()`,
   * passed on, returned), the events' fields could not be followed.
   */
  private checkStream(call: Ast.CallExpression): void {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind !== k.PropertyAccessExpression && callee.kind !== k.ElementAccessExpression) return;
    if (!this.facts.isStream(this.typeAt((callee as Ast.PropertyAccessExpression).expression))) return;
    const outer = (node: Ast.Node) => {
      while (node.parent && this.isWrapper(node.parent)) node = node.parent;
      return node;
    };
    const iterated = (node: Ast.Node) =>
      node.parent?.kind === k.ForOfStatement && !!(node.parent as Ast.ForOfStatement).awaitModifier && same((node.parent as Ast.ForOfStatement).expression, node);
    const node = outer(call);
    if (iterated(node)) return;
    const declaration = node.parent;
    let ok = false;
    if (declaration?.kind === k.VariableDeclaration && same((declaration as Ast.VariableDeclaration).initializer, node) && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
      const name = (declaration as Ast.VariableDeclaration).name;
      ok = true;
      const visit = (child: Ast.Node): void => {
        if (!ok) return;
        if (child.kind === k.Identifier && !same(child, name) && same(this.declarationOf(child), declaration)) ok = iterated(outer(child));
        child.forEachChild(visit);
      };
      (this.functionOf(call) ?? this.sourceFile).forEachChild(visit);
    }
    if (ok) return;
    this.report('error', codes.streamUse, call,
      `Read the events of ${this.text(call.expression)}() with for await (const event of ...) { ... }: what the loop reads from each ` +
      'event is selected. Iterated another way (next(), passed on or returned), the compiler cannot follow the events, and their ' +
      'fields would not be fetched. Breaking out of the loop unsubscribes.');
  }

  /** How a definition use is written, for messages: `startQuery()`, `startPages()`, `api.fetch()`. */
  private useEntry(use: DefinitionUse): string {
    return use.kind === 'start' ? `${START_QUERY}()` : use.kind === 'pages' ? `${START_PAGES}()` : use.kind === 'iterate' ? 'api.pages()' : `api.${use.kind}()`;
  }

  /**
   * A feed definition run for one result (`startQuery`, `api.fetch`, `api.watch`), or a
   * definition of one result read page by page (`startPages`, `api.pages`): reported (TACTIQL1150).
   */
  protected mismatchedUse(use: DefinitionUse): boolean {
    if (use.kind === 'preload' || use.kind === 'live') return false;
    return use.feed !== (use.kind === 'pages' || use.kind === 'iterate');
  }

  /** Whether a function is the callback of a `defineQuery()` call, in any module. */
  protected isDefinitionCallback(fn: FnNode): boolean {
    if (!this.isFunctionLiteral(fn)) return false;
    let node: Ast.Node = fn;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const call = node.parent;
    if (call?.kind !== this.kind.CallExpression || !same((call as Ast.CallExpression).arguments[0], node)) return false;
    const entry = this.generatedEntry(call as Ast.CallExpression);
    return entry === DEFINE_QUERY || entry === DEFINE_PAGES;
  }

  /** The `api.watch(def, arg, listener)` call a function literal is the listener of. */
  protected watchOf(fn: Ast.Node): { call: Ast.CallExpression; use: DefinitionUse } | undefined {
    if (!this.isFunctionLiteral(fn)) return undefined;
    let node: Ast.Node = fn;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const call = node.parent;
    if (call?.kind !== this.kind.CallExpression) return undefined;
    const args = (call as Ast.CallExpression).arguments;
    if (!same(args[args.length - 1], node) || args.length < 2) return undefined;
    const use = this.definitionUse(call as Ast.CallExpression);
    return use?.kind === 'watch' ? { call: call as Ast.CallExpression, use } : undefined;
  }

  /** The `startPages()` operation a function is the page function (0) or second function (1) of. */
  protected pagesOf(fn: Ast.Node): { operation: OperationIR; meta: PagesMeta; role: 0 | 1 } | undefined {
    if (!this.isFunctionLiteral(fn)) return undefined;
    let node: Ast.Node = fn;
    const outward = () => {
      while (node.parent && (node.parent.kind === this.kind.ParenthesizedExpression || node.parent.kind === this.kind.AsExpression ||
        node.parent.kind === this.kind.SatisfiesExpression)) node = node.parent;
    };
    outward();
    // `{ next: fn }` or `{ previous: fn }`: the object is the argument.
    if (node.parent?.kind === this.kind.PropertyAssignment && node.parent.parent?.kind === this.kind.ObjectLiteralExpression) {
      node = node.parent.parent;
      outward();
    }
    const call = node.parent;
    if (!call || call.kind !== this.kind.CallExpression || !(call as Ast.CallExpression).arguments.some((arg) => same(arg, node))) return undefined;
    // Operations get their names in source order, whichever module asks first.
    if (!this.collected && !this.preparing) this.prepare();
    const operation = this.operationFor(call as Ast.CallExpression);
    const meta = operation && this.operationMeta.get(operation)?.pages;
    if (!operation || !meta) return undefined;
    if (same(meta.page, fn)) return { operation, meta, role: 0 };
    return same(meta.next, fn) ? { operation, meta, role: 1 } : undefined;
  }

  /**
   * A mutation or subscription: one operation per call site, selecting the one root
   * field that is called. Its arguments stay where they are written and become
   * variables; fields read from the result are added below the root field.
   */
  private executorOperation(call: Ast.CallExpression, executorCall: ExecutorCall): OperationIR {
    const { kind, field } = executorCall;
    const rootType = (kind === 'mutation' ? this.schema.mutationType : this.schema.subscriptionType)!;
    const suffix = `_${graphqlName(field.name)}${kind === 'mutation' ? 'Mutation' : 'Subscription'}`;
    const childType = this.schema.compositeFieldType(field);
    const executor: ExecutorMeta = {
      ...executorCall,
      args: field.args.length ? call.arguments[0] : undefined,
      passthrough: undefined,
      target: childType ? createSelectionSet(childType) : undefined,
    };
    const operation = this.createOperation(call, kind, suffix, rootType, executor);
    operation.outsideRender = `a ${kind} is sent where it is called, which may be outside rendering (an event handler)`;
    if (kind === 'mutation') this.checkPromiseMember(call);
    const spread = call.arguments.find((arg) => arg.kind === this.kind.SpreadElement);
    if (spread) {
      // The compiled call puts the artifact first and the variables in their own
      // position; a spread hides which of its values goes where.
      executor.args = undefined;
      this.report('error', codes.executorSpread, spread,
        `Pass the arguments of ${field.name}() one by one instead of spreading "${this.text(spread)}": ` +
        `${field.name}(${field.args.length ? 'args, ' : ''}${kind === 'subscription' ? 'reducer, ' : ''}options), ` +
        'leaving out what you do not need, so the compiler can see the arguments object and the options.',
        { recipe: 'spread' });
    }

    let args: readonly Argument[] = [];
    const value = executor.args && this.skipOuter(executor.args);
    // Declared all the same, so the only error is the one above.
    if (spread) args = this.passthroughArguments(field, operation, executor, spread);
    else if (value && !(value.kind === this.kind.Identifier && (value as Ast.Identifier).text === 'undefined')) {
      if (this.isArgumentsLiteral(value)) {
        const printed = this.fieldArguments(field, call, operation);
        if (printed !== undefined) args = printed;
      } else {
        args = this.passthroughArguments(field, operation, executor, value);
      }
    }
    // A value that turns out `undefined` is left out of the variables; the variable
    // then needs the argument's default, or the server rejects a required one.
    for (const arg of args) {
      const fallback = arg.value.kind === 'variable' && printDefault(field.args.find((candidate) => candidate.name === arg.name)!);
      const variable = fallback && operation.variables.find((candidate) => candidate.name === (arg.value as { name: string }).name);
      if (variable) variable.default = fallback;
    }
    // The only root field, so it needs no alias: the runtime returns `data[field]`.
    operation.set.fields.set(field.name, { key: field.name, name: field.name, args, set: executor.target, cond: null });
    if (kind === 'subscription' && !spread) {
      this.findReducer(call, executor);
      // `insert` and `remove`: each event's object goes into a list, or out of the lists, asking nothing.
      const options = call.arguments[(field.args.length ? 1 : 0) + (executor.reducer ? 1 : 0)];
      const host = this.optimisticHost();
      const read = options ? readOptions(host, options, `${field.name}()`) : {};
      if (read.insert || read.remove) {
        operation.changesLists = true;
        const refetch = refetchOption(host, options);
        if (refetch.kind !== 'none') operation.eventRefetch = refetch;
        const entities: NonNullable<OperationIR['entities']> = {};
        const { removed, fromFeed, feeds } = listOptions(this.listOptionsHost(host, operation), field, { insert: read.insert, remove: read.remove }, entities, true);
        if (removed.length) operation.removeCall = removed;
        if (fromFeed.length) operation.removeFromFeed = fromFeed;
        if (feeds.length) operation.removeFeeds = feeds;
        if (Object.keys(entities).length) operation.entities = entities;
      }
    }
    if (kind === 'mutation' && !spread && this.mutationCallShape(call, field)) {
      const host = this.optimisticHost();
      const options = call.arguments[field.args.length ? 1 : 0];
      const read = readOptions(host, options, `${field.name}()`);
      // `optimistic: undefined`, `patch: undefined`: given as nothing, which is not given.
      for (const option of ['optimistic', 'patch'] as const) {
        const value = read[option];
        if (value && !alternatives(host, value).nodes.length) delete read[option];
      }
      // A mutation that returns no object has one typed patch: its optimistic value or `patch`, not both. Both
      // given is both written as objects for sure: one that may be nothing (`c ? { ... } : undefined`) is not.
      const given = (value: Ast.Node | undefined) => {
        if (!value) return false;
        const { nodes, empty } = alternatives(host, value);
        return !empty && nodes.every((node) => this.skipOuter(node).kind !== this.kind.Identifier);
      };
      if (given(read.optimistic) && given(read.patch) && !this.schema.compositeFieldType(field)) {
        this.report('error', codes.optimisticPatch, read.patch!,
          `${field.name}() returns ${String(field.type)}, so its optimistic value and patch are the same thing: a typed patch of ` +
          'the objects it changes. Keep patch (it says what it is next to any mutation) and move the objects of optimistic into ' +
          "it: { patch: [{ __typename: 'Todo', id: todo.id, done: true }, ...] }.", { recipe: 'both' });
      } else if (read.optimistic) {
        // A mutation that returns a scalar selects nothing for its optimistic value: what it writes is said here.
        const writes: Record<string, string[]> = {};
        operation.optimistic = optimisticShape(this.listOptionsHost(host, operation), field, read.optimistic, executor.target, writes);
        if (operation.optimistic && Object.keys(writes).length) operation.optimisticWrites = writes;
      }
      if (read.patch) {
        const writes: Record<string, string[]> = {};
        operation.patch = patchShape(host, field, read.patch, writes);
        if (operation.patch) operation.patchWrites = writes;
      }
      // An optimistic value or patch it refused (an error says why): what it writes is not known (`tactiql impact`).
      for (const option of ['optimistic', 'patch'] as const) {
        const node = read[option];
        if (node && !operation[option]) (operation.writesNotKnown ??= []).push({ option, start: node.getStart(this.sourceFile), end: node.end });
      }
      const refetch = refetchOption(host, options);
      if (refetch.kind !== 'none') operation.refetch = refetch;
      if (read.insert) operation.insertCall = true;
      if (read.insert || read.remove) operation.changesLists = true;
      const entities: NonNullable<OperationIR['entities']> = {};
      const { removed, fromFeed, feeds } = listOptions(this.listOptionsHost(host, operation), field, read, entities, undefined, executor.target);
      if (removed.length) operation.removeCall = removed;
      if (fromFeed.length) operation.removeFromFeed = fromFeed;
      if (feeds.length) operation.removeFeeds = feeds;
      if (Object.keys(entities).length) operation.entities = entities;
    }
    return operation;
  }

  /**
   * A mutation call has its arguments object (when the field takes arguments) and then its
   * options: `addTodo({ text }, { optimistic })`, `clearCompleted({ optimistic })`. Reports a
   * call with more than that, options written where the arguments go, or an option the runtime
   * does not have, each with where it goes instead; false when the options cannot be read.
   */
  private mutationCallShape(call: Ast.CallExpression, field: GraphQLField<unknown, unknown>): boolean {
    const k = this.kind;
    const takes = field.args.length > 0;
    const name = `${field.name}()`;
    const argumentList = field.args.map((arg) => arg.name).join(', ');
    const literalKeys = (node: Ast.Node | undefined): string[] | undefined => {
      const value = node && this.skipOuter(node);
      if (!value || value.kind !== k.ObjectLiteralExpression) return undefined;
      const keys: string[] = [];
      for (const property of (value as Ast.ObjectLiteralExpression).properties) {
        const key = property.kind === k.SpreadAssignment ? undefined : this.nameOfProperty((property as Ast.PropertyAssignment).name);
        if (key === undefined) return undefined;
        keys.push(key);
      }
      return keys;
    };
    const extra = call.arguments[takes ? 2 : 1];
    if (extra) {
      const first = literalKeys(call.arguments[0]);
      this.report('error', codes.executorSpread, takes ? extra : call.arguments[0]!,
        takes
          ? `${name} takes its arguments object and its options, ${field.name}({ ${argumentList} }, { optimistic }), not ` +
              `${call.arguments.length} values: "${this.text(extra)}" is not read. Put what it holds in the arguments or the options.`
          : `${name} takes no arguments: its options are its only argument, ${field.name}({ optimistic: ... }), not ` +
              `${field.name}(${this.text(call.arguments[0]!)}, { ... })${first && !first.length ? ' (an empty arguments object first)' : ''}: ` +
              'the runtime would read the first value as the options, and the compiler reads the options where the runtime does.',
        { recipe: takes ? 'arity' : 'none' });
      return false;
    }
    const options = call.arguments[takes ? 1 : 0];
    if (takes && !options) {
      // `addTodo({ optimistic })`: options written where the arguments go.
      const keys = literalKeys(call.arguments[0]);
      const misplaced = keys?.filter((key) => (MUTATION_OPTIONS as readonly string[]).includes(key) && !field.args.some((arg) => arg.name === key));
      if (misplaced?.length) {
        this.report('error', codes.executorSpread, call.arguments[0]!,
          `${name} takes its arguments first and its options second, ${field.name}({ ${argumentList} }, { ${misplaced.join(', ')} }): ` +
            `${listed(misplaced.map((key) => `"${key}"`), 'and')} written in the arguments ${misplaced.length > 1 ? 'are not arguments' : 'is not an argument'} ` +
            `of ${field.name}, so ${misplaced.length > 1 ? 'they do' : 'it does'} nothing there.`,
          { recipe: 'order' });
        return false;
      }
    }
    const keys = literalKeys(options);
    const unknown = keys?.filter((key) => !(MUTATION_OPTIONS as readonly string[]).includes(key)) ?? [];
    if (unknown.length) {
      // A misspelled option (`optimistc`), or arguments given to a mutation that has none.
      const meant = unknown.flatMap((key) => {
        const options = nearestNames(key, MUTATION_OPTIONS);
        return options.length ? [`${key} for ${listed(options, 'or')}`] : [];
      });
      const asArguments = !takes && !meant.length;
      this.report('error', codes.executorSpread, options!,
        `${listed(unknown.map((key) => `"${key}"`), 'and')} ${unknown.length > 1 ? 'are not options' : 'is not an option'} of ${name}` +
          (meant.length ? ` (${listed(meant, 'and')}?)` : '') +
          `: its options are ${listed([...MUTATION_OPTIONS], 'and')}, and the runtime ignores anything else` +
          (asArguments ? `. ${field.name} takes no arguments, so "${this.text(options!)}" is read as its options.` : '.'),
        { recipe: asArguments ? 'none' : 'option' });
      return false;
    }
    return true;
  }

  /** What `startPages()` returns (`Pages<...>`), also when it may be null or undefined. */
  protected isFeedType(type: Sync.Type, names: readonly string[] = ['Pages', 'PreviousPages', 'LiveFeed', 'LivePreviousFeed']): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const present = members.filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined)));
    // What `startPages()` returned, or a live feed (`api.live(feedDefinition, arg)`).
    return present.length > 0 && present.every((member) => names.includes(member.getSymbol()?.name ?? ''));
  }

  /** What `remove:` and `insert:` in the options of a mutation call are read with (see `listOptions`). */
  private listOptionsHost(host: OptimisticHost, operation: OperationIR): ListOptionsHost {
    return {
      ...host,
      typeAt: (node) => this.typeAt(node),
      direct: (type) => this.facts.direct(type),
      carried: (type) => this.facts.carried(type),
      isFeed: (type) => this.isFeedType(type),
      isPreviousFeed: (type) => this.isFeedType(type, ['PreviousPages', 'LivePreviousFeed']),
      constantArgument: (node, type) => this.literalArgument(node, type),
      responseKey: (name, args) => (args.length ? `${name}_${shortHash(printArguments(args))}` : name),
      start: (node) => node.getStart(this.sourceFile),
      edit: (start, end, text) => void this.edits.push({ start, end, text }),
      notRead: (access) => void this.notReads.add(keyOf(access)),
      place: (node) => void this.placeOptions.add(keyOf(this.skipOuter(node))),
      readsKeys: (node) => void this.keyReads.push(node),
      keyOfRead: (access, emit) => void this.keyedReads.push({ access, emit }),
      firstCall: (node) => this.firstCall(node),
      feedOrigin: (node) => lazyValue(() => this.feedOriginOf(node)),
      listLocal: (node) => this.listLocal(node),
      definitionLists: (node) => {
        // Data of a definition (or of a function returning its own query's data), whole: the
        // consumer fragments readers read it through, spread where it lands in the operation.
        if (!this.handedOut(node, 0)) return undefined;
        const targets = this.resolve(node).targets;
        const lists: { file: string; spread: string }[] = [];
        for (const target of targets) {
          const root = target.root;
          const origin = root.kind === 'fragment' ? this.consumerOrigins.get(root as FragmentIR) : undefined;
          if (origin === undefined || target.set !== root.set) return undefined;
          lists.push({ file: origin, spread: `${root.file}#${root.name}` });
        }
        return lists.length ? lists : undefined;
      },
      insertCheck: (check) => void (operation.inserts ??= []).push(check),
      removeCheck: (check) => void (operation.removeLists ??= []).push(check),
      valueCheck: (check) => void (operation.values ??= []).push(check),
      dataSources: (node) => framed(() => this.resolve(node).targets.flatMap((target) => {
        // A nested feed read again by the path: later pages select the entity's set, not the root's.
        const derived = target.root.kind === 'operation' ? target.root.derived : undefined;
        const path = responsePath(derived?.entity ?? target.root.set, target.set);
        return path ? [{ root: target.root, path }] : [];
      })),
    };
  }

  /**
   * Whether an expression is a value as `startQuery()` or `api.live()` handed it out, so the
   * runtime finds it by identity where it shows: the call, a member of what it returned
   * (`data.inbox`, `conversation.data.value`), through `const`s; not a copy the code made
   * (`timeline.filter(...)`, `list ?? []`), whose identity no query has.
   */
  private handedOut(expression: Ast.Node, depth: number): boolean {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (depth > 8) return false;
    if (node.kind === k.PropertyAccessExpression) return this.handedOut((node as Ast.PropertyAccessExpression).expression, depth + 1);
    if (node.kind === k.CallExpression) return !!this.definitionUse(node as Ast.CallExpression);
    if (node.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration) return false;
    const variable = declaration as Ast.VariableDeclaration;
    if (!this.isConstName(variable.name) || variable.name.kind !== k.Identifier || !variable.initializer) return false;
    // `api.live(definition, arg)` at module level: what it hands out is in its signals.
    return this.handedOut(variable.initializer, depth + 1);
  }

  /**
   * A name at `insert.into` or `remove.from` that holds query data (see `ListOptionsHost.listLocal`):
   * the read a `const` of this module's code was assigned, without a `??` fallback, and the
   * member a destructuring took of it (`nodes` of `const { nodes } = issue.labels(...) ?? {}`);
   * or why a `let`, a `var` or a parameter is no list the compiler can follow, naming its
   * declaration. Followed as every read is (`resolve`).
   */
  private listLocal(expression: Ast.Node): ReturnType<ListOptionsHost['listLocal']> {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind !== k.Identifier) return undefined;
    const name = (node as Ast.Identifier).text;
    const declaration = this.declarationOf(node);
    // Its own code's: a declaration in this module, in a function (query data is read in one).
    if (!declaration || declaration.getSourceFile().fileName !== this.file || !this.functionOf(declaration)) return undefined;
    const data = this.facts.carried(this.typeAt(node)).some((type) => this.schema.type(type) && isCompositeType(this.schema.type(type)));
    if (!data) return undefined;
    const write = (read: string) => `Write the read at the option itself (${read}), or declare "${name}" with const, assigned the list's read once.`;
    if (declaration.kind === k.Parameter) {
      return { refused: `"${name}" is a parameter (line ${this.lineOf(declaration)}, "${this.codeLine(declaration)}"): which list it is depends on each caller. Write the list's read at the option itself, in the function that reads it (like into: issue.labels({ first: 10 })?.nodes).` };
    }
    let variable: Ast.VariableDeclaration | undefined;
    let member: string | undefined;
    if (declaration.kind === k.VariableDeclaration) variable = declaration as Ast.VariableDeclaration;
    else if (declaration.kind === k.BindingElement && declaration.parent?.kind === k.ObjectBindingPattern && declaration.parent.parent?.kind === k.VariableDeclaration) {
      const element = declaration as Ast.BindingElement;
      if (element.dotDotDotToken) return undefined;
      variable = declaration.parent.parent as Ast.VariableDeclaration;
      member = this.nameOfProperty(element.propertyName ?? element.name);
      if (member === undefined) return undefined;
    } else return undefined;
    if (!variable.initializer) return undefined;
    const initializer = this.skipOuter(variable.initializer);
    const binary = initializer.kind === k.BinaryExpression ? initializer as Ast.BinaryExpression : undefined;
    const read = binary && binary.operatorToken.kind === k.QuestionQuestionToken ? this.skipOuter(binary.left) : initializer;
    if (!this.isConstName(declaration.kind === k.BindingElement ? (declaration as Ast.BindingElement).name as Ast.Node : variable.name)) {
      const again = this.reassigned(variable);
      const assigned = Array.isArray(again) && again.length ? `, and assigned again at line ${this.lineOf(again[0]!)}` : '';
      return { refused: `"${name}" is declared with let or var (line ${this.lineOf(variable)}, "${this.codeLine(variable.parent ?? variable)}")${assigned}: it can hold another list by the time the call runs. ${write(`into: ${this.shortText(read)}`)}` };
    }
    // Query data, as every read is followed: not a copy the code made of it.
    const found = this.resolve(node);
    if (!found.targets.length || found.why) return undefined;
    return { read, ...(member !== undefined ? { member } : {}), declaration: `line ${this.lineOf(variable)}, "${this.codeLine(variable.parent ?? variable)}"` };
  }

  /** An argument value that is a literal, or a constant the checker knows (`PAGE`, `PAGE + 1`): never a variable. */
  private literalArgument(expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const nullable = getNullableType(type) as GraphQLInputType;
    switch (node.kind) {
      case k.NullKeyword:
        return constant('null');
      case k.TrueKeyword:
        return constant('true');
      case k.FalseKeyword:
        return constant('false');
      case k.ArrayLiteralExpression: {
        if (!isListType(nullable)) return undefined;
        const items = (node as Ast.ArrayLiteralExpression).elements.map((element) => this.literalArgument(element, nullable.ofType));
        return items.every((item) => item) ? { kind: 'list', items: items as ArgValue[] } : undefined;
      }
      case k.ObjectLiteralExpression: {
        if (!isInputObjectType(nullable)) return undefined;
        const fields = nullable.getFields();
        const pairs: Argument[] = [];
        for (const property of (node as Ast.ObjectLiteralExpression).properties) {
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : undefined;
          const printed = name !== undefined && fields[name] && value ? this.literalArgument(value, fields[name].type) : undefined;
          if (!printed) return undefined;
          pairs.push({ name: name!, value: printed });
        }
        return { kind: 'object', fields: pairs };
      }
    }
    return this.constantValue(node, type) ?? this.foldedValue(node, type);
  }

  private optimisticHost(): OptimisticHost {
    return {
      kind: this.kind,
      schema: this.schema,
      keyFieldsOf: (type) => this.host.identityOf(type),
      keyless: (type) => this.host.keyless(type),
      sync: this.host.backend.sync,
      checker: this.checker,
      batch: (requests) => this.host.batch(requests),
      typesOf: (nodes) => {
        this.prefetchTypes(nodes);
        return nodes.map((node) => this.typeAt(node));
      },
      skipOuter: (node) => this.skipOuter(node),
      nameOfProperty: (name) => this.nameOfProperty(name),
      text: (node) => this.text(node),
      carriedAt: (node) => this.facts.carried(this.typeAt(node)),
      knownObject: (node) => this.knownObject(node),
      knownLiteral: (node) => this.knownLiteral(node),
      report: (code, node, message, recipe) => this.report('error', code, node, message, ...([{ recipe }] as unknown as ExtraArgs<typeof code>)),
    };
  }

  /**
   * The literal a name holds (see `OptimisticHost.knownLiteral`): a `const` of this module
   * initialized with `false`, `undefined` or an array of string literals, whose every use is a
   * property's value, so nothing changes the array.
   */
  private knownLiteral(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== node.getSourceFile().fileName) return undefined;
    const list = declaration.parent;
    if (!list || list.kind !== k.VariableDeclarationList || !((list as Ast.VariableDeclarationList).flags & this.host.backend.ast.NodeFlags.Const)) return undefined;
    const name = (declaration as Ast.VariableDeclaration).name;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    if (name.kind !== k.Identifier || !initializer) return undefined;
    const literal = this.skipOuter(initializer);
    if (literal.kind === k.FalseKeyword || (literal.kind === k.Identifier && (literal as Ast.Identifier).text === 'undefined')) return literal;
    if (literal.kind !== k.ArrayLiteralExpression) return undefined;
    const strings = (literal as Ast.ArrayLiteralExpression).elements.every((element) => {
      const item = this.skipOuter(element);
      return item.kind === k.StringLiteral || item.kind === k.NoSubstitutionTemplateLiteral;
    });
    // A property's value only (`refetch: TODOS`): nothing pushes to it or hands it on.
    const read = (use: Ast.Node) => {
      let at: Ast.Node = use;
      while (at.parent && same(this.skipOuter(at.parent), at)) at = at.parent;
      return at.parent?.kind === k.PropertyAssignment && (at.parent as Ast.PropertyAssignment).initializer === at;
    };
    return strings && this.usesOf(name as Ast.Identifier).every(read) ? literal : undefined;
  }

  /**
   * The object literal a name holds: a `const` of this module, not exported, initialized with
   * one, that the module only spreads (`{ ...options }`), so nothing changes it or hands it on.
   */
  private knownObject(node: Ast.Node): Ast.ObjectLiteralExpression | undefined {
    const k = this.kind;
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== node.getSourceFile().fileName) return undefined;
    const list = declaration.parent;
    if (!list || list.kind !== k.VariableDeclarationList || !((list as Ast.VariableDeclarationList).flags & this.host.backend.ast.NodeFlags.Const)) return undefined;
    const statement = list.parent;
    if (statement?.kind === k.VariableStatement && (statement as Ast.VariableStatement).modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) return undefined;
    const name = (declaration as Ast.VariableDeclaration).name;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    if (name.kind !== k.Identifier || !initializer) return undefined;
    const literal = this.skipOuter(initializer);
    if (literal.kind !== k.ObjectLiteralExpression) return undefined;
    const spreadOnly = this.usesOf(name as Ast.Identifier).every((use) => {
      let at: Ast.Node = use;
      while (at.parent && at.parent.kind !== k.SpreadAssignment && same(this.skipOuter(at.parent), at)) at = at.parent;
      return at.parent?.kind === k.SpreadAssignment;
    });
    return spreadOnly ? literal as Ast.ObjectLiteralExpression : undefined;
  }

  /**
   * A subscription's reducer: the argument after the field's arguments, unless it is
   * the options object. Its events and what it returns are read like any other data,
   * so the compiler has to see the function.
   */
  private findReducer(call: Ast.CallExpression, executor: ExecutorMeta): void {
    const k = this.kind;
    const arg = call.arguments[executor.field.args.length ? 1 : 0];
    if (!arg || arg.kind === k.SpreadElement) return;
    const node = this.skipOuter(arg);
    if (node.kind === k.ObjectLiteralExpression) return;
    if (!this.isFunctionLiteral(node)) {
      const { SignatureKind } = this.host.backend.sync;
      const type = this.checker.getNonNullableType(this.typeAt(node));
      if (!this.checker.getSignaturesOfType(type, SignatureKind.Call).length) return; // options
    }
    executor.reducer = arg;
    executor.reducerFn = this.functionFromExpression(node);
    if (executor.reducerFn || (!executor.target && !this.carriedAt(call).length)) return;
    this.report('error', codes.reducerNotTraceable, arg,
      `Cannot see which function "${this.text(arg)}" is, so the fields its events and its result are read with are unknown. ` +
      'Pass the reducer as a function literal, or as the name of a function declared in your code.');
  }

  /** An object literal the compiler can see each argument of. */
  private isArgumentsLiteral(node: Ast.Node): boolean {
    const k = this.kind;
    return (
      node.kind === k.ObjectLiteralExpression &&
      (node as Ast.ObjectLiteralExpression).properties.every(
        (property) => property.kind === k.PropertyAssignment || property.kind === k.ShorthandPropertyAssignment,
      )
    );
  }

  /**
   * Arguments passed as one object the compiler cannot see into (`mutation.addTodo(input)`,
   * as forms produce): every argument of the field becomes a variable of the same
   * name, read off the object once when the call runs (see `executorEdits`).
   */
  private passthroughArguments(
    field: GraphQLField<unknown, unknown>,
    operation: OperationIR,
    executor: ExecutorMeta,
    value: Ast.Node,
  ): Argument[] {
    executor.passthrough = new Map();
    const args: Argument[] = [];
    for (const arg of field.args) {
      const name = this.addVariable(operation, arg.name, String(arg.type), `(${this.text(value)}).${arg.name}`, value);
      executor.passthrough.set(operation.variables.find((variable) => variable.name === name)!, arg.name);
      args.push({ name: arg.name, value: { kind: 'variable', name } });
    }
    return args.sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  /**
   * What an executor call evaluates to: the root field's result, or for a subscription
   * with a reducer, whatever the reducer returns (the event, the previous value, or
   * other data entirely). Only where the call's type carries schema data.
   */
  protected executorResult(call: Ast.CallExpression, operation: OperationIR): Value {
    const { target, reducerFn } = this.operationMeta.get(operation)!.executor!;
    const typenames = this.carriedAt(call);
    if (!typenames.length) return EMPTY;
    let targets: readonly Target[];
    if (reducerFn && reducerFn.getSourceFile().fileName === this.file) {
      targets = this.union(this.returnsOf(reducerFn)).targets;
    } else {
      // No reducer, or one declared in another module, which can only return the
      // events (and previous values) it is given.
      targets = target ? [{ set: target, root: operation }] : [];
    }
    targets = this.compatible(targets, typenames);
    return targets.length ? { targets } : EMPTY;
  }

  /** The subscription a reducer literal is passed to: `subscription.field(args, (previous, event) => ...)`. */
  protected reducerOf(fn: FnNode): OperationIR | undefined {
    if (!this.isFunctionLiteral(fn)) return undefined;
    const k = this.kind;
    let node: Ast.Node = fn;
    while (
      node.parent &&
      (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.AsExpression ||
        node.parent.kind === k.SatisfiesExpression || node.parent.kind === k.NonNullExpression ||
        node.parent.kind === k.TypeAssertionExpression)
    ) {
      node = node.parent;
    }
    const parent = node.parent;
    if (!parent || parent.kind !== k.CallExpression) return undefined;
    const operation = this.operationFor(parent as Ast.CallExpression);
    if (operation?.operation !== 'subscription') return undefined;
    return same(this.operationMeta.get(operation)!.executor!.reducer, node) ? operation : undefined;
  }

  /**
   * A reducer passed by reference (`subscription.todoAdded(args, appendTodo)`) is called
   * with events, so its fragments are spread on the subscription's result.
   */
  protected spreadReducer(operation: OperationIR): void {
    const { call, executor } = this.operationMeta.get(operation)!;
    const fn = executor?.reducerFn;
    if (!fn || this.reducerOf(fn)) return;
    const entry = this.host.entryFor(fn);
    if (!entry) return;
    const events = executor.target ? [{ set: executor.target, root: operation }] : [];
    for (const slot of entry.slots) {
      if (slot.index > 1 || slot.path.length) continue;
      // The previous value is what the reducer returned before: what the call evaluates
      // to, which can include the reducer's own fragments (not spread into themselves).
      const targets = slot.index === 1 ? events : this.resolve(call).targets.filter((target) => target.root.name !== slot.fragment);
      this.addSpread(targets, slot, entry, executor.reducer!, undefined);
    }
  }

  /** Applies the rewrites that fall inside a range to the source text of that range. */
  protected textWithEdits(start: number, end: number, edits: readonly Edit[]): string {
    let text = this.sourceFile.text.slice(start, end);
    const inside = outermost(edits.filter((edit) => edit.start >= start && edit.end <= end)).sort((a, b) => b.start - a.start);
    for (const edit of inside) text = text.slice(0, edit.start - start) + edit.text + text.slice(edit.end - start);
    return text;
  }

  /**
   * Rewrites `executor.field(args, ...rest)` into `executor(artifact, "field", variables, ...rest)`.
   * Argument values keep their place, so they run once, in source order, when the call does.
   */
  protected executorEdits(operation: OperationIR, inner: readonly Edit[], linked: readonly VariableDef[]): Edit[] {
    const { call, executor } = this.operationMeta.get(operation)!;
    const { args, passthrough, receiver, field } = executor!;
    const source = (node: Ast.Node) => this.textWithEdits(node.getStart(this.sourceFile), node.end, inner);

    const entries: string[] = [];
    // The linked variables: the call's own, minus any linking found unused, plus those
    // the fragments spread on the result need. The latter are evaluated here too.
    for (const variable of linked) {
      if (passthrough?.has(variable)) continue;
      const node = this.inPlace.get(variable);
      entries.push(`${variable.name}: ${node ? source(node) : variable.expr}`);
    }
    let variables: string | undefined = entries.length ? `{ ${entries.join(', ')} }` : undefined;
    if (passthrough && args) {
      // Exactly the field's arguments, each read once: no extra keys reach the server,
      // and getters do not run again when urql hashes and serializes the variables.
      const chain = field.args.every(isOptionalArgument) ? '?.' : '.';
      const picks = [...passthrough].map(([variable, arg]) => `${variable.name}: $tactiql${chain}${arg}`);
      const picked = `(($tactiql) => ({ ${picks.join(', ')} }))(${source(args)})`;
      variables = entries.length ? `{ ...${picked}, ${entries.join(', ')} }` : picked;
    }

    const start = call.getStart(this.sourceFile);
    // `executor?.field(...)` keeps its chain: when the executor is absent, nothing runs.
    const callee = call.expression.kind === this.kind.NonNullExpression ? (call.expression as Ast.NonNullExpression).expression : call.expression;
    const optional = !!(callee as Ast.PropertyAccessExpression | Ast.ElementAccessExpression).questionDotToken;
    const head = `${source(receiver)}${optional ? '?.' : ''}(${this.artifactBinding(operation)}, ${JSON.stringify(field.name)}`;
    const first = call.arguments[0];
    if (!first) return [{ start, end: call.end, text: `${head}${variables ? `, ${variables}` : ''})` }];
    const firstStart = first.getStart(this.sourceFile);
    if (!args) return [{ start, end: firstStart, text: `${head}, ${variables ?? 'undefined'}, ` }];
    return [
      { start, end: firstStart, text: `${head}, ` },
      { start: firstStart, end: first.end, text: variables ?? 'undefined' },
    ];
  }
}
