/**
 * What a call gives back: the data of a function of the project, of a hook, of a built-in of lists and maps, or of a
 * library that returns what it is given.
 */
import { type FnNode, type Value } from '../analysis-types.ts';
import { lateTargets, lazyValue } from '../analyze-functions.ts';
import { WRITE_IN_SIGHT } from '../analyze-messages.ts';
import { EMPTY, RENDER_HOOKS, REPORTED } from '../analyze-tables.ts';
import type { Ast } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { START_PAGES } from '../../schema/codegen.ts';
import type { FragmentIR } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { formSiteOf, formValue } from '../packages/form-values.ts';
import { declarationOf, signatureOf, typeAt } from '../checker-access.ts';
import { promiseUse } from '../ambient-values.ts';
import { mergeLost, resolve, union } from './traced-values.ts';
import { isFnNode, isFunctionLiteral, skipOuter, textOf } from '../syntax-helpers.ts';
import { accumulates, acrossRenders, hookName, signalRead, stateHook } from '../returns/settled-bindings.ts';
import { resolveMember } from './object-members.ts';
import { computedCallback, computedValue, reportAddedMember } from '../queries-as-signals.ts';
import { keysOf } from './read-keys.ts';
import { actionsOf } from '../spreads/actions.ts';
import { callResult, calledFunctions, dispatchedMethods, returnsSchemaData } from '../returns/returned-values.ts';
import { isCallResult } from '../returns/consumers.ts';
import { calledOfPick } from '../callbacks/passed-through.ts';
import { callbackResult, callbackSlot } from '../callbacks/bound-callbacks.ts';
import { carriedAt } from '../owners/parameter-types.ts';
import { typeHolds } from '../returns/summaries.ts';
import { heldTypenames, libraryResult, listOfObjects, quietPlace } from './loose-values.ts';
import { returnsOf } from './lost-reads.ts';
import { contextRead } from '../contexts/context-shapes.ts';
import { operationFor } from '../operations/operation-starts.ts';
import { pageValue, pagesOfResult } from './pages-data.ts';
import { keyedPath } from '../operations/pages-operations.ts';
import { executorResult } from '../operations/reducer-calls.ts';
import { definitionUse, mismatchedUse } from '../operations/definition-operations.ts';
import { isTakenMethod } from '../provenance.ts';
import { boundOf } from '../places/called-writes.ts';
import { followedFunctions, hasOwnThis, mayBeProjectFunction, valueCallees } from '../callbacks/function-values.ts';
import { calleeName, implementationOf } from '../fragment-arguments.ts';
import { contextFactoryWhy, plainValuesExample } from './untraced-reasons.ts';
import { functionName } from '../module-syntax.ts';
import { foreignText } from '../places/storage.ts';
import { isMockValue } from './written-objects.ts';
import { fieldCalledApart } from './field-calls.ts';
import { isGenericData } from '../owners/record-slots.ts';
import { isConstName } from '../bindings/assignments.ts';
import { usesOf } from '../argument-sites.ts';

