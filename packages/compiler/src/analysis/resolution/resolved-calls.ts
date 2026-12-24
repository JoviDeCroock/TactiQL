/**
 * What a call gives back: the data of a function of the project, of a hook, of a built-in of lists and maps, or of a
 * library that returns what it is given.
 */
import { type CallLike, type FnNode, type FormKey, type ParamPath, type Value } from '../analysis-types.ts';
import { lateTargets, lazyValue } from '../analyze-functions.ts';
import { WRITE_IN_SIGHT } from '../analyze-messages.ts';
import { EMPTY, RENDER_HOOKS, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { START_PAGES } from '../../schema/codegen.ts';
import type { FragmentIR } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { PresenceTests } from './presence-tests.ts';

export abstract class ResolvedCalls extends PresenceTests {
  private sealed = new Map<string, boolean>();
  /** What calling a callback parameter returns (`const picked = props.pick(todos)`): what each function bound to it returns of its parameters, replayed on what this call passes. Data a bound function gets from elsewhere cannot be added to, so it is an error. With no function bound in the project, the result can only be checked by the development guard: it reads from what this call passes, as a library function's would (in `BoundCallbacks`). */
  protected abstract callbackResult(call: Ast.CallExpression, param: ParamPath): Value;
  /** A call of a callback parameter with schema data of fixed types: `onSelect(todo)`, `props.renderItem(item)` (in `BoundCallbacks`). */
  protected abstract callbackSlot(node: CallLike): { param: ParamPath; fixed: readonly number[] } | undefined;
  /** The functions a callee runs, followed through bindings that cannot change: a `const` initialized with one (`const useData = useViewer`), a property of a `const` object literal the module does not write (`const hooks = { useViewer }`, `hooks.useViewer`), and both branches of a conditional. Undefined when any of them cannot be followed. Only syntax the hook's module follows back from the function is accepted, so both agree on which calls read its data (in `ReturnedValues`). */
  abstract calledFunctions(expression: Ast.Node, depth?: number): FnNode[] | undefined;
  /** What a call of a project function gives back: a result its body confirms (held or beside the data), else from its return summary (in `ReturnedValues`). */
  protected abstract callResult(call: Ast.CallExpression | Ast.TaggedTemplateExpression, fn: FnNode, args?: readonly Ast.Node[]): Value | undefined;
  /** The result of calling a project function: its summary replayed on what this call passes, so reads of the result select on the caller's own data. / /** What a method call returns when the method that runs may be one of several of the project (`functionsRun`): each one's result together. Undefined when it is the one declared, or not a method of the project (in `ReturnedValues`). */
  protected abstract dispatchedMethods(call: Ast.CallExpression): Value | undefined;
  /** The functions of the project a value is, each with its code, when the compiler follows it to all of them (in `FunctionValues`). */
  protected abstract followedFunctions(value: Ast.Node): FnNode[] | undefined;
  /** The form a call or element is a method or hook of, and the paths it is given; undefined when it is none (in `FormValues`). */
  protected abstract formSite(site: Ast.Node): { made: Ast.CallExpression; keys: FormKey[]; runtime: Ast.Node[] } | undefined;
  /** What a form gives back, typed `type` (a method's result, a parameter of a function it is given, a member of either): the data at the one path the call names (`getValues('author')`, `useFieldArray({ control, name: 'author.todos' })`), where it is typed as what is there; the data it was given, where typed as that; the members of an object around them (`{ field: { value } }`), each the same way. Where it holds schema data that is none of these (a list of values of several paths, a loose type), reading it is said (TACTIQL1001) (in `FormValues`). */
  protected abstract formValue(type: Sync.Type, made: Ast.CallExpression, keys: readonly FormKey[], at: Ast.Node, depth: number): Value;
  /** Whether a function declares its own `this: T`, which comes first in its parameters and gets no argument (in `FunctionValues`). */
  protected abstract hasOwnThis(fn: FnNode): boolean;
  /** Whether a callee may be a function another call returned: that call itself, a binding it initializes (`const add = useAddTodo()`, `const { add } = useActions()`), or a property of one (in `Consumers`). */
  protected abstract isCallResult(callee: Ast.Node, depth?: number): boolean;
  /** Whether a call returns schema data, or a list, promise or other container of it (`loadTodo()`, `getRows()`), and not a value that holds something else (`makeColumns()`'s columns). From what `carriedAt` asked of the call's type: its union's members, and each reference's type arguments (in `ReturnedValues`). */
  protected abstract returnsSchemaData(call: Ast.CallExpression): boolean;

  protected resolveCall(call: Ast.CallExpression): Value {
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
    const started = this.startedResult(call);
    if (started) return started;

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

    const bound = this.boundResult(call);
    if (bound) return bound;
    const value = this.valueCalleeResult(call);
    if (value) return value;

    // A project function: what it returns says where the data comes from.
    const returned = this.projectResult(call);
    if (returned) return returned;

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

  /** What a call that starts a query, pages or a mutation gives, or that runs a definition; undefined for any other call. */
  private startedResult(call: Ast.CallExpression): Value | undefined {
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
    return undefined;
  }

  /**
   * What `.bind()` made (`f.bind(self, a)(b)`, `const g = f.bind(self); g(todo)`): what each function `f` may be returns,
   * given the arguments bound and then the call's. A function with its own `this` parameter is not followed here.
   */
  private boundResult(call: Ast.CallExpression): Value | undefined {
    const bound = this.boundOf(call.expression);
    if (!bound) return undefined;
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

  /**
   * What a call returns whose callee does not name the function the checker resolves it to, a value (`read` of
   * `const read = flag ? fa : fb`, `fns.get(key)!`, `pick(flag)`): what each function it may be returns, not what the first of them does.
   */
  private valueCalleeResult(call: Ast.CallExpression): Value | undefined {
    const values = this.valueCallees(call);
    if (!values) return undefined;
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

  /** What a call of a function of the project returns, or why that is not followed; undefined for a library's, or where it returns what it is given. */
  private projectResult(call: Ast.CallExpression): Value | undefined {
    const k = this.kind;
    const signature = this.signatureOf(call);
    const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
    if (!declaration || isExternalPath(declaration.path)) return undefined;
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
    if (!body && this.fieldCalledApart(call)) return { targets: EMPTY.targets, why: REPORTED };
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
      // (A field with arguments taken out in braces: said there, TACTIQL1002.)
      if (passed && this.rejectedFields.has(keyOf(declared))) return { targets: EMPTY.targets, why: REPORTED };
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
    return undefined;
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
  protected handsData(argument: Ast.Node, own: (node: Ast.Node) => boolean): boolean {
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
}