export function resolveCall(mod: ModuleAnalysis, call: Ast.CallExpression): Value {
  const k = mod.kind;
  // What a form gives back (`getValues()`, `useWatch({ control, name })`), and the form itself: see `formValue`.
  const form = formSiteOf(mod, call);
  if (form) return formValue(mod, typeAt(mod, call), form.made, form.keys, call, 0);
  // React's `use(promise)` waits for the promise as `await` does: its value is the promise's.
  const waited = promiseUse(mod, call);
  if (waited) {
    const value = resolve(mod, waited);
    if (!value.why || value.targets.length || value.param) return value;
    return {
      ...value,
      why: `use() waits for the promise "${textOf(mod, waited)}", and the compiler cannot follow where it is made: ${value.why}. ` +
        'A promise is followed from api.fetch(definition, arg) (awaited or not, .then() with a callback written there) through ' +
        'props and the variables it is kept in: start it in a server component and pass it as a prop',
    };
  }
  // `signal.peek()`: what `.value` reads.
  const peeked = signalRead(mod, call);
  if (peeked) return resolveMember(mod, call, peeked, 'value');
  // `computed(() => ...)`: a signal of what the function returns.
  const computed = computedCallback(mod, call);
  if (computed) return computedValue(mod, computed);
  const started = startedResult(mod, call);
  if (started) return started;

  const callee = skipOuter(mod, call.expression);
  let receiver: Ast.Node | undefined;
  if (callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression) {
    receiver = (callee as Ast.PropertyAccessExpression).expression;
    const typenames = mod.facts.direct(typeAt(mod, receiver));
    const names =
      callee.kind === k.PropertyAccessExpression
        ? [(callee as Ast.PropertyAccessExpression).name.text]
        : typenames.length
          ? keysOf(mod, (callee as Ast.ElementAccessExpression).argumentExpression, callee, false)
          : undefined;
    // A field with arguments: `x.todos({ limit: 10 })`.
    if (names?.some((name) => typenames.some((typename) => mod.schema.field(typename, name)))) {
      return resolve(mod, callee);
    }
  }

  // `run(...)` of `const [run] = useAction(fn)`, kept or handed back by a hook: what `fn` returns (or `undefined`, when it fails).
  {
    const actions = actionsOf(mod, callee);
    const results = actions?.map((action) => callResult(mod, call, action));
    if (results?.length && results.every((result) => !!result)) return mergeLost(mod, results as Value[]);
  }

  // A function a call returned (`const add = useAddTodo(); add('x')`): what calling it returns.
  if (isCallResult(mod, callee)) {
    const made = resolve(mod, callee);
    if (made.result) return made.result();
  }

  // Either of two functions (`(mine ? useViewer : useOther)()`): what either returns.
  if (callee.kind === k.ConditionalExpression) {
    const results = calledFunctions(mod, callee)?.map((fn) => callResult(mod, call, fn));
    if (results?.length && results.every((result) => !!result)) return mergeLost(mod, results as Value[]);
  }
  // A callback parameter: what the functions bound to it return.
  const slot = callbackSlot(mod, call);
  if (slot) return callbackResult(mod, call, slot.param);
  // A method whose receiver may be of several classes or objects of the project (an override, an
  // implementation of an interface): what each one that may run returns.
  {
    const dispatched = dispatchedMethods(mod, call);
    if (dispatched) return dispatched;
  }

  // A function written where it is called (`(() => { switch (x) { ... } })()`): what it returns, read where it is.
  // (Given no schema data: what its parameters get, the call passes; nothing of it is read there.)
  if (isFunctionLiteral(mod, callee) && !(callee as Ast.FunctionExpression).asteriskToken && (callee as FnNode).parameters.every((parameter) =>
    !carriedAt(mod, parameter).length && !typeHolds(mod, typeAt(mod, parameter)) && !heldTypenames(mod, typeAt(mod, parameter)).length)) {
    return union(mod, returnsOf(mod, callee as FnNode));
  }

  const bound = boundResult(mod, call);
  if (bound) return bound;
  const value = valueCalleeResult(mod, call);
  if (value) return value;

  // A project function: what it returns says where the data comes from.
  const returned = projectResult(mod, call);
  if (returned) return returned;

  // A context that carries schema data: what is read from it is added to its providers' queries.
  const read = contextRead(mod, call);
  if (read) return read;

  // Hooks keep values across renders (state, refs, stores): what they return may come
  // from an earlier render's query, so it is not traced at all. Context is followed.
  const hook = stateHook(mod, callee);
  if (hook && (carriedAt(mod, call).length || typeHolds(mod, typeAt(mod, call)))) {
    const pages = accumulates(mod, call)
      ? `. Pages appended to state one after another are what ${START_PAGES}() is for: it reads each page from its query and ` +
        'keeps them all current'
      : '';
    return { targets: EMPTY.targets, why: acrossRenders(mod, `"${hook}"`) + pages };
  }

  // `todos.map((todo) => ({ todo, label: todo.text }))`: a list of the objects the callback
  // makes, read like the pages of a feed (indexing and array callbacks keep their members).
  const objects = receiver && listOfObjects(mod, call, receiver);
  if (objects) return objects;

  // A library function cannot make up schema data: what it returns can only be data
  // it was given, so the result reads from the same selections as its receiver and
  // arguments.
  const library = libraryResult(mod, call, receiver);
  // `useMemo(() => todo, [])`: the value may be the one an earlier render computed.
  return library.targets.length && RENDER_HOOKS.has(hookName(mod, callee) ?? '') ? { targets: lateTargets(library.targets) } : library;
}

/** What a call that starts a query, pages or a mutation gives, or that runs a definition; undefined for any other call. */
function startedResult(mod: ModuleAnalysis, call: Ast.CallExpression): Value | undefined {
  const operation = operationFor(mod, call);
  const pages = operation && mod.operationMeta.get(operation)?.pages;
  // A definition is not data: what runs it is (see `definitionUse`).
  if (pages?.kind === 'definition') return EMPTY;
  // `await api.query((query) => ...)`: what the function returns.
  if (pages?.kind === 'adhoc') return union(mod, returnsOf(mod, pages.page));
  if (pages) {
    return {
      targets: EMPTY.targets,
      feed: operation,
      lazy: new Map([['pages', lazyValue(() => pageValue(mod, pages))]]),
      // Only its pages are data: passed whole, nothing says what is read from them.
      why: `it is what ${START_PAGES}() returned, not data. Pass the component feed.pages, or the items it renders, and ` +
        'functions for what it does with the feed: onMore={() => feed.loadMore()}',
    };
  }
  if (operation && mod.operationMeta.get(operation)?.keyed) {
    const path = keyedPath(mod, operation);
    return path ? { targets: [{ set: path.entity, root: operation }] } : { targets: EMPTY.targets, why: REPORTED };
  }
  if (operation?.operation === 'query') return { targets: [{ set: operation.set, root: operation }] };
  if (operation) return executorResult(mod, call, operation);

  // `startQuery(issue, n)`, `await api.fetch(issue, n)`: what the definition's callback
  // returns, read through consumer fragments its operation spreads.
  const use = definitionUse(mod, call);
  // `fetch(def)` after `const { fetch } = api`: reported where the method was taken (TACTIQL1120).
  if (!use && mod.takenMethods.size && isTakenMethod(mod, call.expression)) return { targets: EMPTY.targets, why: REPORTED };
  if (use) {
    if (use.kind === 'preload' || use.kind === 'watch') return EMPTY;
    // A feed definition read by a kind that does not read its pages is reported (see `checkDefinitionUses`).
    if (mismatchedUse(mod, use)) return { targets: EMPTY.targets, why: REPORTED };
    // Not bound where its readers find it, which is reported (see `checkLive`).
    if (use.kind === 'live') return { targets: EMPTY.targets, why: REPORTED };
    if (!use.fn) return { targets: EMPTY.targets, why: REPORTED };
    if (use.kind === 'pages') {
      // `startPages(feedDefinition, arg)`: its pages are what the page function returns, read through consumer fragments.
      const fn = use.fn;
      return {
        targets: EMPTY.targets,
        definition: true,
        lazy: new Map([['pages', lazyValue(() => pagesOfResult(mod, callResult(mod, call, fn) ?? EMPTY))]]),
        why: `it is what ${START_PAGES}() returned, not data. Pass the component feed.pages, or the items it renders, and ` +
          'functions for what it does with the feed: onMore={() => feed.loadMore()}',
      };
    }
    // `api.pages(feedDefinition, arg)`: an async iterable of pages, read with `for await`.
    if (use.kind === 'iterate') return pagesOfResult(mod, callResult(mod, call, use.fn) ?? EMPTY);
    const result = callResult(mod, call, use.fn) ?? EMPTY;
    if (use.kind !== 'start') return result;
    for (const target of result.targets) if (mod.consumers.has(target.root as FragmentIR) && target.set === target.root.set) mod.wholeResults.add(target.root as FragmentIR);
    return { ...result, definition: true };
  }
  return undefined;
}

/**
 * What `.bind()` made (`f.bind(self, a)(b)`, `const g = f.bind(self); g(todo)`): what each function `f` may be returns,
 * given the arguments bound and then the call's. A function with its own `this` parameter is not followed here.
 */
function boundResult(mod: ModuleAnalysis, call: Ast.CallExpression): Value | undefined {
  const bound = boundOf(mod, call.expression);
  if (!bound) return undefined;
  const fns = followedFunctions(mod, bound.fn);
  const args = [...bound.args, ...call.arguments];
  const results = fns && !fns.some((fn) => hasOwnThis(mod, fn)) ? fns.map((fn) => callResult(mod, call, fn, args)) : [];
  if (results.length && results.every((result) => !!result)) return mergeLost(mod, results as Value[]);
  if (!carriedAt(mod, call).length && !typeHolds(mod, typeAt(mod, call))) return EMPTY;
  return {
    targets: EMPTY.targets,
    why: `"${textOf(mod, call.expression)}" runs what .bind() made of "${textOf(mod, bound.fn)}", and the compiler follows what it returns only ` +
      `where it sees every function it may be, none with a \`this\` parameter. Call "${textOf(mod, bound.fn)}" by its name where its result is read`,
  };
}

/**
 * What a call returns whose callee does not name the function the checker resolves it to, a value (`read` of
 * `const read = flag ? fa : fb`, `fns.get(key)!`, `pick(flag)`): what each function it may be returns, not what the first of them does.
 */
function valueCalleeResult(mod: ModuleAnalysis, call: Ast.CallExpression): Value | undefined {
  const values = valueCallees(mod, call);
  if (!values) return undefined;
  const results = values.unknown ? [] : values.fns.map((fn) => callResult(mod, call, implementationOf(mod, fn) ?? fn));
  if (results.length && results.every((result) => !!result)) return mergeLost(mod, results as Value[]);
  if (!carriedAt(mod, call).length && !typeHolds(mod, typeAt(mod, call))) return EMPTY;
  const text = textOf(mod, call.expression);
  const factory = values.unknown ? contextFactoryWhy(mod, call.expression) : undefined;
  if (factory) return { targets: EMPTY.targets, why: factory };
  const one = !values.unknown && values.fns.length === 1 ? values.fns[0]! : undefined;
  const named = one && functionName(mod, one);
  if (one && named) {
    // One function it may be (`const handleSubmit = useHandleSubmit(...)`): say which, and what to write instead.
    let around: Ast.Node | undefined = one.parent;
    while (around && !isFnNode(mod, around)) around = around.parent;
    const writer = around && functionName(mod, around);
    return {
      targets: EMPTY.targets,
      why: writer
        ? `"${text}" is ${text === named ? 'the function of that name' : `"${named}"`}, a function written in "${writer}" (${mod.host.position(one)}), and the compiler follows what such a ` +
          `function returns of the data it is given only where it is called by name in the function that writes it. Write "${named}" ` +
          `at module level, with what it uses of "${writer}" as parameters, and call it by name: ${named}(data, ...)`
        : `"${text}" is "${named}" (${mod.host.position(one)}), and the compiler follows what a call returns only where the function is ` +
          `called by name. Call "${named}" by its name where its result is read`,
    };
  }
  return {
    targets: EMPTY.targets,
    why: `"${text}" may be ${values.unknown ? 'any function of its type' : `any of ${values.fns.map((fn) => `"${functionName(mod, fn) ?? foreignText(mod, fn)}"`).join(', ')}`}, ` +
      'and the compiler follows what a call returns only where it is called by name, through a const, a property of a const object, or a conditional. ' +
      `Call each function by its name where its result is read`,
  };
}

/** What a call of a function of the project returns, or why that is not followed; undefined for a library's, or where it returns what it is given. */
function projectResult(mod: ModuleAnalysis, call: Ast.CallExpression): Value | undefined {
  const k = mod.kind;
  const signature = signatureOf(mod, call);
  const declaration = mod.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
  if (!declaration || isExternalPath(declaration.path)) return undefined;
  const fn = declaration.resolve();
  // An overload signature runs its implementation.
  const body = fn && isFnNode(mod, fn) ? implementationOf(mod, fn) : undefined;
  const result = body ? callResult(mod, call, body) : undefined;
  if (result) return result;
  // A function whose code is out of sight (a function-typed value, a declaration), or
  // that sees no schema data in what it returns, can return data from anywhere,
  // unless it is declared to return what it is given (`<T>(items: T[]) => T`), or
  // a promise of it (`async <T>(make: () => Promise<T>) => await make()`).
  const typenames = carriedAt(mod, call);
  if (!typenames.length && !typeHolds(mod, typeAt(mod, call))) return EMPTY;
  // A test's helper that makes a fixture of `mock()` (`makeTodo('x')`): data of no query.
  if (body && isMockValue(mod, call)) return EMPTY;
  if (!body && fieldCalledApart(mod, call)) return { targets: EMPTY.targets, why: REPORTED };
  const declared = fn ? mod.facts.declaredSignature(fn) : undefined;
  const returned = declared ? mod.checker.getReturnTypeOfSignature(declared) : undefined;
  // The ids of its own type parameters.
  const own = new Set<number>(declared?.typeParameters ?? []);
  const awaited = returned && !isGenericData(mod, returned, own) ? mod.checker.getAwaitedType(returned) : undefined;
  if (!returned || !(isGenericData(mod, returned, own) || (awaited && awaited.id !== returned.id && isGenericData(mod, awaited, own)))) {
    const callee = textOf(mod, call.expression);
    const name = calleeName(mod, call);
    const declared = name && declarationOf(mod, name);
    // A function passed in (a prop, a parameter): any caller may pass any function.
    const passed = declared && (declared.kind === k.Parameter || declared.kind === k.BindingElement || declared.kind === k.PropertySignature);
    // (A field with arguments taken out in braces: said there, TACTIQL1002.)
    if (passed && mod.rejectedFields.has(keyOf(declared))) return { targets: EMPTY.targets, why: REPORTED };
    // A method an interface or type declares (`getter.get()` of `Getter<Todo>`): which object's runs is not followed to what it returns.
    const member = !body && !passed && (fn?.kind === k.MethodSignature || fn?.kind === k.PropertySignature) ? fn : undefined;
    const calleeNode = skipOuter(mod, call.expression);
    if (member && ((calleeNode.kind === k.PropertyAccessExpression && reportAddedMember(mod, calleeNode as Ast.PropertyAccessExpression)) || calledOfPick(mod, call))) {
      return { targets: EMPTY.targets, why: REPORTED };
    }
    return {
      targets: EMPTY.targets,
      why: body && (body as Ast.FunctionDeclaration).asteriskToken
        ? `"${callee}" is a generator, and the compiler does not follow what it yields to where it is read. Have it return a ` +
          'list made with array methods instead (`return rows.map((row) => ...)`), or read the fields where the data is'
        : body
        ? contextFactoryWhy(mod, call.expression) ?? `"${callee}" returns schema data from somewhere the compiler cannot follow`
        : member
          ? `"${callee}" is a method of a type of the project (${foreignText(mod, member)}), and the compiler does not follow which object's ` +
            'method runs to what it returns. Pass the data itself (a parameter typed with it) instead of an object whose method returns it, ' +
            'or call a function of the project by its name'
        : passed
          ? `"${callee}" is a function passed in, so the compiler cannot tell which function runs or where its data comes from. ` +
            'Call it where the function is named (for a hook, in the component that passes it) and pass what it returns instead'
          : call.arguments.some((arg) => carriedAt(mod, arg).length > 0)
            ? `the code of "${callee}" is out of sight, so the compiler cannot tell what it returns of what it is given. Transform the data ` +
              'with code the compiler follows instead (array methods such as toSorted, filter and map; a loop; Map.groupBy), or hand ' +
              `"${callee}" plain values read from it (${plainValuesExample(mod, call)}, with each field "${callee}" reads in place of <field>)`
            : `the code of "${callee}" is out of sight (a function-typed value, say), so it may return data from anywhere. ` +
              // (What to do first by what it returns: schema data, `loadTodo()`, is to come from a query or a parameter;
              // anything else, `columns={makeColumns()}`, from a function whose code is in sight.)
              (returnsSchemaData(mod, call)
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
export function sealedHelper(mod: ModuleAnalysis, node: Ast.Node): boolean {
  const k = mod.kind;
  const inner = skipOuter(mod, node);
  if (inner.kind !== k.Identifier) return false;
  const declaration = declarationOf(mod, inner);
  if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== mod.file) return false;
  const key = keyOf(declaration);
  const known = mod.sealed.get(key);
  if (known !== undefined) return known;
  mod.sealed.set(key, false);
  const variable = declaration as Ast.VariableDeclaration;
  const statement = variable.parent?.parent;
  const exported = statement?.kind === k.VariableStatement &&
    ((statement as Ast.VariableStatement).modifiers ?? []).some((modifier) => modifier.kind === k.ExportKeyword);
  const own = (each: Ast.Node) => skipOuter(mod, each).kind === k.Identifier && same(declarationOf(mod, skipOuter(mod, each)), variable);
  if (exported || variable.name.kind !== k.Identifier || !isConstName(mod, variable.name) || !variable.initializer) return false;
  // Made by calls of a package, given no data (`createColumnHelper<Todo>()`, `columnsOf<Todo>().group('a')`): not by the
  // schema module (`startQuery().todos()`), and not a library handed rows (`useTable({ data: todos })`).
  let made: Ast.Node | undefined = skipOuter(mod, variable.initializer);
  if (made.kind !== k.CallExpression) return false;
  while (made?.kind === k.CallExpression) {
    const call = made as Ast.CallExpression;
    // (Each function the callee may be is a package's: `mayBeProjectFunction`, which the schema module is not.)
    if (mayBeProjectFunction(mod, call.expression) || call.arguments.some((argument) => handsData(mod, argument, own))) return false;
    const callee = skipOuter(mod, call.expression);
    made = callee.kind === k.CallExpression ? callee
      : callee.kind === k.PropertyAccessExpression ? skipOuter(mod, (callee as Ast.PropertyAccessExpression).expression)
      : undefined;
  }
  // (Rooted at a name, `lib.make()`, that is no data itself: not `todos.slice()`.)
  if (made && (made.kind !== k.Identifier || heldTypenames(mod, typeAt(mod, made)).length > 0)) return false;
  const free = usesOf(mod, variable.name as Ast.Identifier).every((use) => {
    let access = use.parent;
    while (access && (access.kind === k.NonNullExpression || access.kind === k.ParenthesizedExpression)) access = access.parent;
    return access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, use) &&
      access.parent?.kind === k.CallExpression && same((access.parent as Ast.CallExpression).expression, access) && quietPlace(mod, use, own, 0);
  });
  mod.sealed.set(key, free);
  return free;
}

/**
 * Whether schema data is in an argument: a value whose type holds a schema type, outside what a helper `own` makes
 * (`column.columns([column.accessor('text')])`, only whose arguments are looked into). A function there hands data
 * only through a name of data declared outside it (`(id) => todos.filter(...)`): what it is given (`(info) =>
 * info.row.original`) is data where what it makes meets it.
 */
export function handsData(mod: ModuleAnalysis, argument: Ast.Node, own: (node: Ast.Node) => boolean): boolean {
  const k = mod.kind;
  let found = false;
  const closes = (fn: Ast.Node): boolean => {
    let closed = false;
    const look = (each: Ast.Node): void => {
      if (closed) return;
      if (each.kind === k.Identifier && !(each.parent?.kind === k.PropertyAccessExpression && same((each.parent as Ast.PropertyAccessExpression).name, each))) {
        const declared = declarationOf(mod, each);
        const inside = !!declared && declared.getSourceFile().fileName === mod.file && declared.pos >= fn.pos && declared.end <= fn.end;
        if (!inside && !own(each) && heldTypenames(mod, typeAt(mod, each)).length > 0) closed = true;
        return;
      }
      each.forEachChild(look);
    };
    fn.forEachChild(look);
    return closed;
  };
  const visit = (each: Ast.Node): void => {
    if (found) return;
    if (isFunctionLiteral(mod, each)) {
      if (closes(each)) found = true;
      return;
    }
    const callee = each.kind === k.CallExpression ? skipOuter(mod, (each as Ast.CallExpression).expression) : undefined;
    if (callee?.kind === k.PropertyAccessExpression && own((callee as Ast.PropertyAccessExpression).expression)) {
      for (const inner of (each as Ast.CallExpression).arguments) visit(inner);
      return;
    }
    if ((each.kind === k.Identifier || each.kind === k.PropertyAccessExpression || each.kind === k.ElementAccessExpression ||
      each.kind === k.CallExpression) && !own(each) && heldTypenames(mod, typeAt(mod, each)).length > 0) {
      found = true;
      return;
    }
    each.forEachChild(visit);
  };
  visit(argument);
  return found;
}

