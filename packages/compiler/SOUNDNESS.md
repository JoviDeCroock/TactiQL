# Where the compiler takes a function from the checker

The checker resolves every call to one signature, and that signature to one declaration. Two
assumptions on top of that make the compiler silently wrong, so it fetches less than the code reads
and says nothing:

- **The declaration is the function that runs.** For `const show = flag ? showTyped : showAny;
  show(todo)`, the checker names `showTyped`. `showAny` runs too.
- **Finding nothing means there is nothing to select.** A call whose function cannot be found was
  taken to read nothing of what it is given.

This file lists each place in `src/` that asks the checker for a call's function or its
declaration. For each one it says what the place takes from the answer, what happens when the
callee is a value (a callee that does not name its function), and which fixture reaches the place.
[`test/soundnessSites.test.ts`](test/soundnessSites.test.ts) holds the table to the code (see
[The test](#the-test)).

A **site** is a line of a file of `src/` that does one of these:

- calls `signatureOf(`, `calleeFunction(` or `checker.getResolvedSignature`;
- reads `signature.declaration`.

`signatureOf`, `prefetchSignatures` and `calleeFunction` are the primitives the sites go through,
so they are not rows (the first two are in `analysis/checker-access.ts`, the third in `analysis/spreads/actions.ts`). The
table has a heading for each file with a site; a site in a function (or a
method) is a row under its file's heading.

## What a place takes

The **Takes** column says which of three things a place uses:

- **outside**: only whether the declaration is outside the project (a library, a `.d.ts`, the
  generated module) or missing. A value of the project's functions has the declaration of one of
  them, so it counts as inside, and the value is then followed where it is called (`spreadCallees`,
  `spreadTagged`, `resolveCall`).
- **type**: the declared parameter types, a type predicate or `asserts`. The answer can differ
  between the functions a value may be. A row says so where that matters.
- **code**: the function's body: what it returns, puts in, throws or reads. This is where taking
  one function for several is wrong. The value column says what happens first:
  - `valueCallees`: every function a callee that does not name its function may be, or `unknown`.
  - `functionsRun` and `valueBodies`: what a name or member holds.
  - When neither is consulted, the row says what covers it, or that it is open.

## The table

### `analysis/fragment-arguments.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `hooksCalled` | 2 | code | `valueCallees` first; a value it cannot follow runs no hook it knows of. | `soundness/src/soundness/hookBranches.ts` |
| `calleeBodiesOnce` | 2 | code | (`calleeBodies` finds each call once at a time: a call that comes back to itself gets the functions found so far, and is found again until no more come.) A const of a member (`functionsRun`), a name holding a value (`valueBodies`), the symbol's declarations and reassignments, a class method's overrides, then a non-name callee (`callbacksIn`). The checker's one only for a property or parameter holding a function. | `app/src/soundness/pickedComponents.tsx` |
| `valueBodies` | 1 | code | A parameter of a callback whose callee is a project function with code is `unknown`: the same answer for each. A value that may also be a library function is not probed: open. | `soundness/src/soundness/qa9Refused.ts` |

### `analysis/queries-as-signals.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `liveHandoff` | 2 | code | Whether a live query is handed to a project function: the same answer for each project function. A value of a project and a library function is not probed: open. | `live/src/liveErrors.tsx` |

### `analysis/hoisting/quiet-code.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `callMayThrow` | 2 | code, type | `asserts` throws. A missing declaration throws. A library throws unless it is one of the few that cannot (`quietLibraryCall`). A value throws if the code of any function it may be throws (`valueCandidates`); one it cannot find throws. A function's code is its body and its parameters' defaults and patterns, walked by the closed list below (`codeMayThrow`). | `soundness/src/soundness/qa10Library.ts` |

### `analysis/owners/comparators.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `memoComparator` | 1 | outside | Recognizes a package's memo even through an alias. At the call, `followedFunctions` checks every comparator the second argument may hold, or reports an unknown one. | `soundness/src/soundness/memoIndirect.tsx` |
| `isMemoSignature` | 1 | outside | Also checks the signatures of the function before `.call` and `.bind`. A pre-bound component is refused where it is bound. | `soundness/src/soundness/memoIndirect.tsx` |

### `analysis/owners/parameter-types.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `helperCalls` | 1 | code, type | Only whether a function handed to a function of the project is judged at the call as at a library's list method: the callee's parameter there is a function typed by its own type parameters, so its body calls what it is given with what the caller hands it. A callee that is a value has no such declaration: what is handed to it keeps the rules it had (followed by name, else said where it is called). | `soundness/src/soundness/handedToHelper.tsx` |
| `genericPlace` | 1 | type | Only whether a function handed on with a parameter typed by plain values is read as the data the place passes: a callee that is a value has no signature declaring the parameter through a type parameter, so the function keeps its own type and its reads are followed or said where it is handed (TACTIQL1020). | `soundness/src/soundness/orphanReadsStructural.tsx` |
| `dataAlongside` | 1 | type | Only the data a generic callee of the project is handed beside a function whose parameter is typed by plain values, where the checker inferred the type parameter from that function (a method signature's bivariant parameter): a callee that is a value has no declared parameter typed by the type parameter, so the function keeps its own type and its reads are followed or said where it is handed (TACTIQL1020). | `soundness/src/soundness/structuralHanded.ts` |

### `analysis/owners/callbacks-given.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `isExternalCallLike` | 1 | outside | Inside: followed where it is called. | `soundness/src/soundness/annotatedLibraryCallbacks.ts` |
| `callbackAt` | 3 | outside, type | A callback handed to a value of several functions that calls it with schema data is refused before this: TACTIQL1055 "Call or render "each" by its name". Probed; a value of library functions is outside. | `soundness/src/soundness/annotatedLibraryCallbacks.ts` |

### `analysis/owners/owner-guards.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `guardContext` | 2 | type | Only `tactiql why`: a type predicate around a read is the document's condition, so no dropped guard is listed. A value of a predicate and a plain function takes the checker's one. Open, tooling only. | `soundness/src/soundness/guardPredicate.ts` (tactiql why) |

### `analysis/positions/inferred-any.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `inferredAny` | 2 | type | The instantiated signature of a generic call given schema data, with no type arguments written: where the checker inferred `any` for a type parameter that the declared signature keeps (from a reducer's `state: any`, a rest `...args: any[]`, a `Ref<any>`), the data comes back typed any, or is kept where any stands for it, and that is TACTIQL1160 (`type-inferred-any`, `return-read-fields`). The declaration's path only words the advice for a library hook that keeps state. For a value the checker's one signature is the one it inferred the call's types with. | `soundness/src/soundness/inferredAnyErrors.tsx` |

### `analysis/positions/flow-positions.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `libraryArgument` | 1 | outside | Whether a cast `as any` is an argument of a library call, for TACTIQL1160's wording. A value of project functions is inside. | `soundness/src/soundness/castIntoLibrary.ts` |
| `checkWholeReadersHanded` | 1 | type | The parameter type of the resolved signature where `JSON.stringify` or `Object.keys` is handed by value: for a value, the type the checker gives the place, which says what the callee hands it (a library's or a helper's, see `helperCalls`). | `soundness/src/soundness/handedToHelper.tsx` |
| `instantiatedAt` | 1 | type | The parameter type of the instantiated signature, at a call or element that writes its type arguments (`formatAll<{ text: string }>(formats, todo)`): a structural type there selects what it names, as one a function declares does. For a value the checker's one signature is the one it instantiated with those type arguments, which every function the value may be takes. | `soundness/src/soundness/structuralHanded.ts` |

### `analysis/positions/untyped-calls.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `checkAnyCalls` | 1 | type | The type predicate of the resolved signature (`x is any[]`, `asserts x is any[]`, `Array.isArray`), which is what the checker narrows with: for a value, the signature it resolves is the one whose predicate narrows the code's type, so a read after it is typed by that answer. A predicate with `any` in it where the argument holds schema data or is typed `unknown` is TACTIQL1160 (`narrowed-any`). | `soundness/src/soundness/anyInsideErrors.ts` |
| `checkUntypedTags` | 1 | code | Only whether the compiler finds a function for a tag typed `any` given schema data: one of the project's (`const Row: any = (props: { todo: Todo }) => ...`) is followed as before, and a tag already refused as TACTIQL1055 (what a function typed `any` returns) is passed over. Any other is TACTIQL1160 (`type-component`), as the call of it is. | `soundness/src/soundness/untypedTags.tsx` |
| `checkUndeclaredProps` | 1 | type | The parameter type the checker's one declares, for each prop or object property that holds schema data: a type with properties and no index signature that lacks it is TACTIQL1160 (`declare-prop`). For a value of several functions the checker's one is a union's common parameter; a function that does not declare the prop cannot read it typed, and a cast to read it is judged by the checks of casts. Not probed for a value. | `soundness/src/soundness/untypedTags.tsx` |
| `narrowsAs` | 1 | type | The type predicate of a call that is a statement of its own and is given the answer of another predicate (`assert(Array.isArray(todos))`): one that asserts that argument narrows what the answer is of, as the checker does with the same signature. For a value, the signature it resolves is the one that narrows. | `soundness/src/soundness/anyInsideErrors.ts` |

### `analysis/positions/handed-on.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `filledIn` | 2 | outside | Whether a call of a library's function or class takes data at a place typed `any`, or gives `any` for it, only by what it is run with (`rows.push(todo)` of an `any[]`, `useState<any>(todo)`, `Object.assign({} as any, todo)`), by the type its declaration writes there. A callee that is a value of several functions takes the checker's one signature; one of the project's is walked by the functions it may be (`functionsCalled`). | `soundness/src/soundness/filledAnyErrors.tsx` |

### `analysis/positions/erased-types.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `anyParameter` | 4 | code | The function whose parameter, or the member of its type a prop lands in, the checker types `any`: written `any`, implicit any, a type that does not resolve; for a call, a tagged template and a JSX element (an attribute, a child, a property of a spread). For a value, `spreadEach` asks for each function. | `soundness/src/soundness/erased.ts` |

### `analysis/resolution/untraced-reasons.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `contextFactoryWhy` | 1 | code | Wording of TACTIQL1001 and TACTIQL1055 only: whether the function a const is made by makes a context inside it. A value of functions is not one: the message falls back to its own. | `soundness/src/soundness/contextFactoryErrors.tsx` |

### `analysis/resolution/written-objects.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `isMockValue` | 1 | code | The checker's one helper. `resolveCall` asks only after `valueCallees`; the other callers ask only for a value with no data in it. Not probed: open. | `soundness/src/soundness/testOnlyRenderers.ts` |

### `analysis/resolution/null-reads.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `impossibleCause` | 2 | code | Wording of TACTIQL1085 only: the return type a function declares. | `soundness/src/soundness/narrowedTypeErrors.ts` |

### `analysis/resolution/kept-data.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `libraryCallbackOf` | 1 | outside | Grouping and wording only (`groupKept`): whether a function handed to a call is handed to code out of sight. What it reads is reported whatever this says. A value of project functions is inside. | `soundness/src/soundness/tableColumns.tsx` |

### `analysis/resolution/resolved-calls.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `projectResult` | 2 | code | What the call returns: `valueCallees` first (each one's result merged, or "call each by its name"), then the checker's one. | `soundness/src/soundness/returnedFollowed.ts` |

### `analysis/bindings/list-fills.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `fillCall` | 1 | code | What a list is filled with by a helper: `valueCallees` first, each helper's puts. One it cannot follow is a hand-off. | `soundness/src/soundness/grouping.ts` |

### `analysis/returns/returned-values.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `dispatchedMethods` | 1 | code | Identity only: `functionsRun`'s one function is the declared one, so there is nothing to merge. | `soundness/src/soundness/classForms.ts` |

### `analysis/returns/consumers.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `calleesOf` | 2 | code | A conditional, an action's `run`, then `valueCallees`, then the checker's one. | `soundness/src/soundness/returnedFns.ts` |

### `analysis/packages/row-types.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `libraryColumn` | 1 | outside, type | A value `libraryKeys` cannot open made by a call of code out of sight (`helper.accessor('text', ...)` of TanStack's column helper): the generic signature the checker's one declares says which arguments are at a `keyof` position, whose strings name fields; a function it is given reads the data as any callback does. A value of several functions, or a project function, is not opened: the value's type says what it holds, as before. | `soundness/src/soundness/tableColumns.tsx` |

### `analysis/packages/key-lists.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `consumedWhole` | 2 | outside, type | A call of code out of sight given schema data whole at a place of its own type parameter, with nothing in the call that names a field or reads one (`Papa.unparse(todos)`, `utils.json_to_sheet(todos)`): the checker's signature, for the file it is declared in (not the language's, the runtime's or the generated module, nor a test's assertion package of `ASSERTION_PACKAGES`, `assertionsQuiet.tsx`), the declared result, which must not hold that type parameter (a class or interface of a package holds it only through its members: one that holds it, a method that returns it or calls back with it, an index signature; `new Exporter(todos).toCsv()` is said, `classCarries.tsx`), and the declared types of the other arguments, for a function given the data or an item compared with it. Then TACTIQL1352. A value of several functions takes the checker's one. Not probed for that: open. | `soundness/src/soundness/consumedWhole.tsx` |

### `analysis/packages/child-elements.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `childInstancesOf` | 2 | outside, type | The children of a library element given schema data (`<Bar dataKey="done">` in `<BarChart data={todos}>`, `<Column field="title">` in PrimeReact's `<DataTable value={issues}>`): the checker's signature of each child, whose own type parameters say which of its props are keys or functions of a data point; a child not generic in its props (a class extending `Component<ColumnProps>`) is read by the props it is checked against. Its props are accounted for one by one (`analysis/children-columns.ts`): a key named written out selects, anything the compiler cannot account for is TACTIQL1352 naming that prop. A child that is a value of several components takes the checker's one. Not probed for that: open. | `soundness/src/soundness/childColumns.tsx` |

### `analysis/packages/unnamed-fields.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `libraryReadsAnything` | 4 | outside, type | Schema data handed to a library at a position typed so it can read any field is TACTIQL1352. Whether the declaration has no code and is not the runtime's or the generated module's, nor a test's assertion package of `ASSERTION_PACKAGES` (`assertionsQuiet.tsx`), and its parameter type. A value of several library functions takes the checker's one. Not probed for that: open. | `soundness/src/soundness/libraryAnyErrors.tsx` |
| `codeUnseen` | 1 | outside | Whether a call or element runs code the compiler does not see: a package's (`packageCode`), or a function or const of the project declared without code (`declare function Table`), not an overload with an implementation. Then schema data a function handed to it returns where its type lets it read anything is TACTIQL1352 (`returnedToAnything`, react-virtualized's `rowGetter`). A value of several functions takes the checker's one. Not probed for that: open. | `soundness/src/soundness/getterTable.tsx` |

### `analysis/packages/form-values.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `formMadeUncached` | 4 | outside, type | A call of code out of sight that makes a form of the data it is given or later takes (react-hook-form's `useForm`), for `formInput`, `formSite` and `formUses`: the checker's signature, for the file it is declared in (a package's: not the language's, the runtime's or the generated module) and whether it is generic, and the declared result: an object type written out (not a class or an interface) with no member that holds the data as a plain value, a method that gives back with no argument an object that may hold it (`getValues(): T`), and a method that takes a path of that object's members (`register<TFieldName extends FieldPath<T>>(name: TFieldName)`). Then each path the code writes where the form takes one selects that field of the data, what the form gives back (a method's result, a parameter of a function written where it is given) is the data at the one path the call names or the data whole, as its type says, and where the form or its values go out of sight (a package's element or a function of the app given it, a ref, a hook that returns it, a function of its options given the values and not written there, a function a method is given that is not one of this module given only to that form, a function that gives it the data) TACTIQL1352 is said at the data. A value of several functions takes the checker's one. Not probed for that: open. | `libraries/src/libraries/forms.tsx` |
| `formRuntimeKey` | 1 | type | A string cast to `any` where a form's method takes a path (`watch(name as any)`), where the contextual type is `any` too: the checker's signature, only for whether its declaration types that parameter by a type parameter (`<Name extends FieldPath<Values>>(name: Name)`), which makes the place a path, said with TACTIQL1013 | A value of several functions takes the checker's one; what is open here is whether an error is given, no field is selected by it | `libraries/src/libraries/forms.tsx` |

### `analysis/packages/generic-calls.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `followCalledGeneric` | 2 | code | A function handed to a generic function of the project at a parameter that returns its type parameter (`jsonOf<T>(make: () => T)`): the checker's signature names the callee, whose body is walked from each call of the parameter (`genericEffects`). A callee that does not name its function is every function `followedFunctions` finds it may be, each walked; one it cannot follow is not walked, as before. | `soundness/src/soundness/genericMadeSaid.tsx` |

### `analysis/packages/loose-uses.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `looseRelations` | 2 | code, outside | Schema data handed to the project at a place typed loosely (`unknown`, `object`, `{}`, an object of any keys) and walked in the body (loose-flows.ts): a call the walk meets names its declaration through the checker's signature, so a type predicate of the project (`isText(x): x is { text: string }`) narrows instead of taking the data, the standard library's printers stay quiet, and a package's function is the reader TACTIQL1352 names at the hand-off; an element names its component through `tagComponent`, a package's being that reader and one of the project walked again from the prop it is given. | `soundness/src/soundness/looseHandoffErrors.tsx` |

### `analysis/packages/unnamed-members.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `keptByConstructor` | 2 | code | Data handed to a class of the project whose constructor takes it typed loosely (`constructor(readonly held: unknown)`): the members the constructor's body keeps it in. Every construct signature of the callee's type is looked at, each class a picked one may be (`new (wide ? Wide : Narrow)(todo)`); only `super(...)`, which has no type to ask, takes the checker's one. | `soundness/src/soundness/heldInUnknownMembers.tsx` |
| `toPackage` | 1 | outside | Whether a call that is handed an object with data in a member typed `unknown` is of React's own code (a hook, a setter), which hands the object back to the project, or of another package's, which may read it whole and is said. A value of several functions takes the checker's one; `packageCode` has asked whether that is outside before. | `soundness/src/soundness/heldInUnknownMembers.tsx` |

### `analysis/packages/selected-types.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `lodashCall` | 1 | outside | Whether a call is of lodash (not lodash/fp), and of which function, for `mergesOnto` and for `fill(rows, todo)`: the path and name of the declaration the checker's signature names. A value of several functions takes the checker's one. Not probed for that: open. | `soundness/src/soundness/mergedIntoErrors.ts` |
| `mergesOnto` | 1 | outside, type | A call with data in its second argument and an object made before it in the first (`merge(copy, { author })`): the checker's signature names its declaration, and one of a library whose declared result is its first two parameters' types together (`TObject & TSource`) writes the data into the first: always lodash's, another library's where the result is thrown away. TACTIQL1007 is said at the data. Where the result of another library's is used it is taken for a copy and followed there. A value of several library functions takes the checker's one. Not probed for that: open. | `soundness/src/soundness/mergedIntoErrors.ts` |

### `analysis/packages/sinks.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `checkSerialized` | 1 | type | A type predicate or `asserts` looks at the data and does not copy it, so it is no serialization warning (a warning, not a selection). | `soundness/src/soundness/erased.ts` |

### `analysis/packages/generic-summaries.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `bodyRelations` | 1 | code | A function of the project that a generic helper's body hands the data to (`pluck(items, key)` in `pluckVia`): its own body is walked for what it reads, by the keys handed with it. A callee named by its declaration, or by a `const` of it, is followed; any other callee is followed to every function `functionsCalled` finds it can be (a method of a const object, each arm of a conditional), their effects together, and one that may be a parameter or a function out of sight stays unresolved, so the call is left to what selected before generic helpers were followed. In the walk of data typed loosely (`looseEffects`), a callee with no type parameter at that place whose parameter is typed loosely (`loosePlace`) is walked the same way, from that parameter. | `soundness/src/soundness/genericHelpers.ts` |

### `analysis/callbacks/expected-types.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `expectedAt` | 2 | type | The parameter type the checker's one declares for an input. For an element typed by React's own types (`React.FC<{ row?: any }>`, a class's `Component<any>`) that is their type parameter: what the element's signature puts there counts where it says nothing of the data. For a value of several, `spreadEach` also selects by each function's own parameter types. | `app/src/soundness/declared.ts` |

### `analysis/callbacks/passed-through.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `handedBackToPackage` | 1 | outside | Props spread into a package's element or call that are a parameter typed by that same package (react-select's `OptionProps` spread into its `components.Option`): the checker's signature's declaration names the element's package, and nothing is said of what the spread passes, as the package handed it: to a function literal written where the package is handed it, or to a function of the module that is not exported and that no code of the module calls or renders. A value of several functions takes the checker's one. Not probed for that: open. | `soundness/src/soundness/optionBack.tsx` |

### `analysis/callbacks/parameter-paths.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `spreadFunctions` | 1 | type | Structural selection by the checker's parameter types. Each function's own parameter types are selected by `spreadEach`, and one typed `any` is TACTIQL1160. | `soundness/src/soundness/valueCalleeSites.tsx` |

### `analysis/callbacks/feed-callbacks.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `contextPathsOf` | 1 | code | The checker's one hook. A hook that is a value of two reading two contexts is followed into both through `resolveCall` (`ContextEither` in valueCalleeSites.tsx). | `soundness/src/soundness/feedContextReaders.tsx` |
| `feedCalls` | 1 | code | The checker's one hook. A feed made by a value of two hooks is followed through `resolve` (the value's `feed`). Probed, no fixture: open. | `soundness/src/soundness/feedContext.tsx` |

### `analysis/callbacks/bound-callbacks.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `bindListedCallbacks` | 1 | type | The instantiated parameter type of a generic callee (`table<Row>(rows, columns)`). The function it binds to comes from `bindCallbacks`. | `app/src/soundness/columns.ts` |
| `spreadBinders` | 1 | type | As `spreadFunctions`, for the functions bound to a callback parameter (`bindersOf`), each one's fragments spread. | `soundness/src/soundness/callbackObjects.ts` |
| `passCallbacks` | 1 | code | The callee a callback parameter is handed to, for the declared type it is called with: the checker's one. Not probed for a value. | `soundness/src/soundness/registries.ts` |
| `bindCallbacks` | 4 | code | The project function callbacks are handed to, so its side finds them (`callbacksPassed`). A value of several that calls them with schema data is refused (see `callbackAt`). | `app/src/soundness/callbacks.ts` |

### `analysis/callbacks/function-values.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `mayBeProjectFunction` | 1 | outside | Every call signature of the value's type, not one: any declared in the project, or none, says it may be the project's. | `soundness/src/soundness/qa8ProtoLooseReader.ts` |
| `valueCallees` | 2 | code | The detector: compares the declaration with what the callee names (`functionsCalled`). | `soundness/src/soundness/valueCalleeSites.tsx` |
| `typeOnlyCallee` | 1 | code | The detector for a callee that names no function: a value, `list[i]`, `make()()`, a conditional, a loop's binding. | `soundness/src/soundness/valueCalleeSites.tsx` |

### `analysis/callbacks/called-values.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `spreadCallees` | 3 | code | Each function the value may be is spread (`spreadFunctions`), and one it cannot find is TACTIQL1055. The checker's one is skipped only when it is the one function found. | `soundness/src/soundness/valueCalleeSites.tsx` |
| `spreadTagged` | 2 | code | A tag of several components: each one's reads are spread, or TACTIQL1055. The checker's one is skipped only when it is the one found. A tag a function typed `any` returns is refused where it is passed (`untyped`). | `app/src/soundness/pickedComponentErrors.tsx` |

### `analysis/callbacks/unseen-code.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `unseenAt` | 1 | type | Wording of the error only, for an action's `run` or a callee with no declaration. | `app/src/soundness/declared.ts` |
| `blindCallee` | 1 | type | A callee typed `Function` (or `unknown` narrowed to it) or `(...args: any[]) => any` says nothing of the function that runs: schema data handed to it is TACTIQL1007 whatever else is read of it. The declared signature's parameters, of each call signature of the value's type. | `soundness/src/soundness/opaqueCalleeErrors.ts` |

### `analysis/callbacks/whole-reads.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `enumeratesArgument` | 2 | outside, type | Schema data handed whole to a library function (`keys(todo)`, `forOwn(todo, iteratee)`): the checker's signature names its declaration, whose generic signature says whether the result is built from every key of the data or a function handed beside it is called with each key or value (TACTIQL1351), or the result is the data or a copy of it, followed where it is read. A curried function another call made (`prop('text')(todo)`) is not looked at. A value of several library functions takes the checker's one. Not probed for that: open. | `soundness/src/soundness/libraryEnumerators.ts` |
| `libraryCopyUncached` | 2 | outside, type | Schema data handed to a library function whose declared result is built from the data's type parameter (`merge<T, S>(data: T, source: S): Merge<T, S>`, ramda's `mergeRight`, remeda's `set`): the checker's signature names its declaration, whose generic signature says the result is made from the data; the result the call gets, an object of the data's fields and of what is handed beside it, is a copy of the data, its reads followed onto it, or, reduced to `any` or an index signature, TACTIQL1352. A curried function another call made (`merge(source)(todo)`) is the checker's one. A value of several library functions takes the checker's one. Not probed for that: open. | `soundness/src/soundness/libraryCopies.ts` |
| `unrelatedCopy` | 1 | outside | The checker's signature of a library copy `libraryCopy` found typed with no field of the data, for the type its TACTIQL1352 names. | `soundness/src/soundness/libraryCopies.ts` |

### `analysis/callbacks/call-inputs.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `sinkInput` | 1 | type | Only whether the checker resolved a signature at all: an input with no parameter to land in is an error or read whole. | `soundness/src/soundness/opaqueHandoffErrors.ts` |

### `analysis/callbacks/loaded-components.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `isReactLazy` | 1 | outside | Only when the component's code loads, never what is fetched: a call that is not known to be React's `lazy()` has its own loader run beside the query, or none. | `soundness/src/soundness/lazyParents.tsx` |

### `analysis/callbacks/library-keys.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `libraryKeys` | 3 | outside, type | Schema data handed to a library at a position typed with a type parameter `T`: the generic signature the checker's one declares says which arguments of the same call name keys of `T` (see [Libraries that read fields by name](#libraries-that-read-fields-by-name)). A value of project functions is followed before this; a value of several library functions takes the checker's one. Not probed for that: open. A JSX element of a generic class component takes the construct signature of the tag's type that has type parameters, the checker's one (`classGrid.tsx`). | `soundness/src/soundness/libraryKeys.ts` |
| `keysOfCall` | 2 | outside, type | A method called on the call's result where that is a wrapper of the data (`_(todos).sortBy('text')`, `chain(todos)`) is the checker's one, and its declaration's interface ties its own type parameters to the data the same way. The call that made a curried function the data is handed to (`fp.sortBy<Todo>('text')(todos)` of lodash/fp) is the checker's one, its type parameters tied through the alias it returns, or through the function that declares it as its result where that call names keys itself (`prop('text')(todo)` of ramda and remeda). | `soundness/src/soundness/lodashFp.ts` |

### `analysis/spreads/actions.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `isExternalCall` | 1 | outside | Inside, as above. | `soundness/src/soundness/castIntoLibrary.ts` |
| `unbound` | 1 | outside | Whether `.bind` is `Function.prototype`'s (outside) or a `bind` the project declares. | `soundness/src/soundness/actionsBoundMethod.ts` |
| `transparentlyWrapped` | 1 | code | A higher-order component of the project that renders what it wraps. A callee that is a value (`valueBodies`, `typeOnlyCallee`) is none. | `app/src/soundness/pickedComponents.tsx` |

### `analysis/spreads/returned-items.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `packageCode` | 1 | outside | Whether a call runs a package's code: its declaration has no code and is not the language's, the runtime's, the generated module's or a `useAction()` run; then a spread handed to it is walked as its props or arguments, or said (`unreadArguments`, `spreadPassThrough`). A value of several functions takes the checker's one. Not probed for that: open. | `soundness/src/soundness/gridSpreadsErrors.tsx` |
| `tagComponent` | 1 | code | The props of the component a tag names, for `unreadUse`. A tag that is a value of several takes the checker's one. Not probed: open. A tag with no function (a class) or one without a body, declared in a package, takes no write of its props: a const handed there, or spread there (`gridSpreads.tsx` `Held`), is opened (`classGrid.tsx` `Held`). | `app/src/flows/columns.tsx` |

### `analysis/spreads/tag-spreads.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `spreadsForTag` | 1 | type | A tagged template is a call of its tag: each function the tag may be (`functionsCalled`) gets what each substitution passes, its strings first; a tag it cannot follow is TACTIQL1055. The signature only for a tag of no function found, a library's or one declared without a value: what its type says each parameter takes. | `soundness/src/soundness/taggedTemplateCalls.ts` |

### `analysis/spreads/handed-functions.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `registryHandedOut` | 3 | outside, type | Whether a list of functions is handed to code out of sight, and whether the callee is declared to take functions there. A value of project functions is inside: not handed out. Not probed. | `soundness/src/soundness/registryErrors.ts` |
| `nestedExpected` | 2 | type | The parameter type the checker's one declares for a value nested in an argument, before inference. Not probed for a value. | `soundness/src/soundness/nestedCallbacks.ts` |
| `spreadsByReference` | 1 | code | As `bindCallbacks`, for a function with fragments passed by reference. | `soundness/src/soundness/nestedCallbacks.ts` |
| `handedByName` | 2 | outside, type | A function declaration of the project given by name as a prop or a member to a call or element out of sight (`getOptionLabel={labelOf}` of react-select, `Option={TodoOption}` reading `props.data`, react-window 2's `rowComponent={TextRow}`), for `spreadHandedByName` and `libraryKeys`: the checker's signature's declaration, whose own type parameters the declared position must hand to the function's parameter (or that parameter's member), says the package calls it with what it is given beside it, and its fragments are spread there. A member the declared parameter does not name but takes through a type parameter whole (`(props: { index, style } & RowProps) => ...`) is handed from that member of the value given where the package types it by that parameter (`rowProps`, a mapped type over it; `rowWindow.tsx`); only where every read of the function is handed does the package's element or call need nothing more (no TACTIQL1352). A value of several functions takes the checker's one. Not probed for that: open. | `soundness/src/soundness/optionByName.tsx` |
| `looseCalledWithData` | 1 | outside, type | A function whose own parameters are typed loose (`matches({ done: true })`, `iteratee('text')`) handed where the call's declared parameter, or the parameter at that place of a sibling overload, takes a function of the data: TACTIQL1055, as a function of the data that cannot be followed. The checker's signature of the call; a value of several library functions takes its one. Not probed for that: open. | `soundness/src/soundness/lodashFormsErrors.ts` |
| `rowsHandedAt` | 1 | type | The parameters at which the checker's signature of a library call calls the function handed to it with schema data (`todos.map(f)`: `f(todo, index, todos)`). A value of several library functions takes its one. Not probed for that: open. | `soundness/src/soundness/byReferenceStructural.tsx` |
| `followHanded` | 1 | type | A function of the project handed by name where a call hands it rows is followed as if called with the row: its own parameter types select what they name (one typed unknown, the types it is cast to inside), any is TACTIQL1160. The checker's signature of the call gives the row's type at each parameter. | `soundness/src/soundness/byReferenceGeneric.tsx` |
| `followThroughGeneric` | 1 | type | A callee of the project generic in the data (`apply<T>(items: T[], fn: (item: T) => string)`): the checker's signature names its declaration, whose own parameter types tell which parameters of the function handed get the data handed alongside. A value of several project functions takes the checker's one. Not probed for that: open. | `soundness/src/soundness/byReferenceSignature.tsx` |
| `madeReads` | 1 | outside, type | A function another call made, handed where a call gives it schema data (`sortBy(todos, prop('text'))` of remeda): the checker's signature of the call that made it names its declaration, whose generic signature says which of its arguments name a key of the type parameter the made function takes. A value of several library functions takes the checker's one. Not probed for that: open. | `soundness/src/soundness/byReferenceMade.ts` |

### `analysis/spreads/call-spreads.ts`

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `spreadsFor` | 1 | code | The fragment slots of the checker's one only where no slot was decided by value (`slot && !slot.param`). `spreadCallees` has spread each before. | `soundness/src/soundness/heldCallbacks.ts` |

## Open

The rows whose value column says "open" or "Not probed" take the checker's one function and have no fixture for a value
of several.

None is known to be wrong. A fixture that shows one wrong moves it into the table with its fix.

A `cloneElement()` of the project counts for every element that may reach it (`staysAsWritten` in
`analysis/places/passed-arguments.ts`), and a package's where the element reaches the package, also through components of the
project (`elementReach` in `analysis/places/element-reach.ts`): a condition on a prop the package's JavaScript may set
(`project/package-clones.ts`) is then fetched (`clonedElements.test.ts`). A constant written on the element counts where the
package only hands on props of its own, as `Slot` does, which the element's win over. Known, and not said: a field argument
from a prop a package sets keeps the value written on the element or its default; a package whose code is not JavaScript under
`node_modules`; and Next.js's `<Link legacyBehavior>`, which sets `href` and handlers.

## The backstop: reads that land in no operation

A function handed on in a way no place above follows (a wrapper that calls it through a rest parameter typed by a type
parameter, an event bus that keeps handlers as `unknown`, an object of callbacks a generic function calls by key) gets
a fragment that nothing spreads. Its reads are in no document, and no place said so. `src/link/orphan-reads.ts` finds them
from the other end, once a whole check (`compiler.check()` with no files: `tactiql check`, `codegen --snapshot`,
`check --watch`) has linked every operation: a fragment no operation includes and no fragment spreads, of a function
the code hands on as a value, with a read that lands nowhere reached, is TACTIQL1020 at the function. It asks the
checker nothing (the IR, the reads' provenance and the syntax only), so it has no row in the table.

It stays quiet for what is not used yet, and so is not lost: a function or const nobody refers to (`void f` is no
use), an exported function or component nobody imports, a member a later one of the same name replaces, a member of a
held object no use reads, a class's method, a member written onto a prototype (run by its name, which the compiler
looks up), a function its callee writes over. It stays quiet where the data is followed another way: a read whose field
lands in an operation through the same function (a library's column read through its parameter), or in a query of a
module that imports what holds the function (`columnDefs={importedColumns}`). And it is not said twice: an error inside
the function, in what holds it, in the declaration of what it is handed to (in its module or the one it imports it
from, and the class of an instance it is a method of), or in a statement of a connected module (the module, its
importers, the project modules it imports and their importers) that names the function, what holds it or what it is
handed to.

A function called by its name in one component and handed on in another (`format(todo)` beside
`const text = wrap(format)`) has a fragment a query includes, and is lost only at the hand-over. That is said at the
hand-over, when it is in a function with queries or fragments of its own (where the data it is handed comes from) and
none of them includes the function's fragment or selects what it reads. A function the compiler spreads anywhere at a
place that is not a call of it by name (a hand-over it follows) is left alone there, unless that place is in the same
function.

A parameter typed by the plain values it reads (`(t: { text: string }) => ...`, an interface, a `Pick`, an intersection)
of a function handed to a place that calls it with schema data through a type parameter of a function of the project, or
a library's (a listener `(v: E[K]) => void` of a `Bus<{ pick: Todo }>`, a member of an object of callbacks `{ [key:
string]: (value: V) => string }`, a callback written in place for a library's list method) is read as that data
(`parameterDataType` in `analysis/owners/parameter-types.ts`): followed where the place gives it the data, or said here, as if it were
typed with the generated type. Its message offers the plain values only where they select: the function handed straight
(or in an object or list) to a function of the project that takes it at a type parameter of its own no other parameter
names (a wrapper, a debounce, a registry it makes of the functions), so that its type comes from the function. And data
handed to a generic function at a type the call writes (`formatAll<{ text: string }>(formats, todo)`) selects what that
type names (`instantiatedAt`), as one the function declares does. `orphanReadsStructural.tsx` and `structuralHanded.ts`
hold both.

A module compiled alone (a dev server, the editor) does not see every operation, and says nothing: right on a whole
check and silent in dev, never a false alarm. `orphanReadsErrors.tsx` holds a case of each hand-over,
used once and also called by name elsewhere; `orphanReadsQuiet.tsx` holds what stays quiet; `soundness.test.ts` holds the whole check of the
soundness project to exactly the first file's list, so a new fixture anywhere that gets TACTIQL1020 fails it.

## Summaries that follow calls through rings

A ring is functions that call each other (`request` -> `receive` -> `request`). These summaries follow calls into function
bodies. The table says how each one keeps a function it is still working on, and what a ring costs. The count tests
are in `test/scaling.test.ts` ("summarizes a ring of functions ... once per function"). Each compares a ring of 12
functions, each calling two others, with a ring of 4. The count must grow less than 4.5 times: linear is 3 times, and
following every path is 2^8 times.

| Summary | Kept | A function still being worked on | Ring cost | Count test |
| --- | --- | --- | --- | --- |
| `fieldWrites` | Each module keeps its functions’ completed summaries. | A recursive call writes what the previous round found. It also assumes a write under each parameter and `this` (`assumed`, which the write rule ignores). [FieldWriteCycles](src/analysis/field-writes.ts) shares provisional summaries across modules in one compiler, only within the same round and while each function they depend on is still in progress. Rounds stop when a pass finds no new writes or callbacks. Deeper than `RING_DEPTH` (4), a write can change anything under that path. | Linear, also with every function of the ring as an entry, and with a deeper object handed each round (`fieldSitesIn` 78 → 110 from 4 to 12; ran out of memory at 12). | `writes`, `writesEach`, `deepWrites`, `deepRuns`; soundness `fieldWritesRing.ts`, `fieldWritesRingLeak.ts`, `fieldWritesRingDeep.ts` |
| `callMayThrow` / `bodyMayThrow` | By body, and by call once final. | Taken not to throw; whatever was found with that waits until the walk that started the cycle ends, then gets its answer. Every function of a cycle reaches all the others, so they throw alike. | Linear. | `throws`; soundness `throwingRings.ts` |
| `returnedFunctions` (`callbacksIn` through calls) | By call. | What the call returns cannot be told (`unknown`: TACTIQL1055 at the call), as a recursion followed to `CALLS_DEEP` was. | Linear. | `returned` |
| `bindersOf` (`valueBodies`, `calleeBodies` of a parameter) | By function and parameter. | Each caller once in one search, `MAX_CALLBACK_HOPS` hops: past that, `overflow` (TACTIQL1055). | Linear for one search, quadratic over all the ring's parameters (`callSitesOf` 16 → 135 from 4 to 12). A ring of 12 handing a callback on is refused past 8 hops. Functions that hand each other the same object make fragments that spread each other on it: linked as one flat selection (`sameLevelCycle`), TACTIQL2002 only for a cycle through a field (`sameObjectRing.ts`). | `callbacks` (counts `calleeBodies`) |
| `returnedValues` / `propertyValues` | Not kept. | Depth-bounded (`depth`): past it, unknown. | Bounded by the depth, not by the ring. | none (measured: the same counts for 4, 8 and 12) |

## Libraries that read fields by name

Code outside the project (a package, the language's library, a `declare`) has no body to follow.
What it reads of schema data handed to it is taken from its declared parameter types, one rule per
kind of type, and what the types cannot answer is a diagnostic:

| The parameter's type | What is selected | Fixture |
| --- | --- | --- |
| Names the fields (an interface, an object type) | Those fields (`sink`), as before | `app/src/soundness/declared.ts` |
| Built from a type parameter `T` of the call (`List<T>`, `TData[]`) | What the same call hands the library in terms of `T`: a callback taking `T` is followed; a string literal (or a union of them, or a module constant) at a key position names a field, a dotted one a path; an array of literal strings is a path; an object literal under a type mapped over `T` names its keys. A key position is `T`, `keyof T`, a type parameter tied to `T` through an alias's arguments (`GetFieldType<TObject, TPath>`, conditional branches included), an alias applied to `T` (`ListIteratee<T>`), a union with `string` holding one (`(string & {}) \| keyof TData`), a template literal, a list of those. A string there not known until run time is TACTIQL1013; a field with arguments TACTIQL1007. A first name that is no field of the data is left to the library; a later segment of a path that is none is TACTIQL1013 at the string. | `soundness/src/soundness/libraryKeys.ts`, `libraryKeysErrors.ts`, `passThrough.ts` |
| Lets it read anything: `any`, `unknown`, `object`, `{}`, an index signature with such values, a list of those; given the data, or an object holding it in a property | Nothing: TACTIQL1352, with the data mapped to the fields the call names beside it (`dataKey="text"`) | `soundness/src/soundness/libraryAnyErrors.tsx`, `libraryKeysErrors.ts` |

A package's function that gives back its argument's type (`T → T`: valtio's `proxy<T extends
object>(value: T): T`, `<T extends Record<string, any>>(value: T): T`) is taken as parametric: what
the code reads of the result is followed, and what the package reads of the data inside is not seen
and is not a diagnostic, as for `Object.freeze`. A field the package enumerates that the code never
reads is not fetched: a limit, stated in the guide's assumptions. A function given the data at such
a type parameter that gives back anything else (`void`, `string`) is TACTIQL1352, as above. The
generated types are aliases of object types, so `T extends Record<string, unknown>` infers them and
`T → T` there is followed as well.

The rule ties key and data through the type parameter, so they may meet in different statements
(`const columns: ColumnDef<Todo>[]` at module level, handed with `data` to `useReactTable`). A const
is followed to its literal in this module or another (`importedRegistry`), where no module changes
what it holds (the host's `listWriter`). A value it cannot open (a parameter, a prop,
a call's result) is read by its type against the declared one: a union of literals at a key
position names each field; a string there (`accessorKey` of a `ColumnDef<Todo>[]` handed in) is
TACTIQL1013 at that value, naming the member that holds it; where the value's type also admits
functions the library calls with the rows (a `ColumnDef<Todo>[]` prop with its `cell`), one
TACTIQL1055 at the value names them, and the keys with them. Another module's list whose items may
hold functions that take the data is also TACTIQL1055 (`registryHandedOut`): the keys in it are
followed, the functions are not.

A function in such a value whose parameter holds the data's items, as `T` itself (`accessorFn: (row:
TData) => TValue`) or inside the library's own types (`cell: (info) => info.row.original.text`, a
comparator's `(a, b) => a.original.done`, a header's `ctx.table.getRowModel().rows`), reads the
data's items. Its parameters, and those of the functions written in it, are followed by their
types: through the library's members, methods and lists to an item, and from there each path of
fields is selected. A const of the function that keeps a value on the way (`const { row } =
info`) is followed the same way, and so is a function declaration of the module named in the value
(`cell: renderText`). An item, or a value that holds one, that goes anywhere else
(handed on, kept whole, returned, read by a computed key, a method of a list of objects) is
TACTIQL1001 with plain rows, once where something else says it already (TACTIQL1007). A function under
a key the type maps over `T` (`filterFn` in TanStack Table 9's column definitions, which are
intersections of each feature's types) is followed all the same. Each call the value is handed to
reads it for its own data: two tables of one const of columns select for both. A function handed
to the call itself is a callback, followed as any; items it returns are rows again
(`getSubRows`), TACTIQL1001. A helper the library makes (`const column = createColumnHelper<Todo>()`)
holds no data of a query when it is a const of the module, not exported, made by calls of a package
given no data, and every use is a call of one of its methods given none, also through a function
that names data declared outside it (`sealedHelper`, `handsData`), whose result goes only where
nothing puts data in it (`quietPlace`: a method call given none, a list or object that goes on the
same way, a package's function, a const used only so; not a `let`, a return, or project code). What
it makes (`column.columns([...])`, `column.display({ cell })`) is no list that lost data, and its
functions are followed where it meets the data. A helper some code may hand rows to keeps what it
says about them: `sealedHelperKept.tsx` has one export for each way, and each selects or is said.
(A read of rows put in such a helper is said by the usual paths too, before `sealedHelper` is
asked: turning each exclusion off one at a time silences none of them.) Fixtures: `soundness/src/soundness/libraryCallbackReach.tsx`,
`libraryCallbackReachErrors.tsx`, and the real TanStack Table 8 and 9 forms in
`libraries/src/libraries/` (compiled by `test/libraries.test.ts` against the packages'
declarations and React's). A string where the declared type takes
any `string` (lodash's `map(todos, 'author.name')`) names a field path when its first segment is a
field of the data. Columns the code makes beside the data (literals, functions, a const of this
module, `useMemo` of them, a library call given none of the project's functions: `helper.accessor
('text')`) hold no data, so they are not data handed on (`madeColumns`). A library call given a
function (`helper.accessor((todo) => ...)`) is not one: the function is called where the column
meets the table, and the handoff stays what its TACTIQL1001 points at. Fixtures:
`soundness/src/soundness/libraryColumnsMade.tsx`, `libraryColumnsMadeErrors.tsx`.

A JSX element of a generic class component (`class Grid<TData> extends Component<GridProps<TData>>`,
as AG Grid declares it) resolves to `Component`'s constructor, whose type parameters are not the
row's. The tag's construct signature that has type parameters is the checker's one: its type
parameters are taken from the element or inferred, and the props are walked as a generic function
component's. A const handed to a prop of a package's component (a class, or a function without a
body) is not taken for a list the component may write: it is opened as if written in place. A key
typed by a path type (`field: 'author.name'`) selects the path, and a number after a list field
steps into its items (`'author.todos.0'`). A function at a member the library types `any`
(`cellRenderer`) is followed when its parameter's annotation carries the rows (`(params:
CellParams<Todo>) => ...`, or a component of the module whose props do), and is TACTIQL1352 where it
is given otherwise. A function of another module there, or at a member whose type hands it the
rows (`cell: otherText`), is TACTIQL1055 at its name: its reads are not followed into its module.
A function in another module's list (`columnDefs={importedColumns}`) is followed for what it
selects; what it reads that is not followed (a row handed on, a parameter typed `any`) is one
TACTIQL1055 at the name that hands the list here, unless `registryHandedOut`'s stands there already:
a report at the function's own nodes would be placed in this module's text. A type the library
wraps in `NoInfer` (react-data-grid's `columns: readonly Column<NoInfer<R>>[]`, which gives a
function written in the element `NoInfer<Todo>` rows) is the type it wraps, and so is a mapped type
whose keys are every field of the row and whose values are those fields (`Readonly<R>`,
`Partial<R>`, `{ [K in keyof R]: R[K] }` of a `Simplify<R>`); one that keeps some (`Pick`),
renames them (`as`), or maps them to other values (`{ [K in keyof R]?: boolean }`,
`Record<string, R>`) is not. Where such a type is made (`pick(todo, ...)` of lodash, typed
`Partial<T>` when `todo` may be null) it is still a part of the schema type. Fixtures:
`soundness/src/soundness/classGrid.tsx`, `classGridErrors.tsx`, `dataGrid.tsx`, `dataGridErrors.tsx`,
`libraryMarkers.tsx`.

Props a library's element gets in a spread are walked as if written as props, where the spread's
object is written in this module (in place, or a const no code writes, nested spreads followed):
a later prop or spread takes the place of an earlier one, and rows it replaces select nothing of
the columns. A spread the compiler cannot read is read by its type against the props' type, and
what of the schema data it holds is not seen is TACTIQL1007 at it (a parameter of the whole props)
or TACTIQL1055 at the columns (a parameter of them); the rows of a component's rest parameter
(`{ title, ...rest }`) are its callers', and are walked where the columns are. A library call's
arguments spread from a list written in this module are walked at their places; a spread of one
that is not (a parameter, `sortBy(...args)`) holding schema data is TACTIQL1007 at it, with the
arguments one by one. A function the language declares (`list.push(...todos)`) is followed where
the list is. Fixtures: `soundness/src/soundness/gridSpreads.tsx`, `gridSpreadsErrors.tsx`.

A const declared without a value in a package and typed by call signatures (MUI X's `declare const
DataGrid: DataGridComponent`) is a package's component, as a declared function is: a const handed to
its props is opened. A member of a package's type used as a tag is the one component its type
names; of an object a package made of the data (`<table.FlexRender cell={cell} />` of TanStack
Table 9), what it is given is the object's own, whose columns are followed where the object is
made, so nothing is said of it. A component that spreads its props whole (`<DataGrid {...props}
/>`) says what it cannot hand on at the spread; its callers' props are not said again. Fixtures:
`soundness/src/soundness/wideGrid.tsx`, `wideGridErrors.tsx`; `libraries/src/libraries/tableV9.tsx`.

A key position is also found by the declaration's shape where the type parameter does not reach
it: a parameter whose type is a union of `string`, `number` and `symbol` (lodash's `PropertyName`,
`PropertyPath`), where some overload of the same function has a key of `T` at that place
(`sumBy`, `maxBy`, `uniqBy`), or beside a function taking `T` in the same union (`ValueIteratee<T>`).
There is no list of names. A method called on the call's result, where that is a wrapper declared
out of sight that holds the data (`_(todos)`, `chain(todos)`: lodash's `Collection<T>`), is walked
the same way, with the wrapper interface's type parameters tied, up to a method that returns
something else (`.value()`). A function whose own parameters are typed loose (`matches(...)`,
`property(...)`, `iteratee(...)` return `(value: any) => ...`), at a place where the call's
declaration, or a sibling overload's, takes a function of the data, is TACTIQL1055
(`looseCalledWithData`). A record that the library builds from the data (`Dictionary<T[]>` of
`groupBy`, `keyBy`'s, a `reduce` into `Record<string, Todo[]>`) is not data. Its values are, so a
read of them is selected, and `Object.keys` or `Object.entries` of it is not TACTIQL1351. A part of
a schema type (`omit`'s and `pick`'s `PartialObject<T>`, `Pick<T, K>`) is the data as far as
TACTIQL1351 is concerned (`partOfSchemaType`). A `pick` of only leaf fields, of data that is not
nullable, handed to `JSON.stringify` selects them (`wholePart`). On data that may be null,
`pick` returns `PartialObject<T>`, the type `omit` returns, so the two cannot be told apart, and
TACTIQL1351 stays. Its help says to check the data first (`todo && JSON.stringify(pick(todo, [...]))`)
where an overload of the same function takes the data only when it is not null and the data is a
name that `&&` narrows (`pickedOfNullable`).

lodash/fp's curried forms take the keys first and the data in the function they return
(`fp.sortBy<Todo>('text')(todos)`, typed `LodashSortBy1x1<T>`): the call that made the function,
written in place or held in a const of this module (`curriedSource`), names the keys in terms of its
type parameters, which the alias it returns passes on to the data's. One made in another module is
TACTIQL1013 by name, and so is a composition (`flow`, `compose`) whose steps name keys: the data meets
them only when the composed function runs; the message names the keys and the forms that hand the
key and the data to one call. Fixtures: `soundness/src/soundness/lodashFp.ts`, `lodashFpErrors.ts`.

A library component declared as a `const` without a value (`declare const Bar: <T>(props: BarProps<T>) =>
JSX.Element`, as recharts 3 declares its components) is the one component its type names, as a
declared function is. Its props are read as a call's arguments are: `<Pie data={todos} dataKey="done"
nameKey="text">` selects both keys, each typed `DataKey<DataPointType>` with the element's own
`DataPointType`, and a function there (`dataKey={(todo) => todo.tags.length}`) is followed. Children
read what the element holds by keys of their own: `<Bar dataKey="done">` in `<BarChart data={todos}>`
is typed by `Bar`'s own type parameter, which nothing ties to the chart's. The element and its
children are accounted for prop by prop (`childInstancesOf`, `analysis/children-columns.ts`): a key written
out (`dataKey="done"`, PrimeReact's `field="title"`, `sortField`, `globalFilterFields={['title']}`)
selects its field; what renders, a DOM attribute (`fill`, `className`) or a value that cannot carry a
string reads nothing; a key known only at run time is TACTIQL1013; a function given a row, a spread it
cannot read, a component of the project, or a string prop it cannot place is TACTIQL1352 at the
chart's data naming that prop, with plain rows of the fields as the fix (`childColumns.tsx`,
`childColumnsErrors.tsx`). The fixtures use a copy of recharts' declarations, held to the package by
`test/rechartsTypes.test.ts` (a manual check, see CONTRIBUTING): `soundness/src/soundness/rechartsCharts.tsx`,
`rechartsChartsErrors.tsx`. Fixtures, compiled against `@types/lodash` and `@types/lodash-es` as published (devDependencies of
this package): `soundness/src/soundness/lodashForms.ts`, `lodashEsForms.tsx`,
`lodashFormsErrors.ts`.

Quiet where the declared type says "anything" but the code only compares, keeps, converts or prints
the reference (`QUIET_ANY_CALLEES` in `analysis/analyze-tables.ts`, an explicit list of the language's built-ins;
there is no list for third-party libraries):

- `Object.is`, `Array.isArray`, `Object.freeze`, `isFrozen`, `seal`, `isSealed`,
  `preventExtensions`, `isExtensible`, `getPrototypeOf`; `String`, `Number`, `Boolean`, `isNaN`,
  `isFinite`; `alert`, `confirm`, `queueMicrotask`; `register`, `unregister` (a
  `FinalizationRegistry`'s);
- `console.*`: prints what was fetched; TACTIQL1096 warns when nothing else reads the data;
- React's and Preact's hooks that do not suspend (`useMemo`, `useEffect`, ... their dependency lists);
- `.call()`, `.apply()`, `.bind()`, `Reflect.apply()`, `Reflect.construct()`: the data goes to the
  function they run, followed or refused as that function;
- TACTIQL1351's functions (`JSON.stringify`, `Object.keys`, ...): that code says it.
- a declared type guard or assertion (`isComment(value: unknown): value is Comment`): it tells what the
  value is, and a read it guards is selected on the type it narrows to.

`new Set(todos)`, `set.has`, `map.set`, `includes`, `indexOf`, a `WeakMap`'s key and a JSX `key`
take a type parameter or a primitive, not "anything", and read no field.

A form a package makes of the data (react-hook-form's `useForm`, see `formMadeUncached`) reads the data by
the paths the code gives its methods (`register('text')`, `watch('author.name')`, `useWatch({ control,
name })`) and gives values back (`getValues()`, `handleSubmit`'s values, `field.value`, `useFieldArray`'s
fields): what it shows is a field at a path the code wrote. That is the assumption, and it is taken only
where the package's own types say so: a method that takes a path of the values' members. Each path selects
its field on every piece of data the form is given (`defaultValues`, `values`, `reset(todo)`; an object made
of spreads gives each spread the paths its type has; data given beside one path, `setValue('author',
todo.author)`, takes the paths below it); a path known only at run time is TACTIQL1013; what
comes back is the data at the call's one path or whole, by its type, and a value it gives that holds data
the compiler cannot place (`any`, a list of several paths) is TACTIQL1001 where it is read. The form is
followed only through `const`s of this module, its methods called, a hook's list of dependencies, and a
package's call or element given a part of it beside a path. A function a method is given is followed when it
is written there or is a function of this module given only to that form (`handleSubmit(save)`); anything
else (`<FormProvider {...form}>`, a component or hook of the app, `useRef`, a function of its options given
the values and not written there, such as a `resolver`, a function given to a method that comes from the
props or is called elsewhere too, or a function that gives it the data) keeps TACTIQL1352 at the data, naming where it
went. Fixtures: `libraries/src/libraries/forms.tsx` and `formsOut.tsx`, against the real package.

## Data a generic function of the project takes: where it came from, not its declared type

Inside a function of the project generic in what it takes (`<T>`, `<T extends object>`), the data's declared type is
`T`, which names no field of the schema type the caller handed it. So what the body does with the data is decided by
where the data came from, the caller's query, and never by `T`. `followGeneric` walks the body from each place the data
arrives (`genericEffects`) and selects what it reads on the caller's data. A use the walk cannot follow is said, not left
to the declared type.

| Where the function takes the data | Where the walk starts | Pinned by |
| --- | --- | --- |
| `x: T`, `items: readonly T[]`, `...items: T[]` | the parameter (`genericFlow`) | `genericHelpers.ts`, `genericUnbound.tsx` |
| `make: () => T`, `source: { make: () => T }`, `() => Promise<T>` | each call, each awaited call (`calledFlow`) | `genericMade.tsx`, `genericMadeSaid.tsx` |
| `x: Promise<T>` | each `await x` (`awaitedFlow`) | `genericUnboundSent.tsx` |
| `byId: Record<string, T>`, written out in the call | each value read, `byId[id]`, `Object.values(byId)` (`valuesFlow`) | `genericUnbound.tsx` |
| a component's prop or an object's member typed `T` or `T[]` (`{ item: T }`, `{ row: T }`) | each read of that member (`heldFlow`) | `genericUnbound.tsx` |
| a class component's props (`this.props.todo`) | the class's own TACTIQL1001, where the walk finds a use | `genericClassProps.tsx` |

What the walk leaves (`unfollowedByType`):

- Handed to code out of sight: what a library names of it (`get`'s path, `pick`'s keys) is selected on the caller's
  data; anything else is TACTIQL1352.
- Kept by a hook or a type guard: nothing is read, nothing is said.
- Any other use (`Map.groupBy(rows, …)`, the data in a tuple the function returns, a callback's result): the rest of the
  analysis, which follows what the function returns to the caller's data (`heldCallbacks.ts`, `deeperFlows.ts`).

A type built of such a `T` that no walk starts from (`pair: readonly [T, number]`, `Map<string, T>`, `Set<T>`), where
the function's declared result names no `T` and the data there is not `any` (TACTIQL1160): TACTIQL1007 at the call
(`fieldlessParameterIn`, `genericUnboundSent.tsx`). This is also said where the body reads nothing of the data there. A
record of `T` built before the call, not written out in it, is TACTIQL1007 too. A function that returns its `T`
(`swap(pair)`, `identity<Shelf>(shelf)`) hands the data back to the caller, where what is read of it is followed.
Where the body of such a function also puts what it holds into another parameter, something made outside it, or JSON,
that is TACTIQL1007 (`putAway`). A parameter that holds its `T` in a member (`connection: { edges: readonly { node: T }[] }`)
stands for what the caller passes (`holdsGenericData`): a member returned of it is that member of the caller's data, and a
returned value of a type naming `T` that nothing traces to a parameter makes the result untraceable (`summarize`;
`connectionHelpers.ts`, `connectionHelpersErrors.ts`).

Data whose schema objects a function gets as fragments of its members (`row: Pick<Todo, 'text' | 'author'>`, `props: {
todo: Todo }`, a prop so typed) has no fragment for itself, so what code out of sight reads of it below a member is in
none. Handed whole to a package's code that may read below a member (a path or key naming one, a key the compiler cannot
read, a table's rows), it is TACTIQL1007 at the parameter (`memberHandOut`), or at the caller's data where a generic
function of the project hands it on (`reachesMembers`). A class component's props so typed are its TACTIQL1001 there.
Keys that name only other fields (`get(row, 'text')`) read what the type names, which is selected
(`memberPathsHanded.tsx`).

**Kept** (the declared type decides, and why that is sound):

- The gates on `carriedAt` or `typeHolds` elsewhere in the analysis act on instantiated types in the module that owns
  the data. Data typed by a `T` exists only inside generic bodies, and the walk above decides those for each caller.
- Under a constraint that names fields (`<T extends { text: string }>`), the body can read only those fields through `T`.
  Uses the walk leaves there select the constraint's fields.
- Data typed loosely (`unknown`, `object`) goes to the loose walk (`followLoose`). `any` is TACTIQL1160. A cast is
  TACTIQL1215 or selects what it casts to.

## The write rule: what is followed and what is assumed

An argument of a query is computed where the query starts. A write between that and the read that lands on the
value read is TACTIQL1004 (must-alias: the same place, see `placeOf`). The writes come from `fieldSitesIn`: the code of
the function itself, and what each call there writes. A guard is widened by any write that may reach it (may-alias,
`guardWrite`), and by a call it cannot see into (`opaqueCall`).

**Followed** (each a write the rule sees, at the call):

| What the call runs | What it writes | Pinned by |
| --- | --- | --- |
| A project function | Its summary (`fieldWrites`): under each parameter on the argument, under `this` on the receiver, a module binding by name. | `writeAxesErrors.ts`, `fieldWritesRingLeak.ts`, `fieldWritesRingDeep.ts` |
| A callback it is handed and runs | What the callback writes under its parameters, on what the helper runs it with (`HandedRun`): called directly, through a property, with `.call`, handed on to another project function or an array method, in a loop, later (after an `await`, in a closure, in a generator). | `callbackParamWrites.ts`, `callbacksRunErrors.ts` |
| Every function the callee may be | The callee's functions as reads find them (`valueCallees`), not the checker's one; a `const` of a call's returned function; `f.bind(self, a)` (bound arguments first). | `callbackNeighbours.ts`, `boundWriteErrors.ts`, the matrix's `writes_*` cells |
| A tagged template (`tag\`${p}\``) | Its tag's functions, as a call's: the strings first, then each substitution (`tagWrites`); a tag it cannot follow may write any property of each substitution. A tag a function is handed runs as a call of it (`HandedRun`). | `taggedTemplateWrites.ts`, the matrix's `writes_*_tagged` cells |
| A function the compiler cannot follow: typed any, an element of a list, a property a library type declares, one a parameter of another function holds | Any property of each object it is handed (`unfollowedWrites`). | `callbackNeighbours.ts` `StoredThenRun`, the matrix's `writes_anyTyped_*`, `writes_unresolved_*` |

**Assumed** (what the rule does not see, and what covers it):

- **A library's function handed the object** (`libApply(p, (inner) => inner.n++)`, immer's `produce(state, ...)`): taken
  to write nothing the argument reads. The development check compares the value at the read and throws. Refusing it
  would refuse `produce`, whose callback gets a draft. (`callbackNeighboursCaught.ts` `LibraryHelper`.)
- **A function a parameter of the query's own function holds** (`props.onSelect(p)`, a `helper: any` parameter): the
  development check, in that function. Its callers follow what they pass there (`HandedRun`). Counting it as a write of
  anything costs false errors in ordinary code (`fixtures/app` `argumentObjects.tsx`), and refuses the fixtures that pin
  the check (`link/verify.ts`, `verifyExact.ts`). (`callbackNeighboursCaught.ts` `AnyHelper`.)
- **A ring of functions:** a function in progress is assumed to write anything under its parameters, which the rule
  does not count (`assumed`), plus what the rounds of its summary found so far: its summary is made again until a round
  finds no more. Four steps below a parameter (`RING_DEPTH`), what a ring writes or runs a callback with is anything
  there, so a ring that hands a deeper object each round (`walkB(box.child)`) writes every object below `p`: a read
  five steps down is refused too (`fieldWritesRingDeep.ts`). A ring writing under another property than the one read
  compiles (`fieldWritesRingDeepFine.ts`).
- **A setter, a parameter's default, `arguments`**: the development check (`callbacksCaught.ts`).

The oracle matrix holds the family: `writeCells` (`test/oracleCells.ts`) puts two writer callbacks in every container and
runs one by every way, one read per cell. A cell that compiles is a writer the rule did not see.

## The throw rule: a closed list

A value that may throw other than on a missing object (`1n / divisor`, `'n' in p.o`) is computed where the query starts
only where nothing run between that and its read may throw first: evaluated early, it would throw its own error in place
of the code's. One model says what may throw, for the value (`throwsOtherwise`), the statements before it
(`throwingCallIn`) and the functions they call (`bodyMayThrow`): `codeMayThrow`. It lists the kinds that cannot throw
by themselves; any other kind may, so a kind the list misses is refused, not hoisted.

| Cannot throw | On what |
| --- | --- |
| Identifiers, literals, `this`, types, a function or arrow (made, not run), JSX | anything |
| `( )`, `as`, `satisfies`, `!`, `typeof`, `void`, `!x`, `? :`, `&&`, `\|\|`, `??`, `,`, `===`, `!==`, `=`, `&&=`, `\|\|=`, `??=` | anything |
| Object and array literals, blocks, `if`, loops, `switch`, `try`, `return`, `break`, `const` | anything |
| A template's `${x}`, `+`, `-`, `*`, `<`, shifts, bitwise operators, unary `-`, `~`, `++`, a computed key | a primitive (not a symbol where it becomes a number or a string); an object runs its `valueOf` or `toString` |
| `/`, `%`, `**` | numbers; a bigint only by a literal that is not zero |
| `==`, `!=` | `null` or the global `undefined` on one side (a binding named `undefined` is not it: `isGlobalObject`); otherwise primitives |
| `[...x]`, `f(...x)`, `for (... of x)`, `const [a] = x` | a list (the library's `Array`, not a class of the project that extends it), a string, a library's `Set`, `Map` or what their methods return (`QUIET_ITERABLES`) |
| `const { a } = x` | what is there by its type, not by `x!` or an element of a list (as `readOfMissing`) |
| `'k' in x` | an object by its type, or proved one by `typeof x === 'object'` (and `x &&`) to its left |
| A property read or assignment: `o.p`, `o['p']`, `o[key]`, `{ ...o }`, `const { p, ...rest } = o`, `({ p } = o)` | anything, but a getter or setter of the project runs: the one of each property named (by a constant's key too), any of the type's where the key is not known, an object's own for a spread or a rest element, not a class's, which are its prototype's (`accessorMayThrow`, `propertiesMayThrow`) |
| A call, `new`, a tag | as `callMayThrow`: the function's code, and a parameter's default where the call leaves the argument out or may pass `undefined` by its type (`defaultsMayThrow`) |
| A call in a hoisted value: a signal's read, or one of the language's conversions that cannot throw (`pureCall`: `Number(x)`, `parseInt(x)`, `Math.max(a, b)`, `text.trim()`, by `PURE_GLOBALS`, `QUIET_PRIMITIVE_METHODS`) | strings, numbers, booleans, null or undefined by their declared types; a bigint may throw, and so may the other conversions on anything (`n.toFixed(digits)`, `BigInt(text)`, `encodeURIComponent(text)`) |
| A hook of React's or Preact's that does not suspend (`useState`, `useMemo`, `useRef`, `useEffect`, ... not `use()`), imported from the library | what it runs during the call: `useMemo`'s function, `useState`'s initializer, `useReducer`'s `init`, `useSyncExternalStore`'s snapshot (`libraryHook`) |

What may throw: `instanceof`, `delete`, `await`, `yield`, a class, a decorator, `using`, `for await`, a pattern in a
`catch`, `with`, and the kinds above on anything else, including a value typed `any` or `unknown`, or a type parameter
by its constraint. In the code before the value, a `throw` and an `if` that exits are guards (`guardsOnPath`).

**Assumed:**
- **A proxy** is not handed where a type is declared: its traps would make any property read, and `in`, throw.
  `throwingAccessorQuiet.ts` `ConstantIn` compiles by this.
- **A binding read before its declaration** (`let`'s temporal dead zone) is TypeScript's to report.
- **A library's iterator** (`Array`, `Set`, `Map`) is the language's, not patched.
- **A library type the project adds to** (`declare global { interface Map<K, V> { ... } }`, a member or an overload in
  such an interface) is still the library's: an interface adds types, not code (`libraryType`, and `outOfSight` for any
  declaration out of sight). The library's own members patched (`Map.prototype.get = ...`) are outside the model: a
  call runs what the library declares. `libraryAugmented.ts` compiles by this, and with it every fixture of the
  soundness project. A member only the project's interface declares (`interface ReadonlyArray<T> { firstDone(): T }`)
  has its code in a patched prototype the compiler does not see: read or called on schema data, a getter, a method,
  one handed a callback, it is TACTIQL1007 at the access (`reportAddedMember`, `libraryAugmentedErrors.ts`).
- **An accessor added at runtime** (`Object.defineProperty(list, '0', { get })`, on an index or any property) is outside
  the model, like a patched prototype: a property read runs what the value's type declares.
  `throwingAccessorQuiet.ts` `DefinedIndexGetter` compiles by this.
- **The language's globals are the language's** (`Number`, `Math`, `parseInt`, `String.prototype.trim`, ...): a conversion in an
  argument is computed where the query starts (`pureCall`) when no binding of the module has its name and the module assigns
  nothing to it or through it (`Math.max = f`, `globalThis.Number = f`, `String.prototype.trim = f`). Another module's
  assignment is outside the model, like a patched prototype. A fragment argument the caller computes names a global by
  `globalThis` (`globalThis.Number(size)`), so a binding of the caller's module cannot stand in for it.
  `pureConversionsErrors.ts` (ImpureShadowed) is refused by this.
- **A hook throws only outside a render**, where the program is broken either way: React's and Preact's own hooks that
  do not suspend are quiet when their arguments are, and what they run during the call is walked. A hook of the
  project's is followed as any function; one declared without code, or `use()`, may throw.

The oracle matrix holds the family: `throwCells` runs each kind that may throw (12) before the value, in the cell, in a
function it calls, in a parameter's default of one, in a ring of two: each is refused. The same kinds on what they
cannot throw on (12) compile.

## What the compiled code evaluates again

A getter or a call in a source expression the output writes a second time runs twice, and may answer otherwise the
second time. Each place, with its test:

- **A guard before the call that starts the query** (an early return, `&&`, `? :` around the call) held when it
  started: no variable, read once (`heldAtStart`; `guardHeldAtStart.ts` usePreviousGuard, useTernaryGuard,
  usePlainGuard). Nor is it a condition of a value passed under it (`hoistContext`; usePassedUnderHeldGuard).
- **A guard after the call** is evaluated in the call (`!!(open)`) and where the code tests it: the query needs it
  before the code runs. One that reads a getter (`readsGetter`, not a signal's `value`) is not written into the call,
  and what it guards is fetched whatever it answers (useGetterAfterStart). A getter typed as a plain property is out of
  sight: the development check throws at the read the request left out (usePropertyAfterStart).
- **A value passed for a field argument** (`count(todo, settings.first)`) is copied into the call and still passed
  where it is written. A getter in it that may throw runs there only where its guards hold (usePassedUnderLaterGuard);
  one that answers otherwise is caught by the development check (`verifyArguments`), which compares the value at the
  read with the one sent.
- **A conversion of the language's** in a guard or an argument (`Boolean(show)`, `Number(limit)`, `pureCall`) reads
  nothing but the primitives it is given: evaluated in the call and again where the code reads it, it answers the same
  (`pureConversions.ts`, PureGuard).
- **`$tactiqlVerify(...)`**, in development builds only, writes a field's arguments again at the read to compare them
  with what was sent (`verifyNames.ts`, `verifyExact.ts`).
- **`startQuery(object)`** reads the object's key twice (`id:` and `keyed:`) off one value: an identifier, or any other
  expression bound once (`againObjectOnce.ts`; `again.test.ts`, the coalesced and conditional objects).

Written once: a field argument (moved into the call, not copied), a mutation's passthrough input (bound once), a
definition's parameter (destructured once in `variables`), a page's variables (computed per page, as the source does).

## The test

[`test/soundnessSites.test.ts`](test/soundnessSites.test.ts) checks three things:

1. **The sites match the table.** It scans every `.ts` file under `src/` for the patterns above and counts sites per
   method (or function) in each file. That count must equal the table's `Sites`, row for row,
   under the file's heading. A new site in any file in a method without a row fails, and so does a
   site added to or removed from a row's method.
2. **Each fixture is in a test.** The file named under `Pinned by` must exist, and its name must
   appear in a test file other than this one.
3. **Each fixture reaches its site.** It copies `src/` to `test/.scratch`, puts a call before each
   site in every file that has one, and compiles each row's fixture with that copy (typescript
   backend only). It also runs `tactiql why` where the row says so. Each row's method must have
   run while its fixture was analyzed: the module a function of the analysis is given (`mod`), or,
   for a site in no such function, the fixture being compiled.

**What it costs to keep:**

- **A new site**: a row under its file's heading (method, count, what it takes, what a value
  does) and a fixture that reaches it. A file's first site also needs the heading. Without a fixture, the row cannot pass check 3.
- **A site moved to another method**: the two counts change, and so does the row's fixture if it
  no longer reaches the site.
- **A renamed method**: its row's name.
- **Run time**: one copy of `src/` and the compilation of the pinned fixtures, in four projects
  (app, soundness, live, libraries), on one backend. About fifteen seconds alone on a quiet
  machine.
- **What it does not check**: that the value column is true. That is what each row's fixture
  and the soundness tests it names are for. The test only keeps the list complete and each row
  reachable.

# What one module's analysis reads of other files

The analysis of a module M learns about another file F in five ways. Each one decides what M's
output must be compiled again for. A kept analysis may be reused only if every read below is
either recorded as an answer or makes M depend on F's text.

- **type**: M hands a declaration of F to the checker and uses the type it answers. F's declaration
  emit holds what such an answer can depend on.
- **path**: M reads only where a declaration is: its file, whether that file is a library's
  (`isExternalPath`), whether it is the generated schema module. A declaration moving to
  another file changes the answer; an edit inside F does not.
- **identity**: M compares a node of F with another node (`same`, `keyOf`), both from the same
  program. The answer holds within one program. A key made from it holds F's positions, so
  it must never outlive the program.
- **host**: M asks the compiler through `AnalysisHost`, the analysis of F answers, and `hostFor`
  records what was asked (the table [The host](#the-host) below).
- **nodes**: M reads F's syntax directly. That includes a const's initializer, a function's body
  or parameters, a parameter's default, a declaration's kind, whether a binding is `let`, and
  type syntax. Declaration emit does not hold most of these (`export const page = { first:
  10 }` emits `{ first: number }`). The frames of text-reads.ts record each of them, where the
  checker hands the node out. A bundler that asks what changed (`BuildSession.changed`) compiles
  M again when an edit changes a file recorded there, or changes what a file in M's import closure
  declares. The others go by `depends.files`: the text of every file in the import closures of M
  and of the modules it reached.

**own** marks a site whose declaration is checked to be in M, or cannot be anywhere else (a
parameter or binding of M's own code). **mixed** marks a method with sites of more than one kind.

The two gateways, `declarationOf` and `calleeFunction`, hand any file's node to their callers.
Each caller has its own row, which says what it reads of that node. Rows marked "a message
only" or "a fix only" change a diagnostic's text or a recipe, not a document.

## The reads

A **site** here is a line of a file of the analysis or of `src/analysis/builtins.ts` (see [Holding
the reads to the code](#holding-the-reads-to-the-code)), outside a comment, that reads
`.declarations`, `valueDeclaration` or `.declaration`, that calls `declarationOf(` or
`calleeFunction(`, or that resolves a handle to its node (`.resolve()`), so a helper handed a
declaration has a row of its own. A line reading a `VariableDeclarationList`'s `.declarations`
(syntax of M itself) is not a site, nor one resolving a handle that `symbolReferences` or
`getReferencesToSymbolInFile` gave. Sites are counted per method, as in [The table](#the-table).

Those handles are not always in M's own file. `symbolReferences(symbol)` answers in M's file, but
`usesOf`, `unreadUse` (its `unreadThrough`) and `propUse` pass the file of the binding they start from,
and that binding may be another module's: the parameter of an imported function, or the props of
an imported component, that M hands a value to. Then the references resolved are that file's
nodes, and M's analysis has read that file's text: a **nodes** read, by the definition above,
though no row counts it. `columnsChangedElsewhere.tsx` in the soundness fixture project is one:
whether its columns get TACTIQL1055 depends on what `ColumnAdder` and `addColumn`, in another
module, do with them (`propUse` and `unreadThrough`). `usesOf` crosses files in many fixtures
(`dataGridErrors.tsx` into `dataGridColumns.ts`). That file is in the import closure of M or of
a module it reached, so `depends.files` covers its text; M's frame records it too, as every node
the checker hands out. `update` drops every analysis.

| Method | Sites | Reads | What it reads of another file |
| --- | --- | --- | --- |
| `declarationKeys` | 1 | path | each declaration's path and index |
| `isLocalBinding` | 2 | own |  |
| `declarationOf` | 3 | nodes | the gateway: the declaration of a name, in whichever file it is; each caller says what it reads of it |
| `isExternalCallLike` | 1 | path |  |
| `packageCode` | 2 | mixed | whether the callee's file is a package's and not the language's library, the runtime or the generated module (path); whether its declaration is a `useAction()` run (nodes) |
| `castTypesOfParameter` | 1 | nodes | the body of a function handed schema data, in whichever file it is, for the casts of its parameter typed unknown |
| `followThroughGeneric` | 1 | type | the declared signature of the project callee a call resolves to |
| `followCalledGeneric` | 3 | nodes | the declaration of a name handed as the function (a function, a const holding a function or an object written out), and the body of the generic callee the call resolves to, in whichever file it is |
| `followCalledInto` | 1 | nodes | the declaration of a const handed as an object written out with the method (`source: { make: () => T }`) |
| `unfollowedByType` | 1 | nodes | the declaration of the function a use of the data is handed to in a generic function's body, for whether the project declares it without a body (`declare function send(value: unknown): void`), in whichever file it is |
| `builtinCalled` | 2 | path | whether a callee and its receiver are declared in the standard library (`lib.*.d.ts`), for what a generic helper's body does with the data |
| `bodyRelations` | 3 | mixed | the body of a project function a generic helper hands the data to, in whichever file it is (nodes, through `calleeFunction` and the callee's name); whether `Boolean` is the standard library's (path) |
| `getterDefaults` | 1 | own | the binding of a local getter and defaults on the way to it in a destructuring pattern |
| `restGetter` | 1 | own | whether the indexed tuple is a rest parameter of this function |
| `returnedTypes` | 1 | path | whether what a call signature is declared by is a field of the schema |
| `madeWith` | 2 | nodes | whether the class a member read is declared in has type parameters, in whichever file it is |
| `storedGetters` | 3 | nodes | the constructor parameter or assignment that initializes a field, or the parameter a factory returns as a property |
| `getterAliases` | 1 | nodes | whether a receiver with no declared member of that name is a function declaration or is initialized with a function |
| `takenOut` | 1 | nodes | whether a called function is one of those a container holds: how its name is declared (a parameter, a loop, a pattern, what initializes it) |
| `madeInSight` | 1 | nodes | whether the object a called function is a member of is the one a `const` is made with, and not one taken out of a container |
| `looseRelations` | 2 | mixed | the declaration the checker's signature of a call in the walk of data typed loosely names: whether it returns a type predicate (nodes), and whether it is the standard library's (path) |
| `looseMember` | 1 | path | where a member typed `unknown` is declared, to tell the same member in two places: file and place, no text |
| `namedMember` | 1 | path | the same, of a parameter a constructor keeps as a member, or a private member |
| `keptByConstructor` | 1 | nodes | the body of a class's constructor given data it takes typed loosely: which members it keeps it in |
| `holderOf` | 2 | path | where the variable or the member that holds a list, Map, Set or record of `unknown` is declared, to tell the same container in two places: file and place, no text |
| `foreignMember` | 1 | path | whether a member on the way to one (`current` of a ref) is declared out of the project |
| `membersInUncached` | 1 | path |  |
| `toPackage` | 1 | path |  |
| `isProvider` | 1 | path |  |
| `unwrittenParameter` | 1 | own | whether a key or a callback a generic helper uses is a parameter of that helper |
| `enumeratesArgument` | 2 | mixed | whether the callee a library call resolves to is declared outside the project (path), and its declaration, for its generic signature (type) |
| `libraryCopyUncached` | 2 | mixed | whether the callee a library call resolves to is declared outside the project (path), and its declaration, for its generic signature (type) |
| `madeReads` | 2 | mixed | whether the call that made a function is declared outside the project (path), and its declaration, for its generic signature (type) |
| `callbackAt` | 3 | nodes | the parameters of the function a call runs (through `calleeFunction`) |
| `helperCalls` | 1 | nodes | the type parameters and parameters of the function a call runs (through `calleeFunction`), for whether it calls a function it is given with the data handed alongside |
| `genericPlace` | 1 | nodes | the parameters of the function a call runs (through `calleeFunction`), for the type it declares where a function is handed |
| `dataAlongside` | 1 | nodes | the parameters of the function a call runs (through `calleeFunction`), for those typed by the type parameter a function handed to it is called with |
| `isGenericData` | 1 | path |  |
| `holdsGenericData` | 1 | path |  |
| `putAway` | 1 | nodes | the body of a generic function handed schema data inside an object, in whichever file it is, for where it puts what the object holds |
| `isRenderHook` | 1 | path | whether every declaration of a function named as a render hook (useMemo, useCallback, useDeferredValue) is in a `.d.ts` file of React's or Preact's packages (by the package.json's name) or of the project; one written with a body is never the hook. A project `.d.ts` that declares a function by a render hook's name is trusted to be the hook, its code not seen. |
| `recordSlots` | 1 | path |  |
| `unionRecordSlots` | 1 | path | whether the type of each member of a union of props objects is declared in a package, as `recordSlots` asks of one |
| `screenOf` | 1 | nodes | the kind and file of an imported name's declaration |
| `moduleConstant` | 1 | own |  |
| `moduleFunction` | 1 | nodes | the function a module exports by the name called, of a namespace import or `await import()`; the one the checker names, and a value that may be another module goes to `mayBeOtherModule` |
| `guardReason` | 1 | own |  |
| `guardContext` | 1 | nodes | a callee's declared return type syntax (a type predicate) |
| `generatedEntry` | 1 | path |  |
| `checkHookPlace` | 1 | identity |  |
| `pageDefault` | 1 | own |  |
| `definitionOf` | 1 | nodes | a definition's const initializer |
| `checkStream` | 1 | identity |  |
| `knownLiteral` | 1 | own |  |
| `knownObject` | 1 | own |  |
| `checkHoist` | 1 | nodes | whether an imported binding is a const, and its kind |
| `foreignName` | 1 | identity |  |
| `readsOfApi` | 2 | nodes | the kind of the declaration of a member named `accept` (a signature, or code), and whether the generated module declares a call of the api |
| `readsArgument` | 1 | nodes | an imported const's initializer (through `argumentLocal`) |
| `readsGetter` | 1 | own | the const of the callback a guard names, for the value it is made of |
| `pageParamText` | 1 | own |  |
| `pageParamEdits` | 1 | nodes | an imported const's initializer (through `argumentLocal`) |
| `movableCall` | 1 | own |  |
| `accessorSymbolMayThrow` | 2 | nodes | the bodies of getters and setters declared in other files |
| `runsGetter` | 1 | path | whether a getter is declared by a signals library, whose value is state |
| `valueCandidates` | 1 | nodes | the kind of a callee's declaration |
| `callMayThrow` | 2 | nodes | the body of the function a call runs |
| `pureCall` | 1 | path | whether every declaration of a method a call names (`text.trim`, `Math.max`) is in a file of the language's library (`lib.*.d.ts`) |
| `valueBodies` | 2 | nodes | a declaration's kind and initializer, and the body of the function a call runs |
| `hooksCalled` | 2 | nodes | the body of the function a call runs |
| `calleeBodiesOnce` | 7 | nodes | a const's initializer and the bodies of the functions a call runs |
| `reassigned` | 1 | identity |  |
| `computedBody` | 1 | nodes | a `computed()` const's initializer |
| `opaqueCall` | 1 | identity |  |
| `windowCallsIn` | 1 | nodes | whether a member is an accessor declared in the project |
| `callLeaves` | 2 | path |  |
| `libraryType` | 1 | path |  |
| `assignGivesFunction` | 1 | path |  |
| `libraryKeys` | 2 | type | the callee's declaration, for its generic signature |
| `keysOfCall` | 5 | mixed | whether a result's type is declared outside the project (path), and the declaration of a method called on it, with its interface's type parameters (`Collection<T>` of lodash's wrapper); the declaration of the call that made a curried function (lodash/fp's), for its generic signature |
| `keysWalkName` | 1 | nodes | a const's initializer that a key position holds, in this module or, through `importedRegistry` and the host's `listWriter`, another (`import { columns } from './columns'`); the function a member names (a declaration, or a const's function), for its parameters and whether its module is this one: another module's is TACTIQL1055, its body not read |
| `keysSaid` | 1 | nodes | whether a value holding functions the library calls with the data is another module's list, which `registryHandedOut` says instead (`importedLiteral`) |
| `childInstancesOf` | 2 | nodes | the declaration of a library component a child element renders (its generic signature, and that it has no body) |
| `childProp` | 1 | nodes | a const's initializer, for a function a child element's prop names (one in another module is not followed: TACTIQL1352 stays) |
| `functionReadsRow` | 2 | mixed | whether the callee a value that may be a row is handed to is declared in the language's library (`lib.*.d.ts`), for a built-in that converts it to a primitive (`new Date(v)`) (path); whether the variable a row is assigned to is declared in the function (identity) |
| `membersOf` | 1 | path | whether a member of a library's type past the first ones is declared by the language's library or React's types, which hold no row |
| `functionsBeside` | 1 | own | the declaration a name written beside a package's rows refers to, for a function declared in M |
| `handedAsRow` | 1 | path | whether a package or the language's library declares the type a value typed any goes on as |
| `domAttribute` | 3 | mixed | the declarations of a library prop: whether one is a member of an interface named `…Attributes` in React's types (its file's path, or a `react` module around it), and the interfaces its props interface extends (nodes) |
| `mappedItems` | 2 | mixed | whether a prop reads the parameter of a `.map` callback (identity), and the initializer of a const of this module the `.map` runs on, when nothing writes it (own) |
| `itemMember` | 1 | identity |  |
| `curriedSource` | 1 | path | whether the name a curried function is called by is declared in another module (then refused by name), else its const's initializer in this module |
| `sealedHelper` | 2 | mixed | the helper's own declaration, checked to be in M (own), and whether a name is that declaration (identity) |
| `wholeReaderOf` | 2 | mixed | whether a member handed on by another name is declared in the language's library (path), and the initializer of a property of an object written in this module (`{ list: Object.values }`) (own) |
| `handsData` | 1 | path | whether a name a function in an argument closes over is declared in M, and only then where in M: inside that function or not |
| `libraryReadsAnything` | 3 | mixed | whether the callee's file is the language's library, the runtime or the generated module (path); whether its declaration has a body or a type predicate, and its parameter's name (a message only) |
| `consumedWhole` | 3 | path | whether the callee's file is the language's, the runtime or the generated module, and the package it is declared in (the directory under node_modules of its file, or the module a `declare module` names), for a test's assertion package; whether every declaration of a type the result holds is in the language's library (`lib.*.d.ts`), for its own containers |
| `codeUnseen` | 3 | mixed | whether the callee's file is the runtime or the generated module (path); the declaration a call or tag names, for whether it is a function without a body and without an implementation, or a const declared without a value in an ambient context (nodes) |
| `returnedToAnything` | 1 | nodes | the declaration a name handed to code out of sight names, for whether it may be a function: a function declaration, or a const whose value is a function, a conditional, a reference or a `useCallback` (kinds and initializer) |
| `ownMembers` | 1 | path | whether a member of an object is declared in the generated module: a field of the schema's, not a name the code gave the data |
| `handedByName` | 1 | type | the callee's declaration, for its generic signature: its type parameters and the declared type of the prop or member a function is given at, and of the prop or member typed by a type parameter that a member comes through |
| `typedFunction` | 1 | path | whether a value's type is the language's own `Function` |
| `handedBackToPackage` | 4 | path | the package a spread parameter's type and the element or call it is spread into are declared in: the directory under node_modules of each declaration's file, or the module a `declare module` names |
| `writtenValue` | 1 | path | whether the declaration a name points to is a `const` of this module, and only then its initializer |
| `placedObject` | 1 | path | whether the declaration a name points to is a `const` of this module holding an object literal, and only then its uses in this module (each an element of a list or a prop's value) |
| `madeVariable` | 1 | path | whether the declaration the name a value starts at points to is a variable of this module declared with an object, a list, a call or `new`, and only then its initializer |
| `formMadeUncached` | 3 | path | whether the callee's file is a package's (not the language's, the runtime or the generated module), and its declaration, for whether its signature is generic |
| `formRuntimeKey` | 1 | nodes | whether a method of a package's form types the parameter a string cast to `any` is given for by a type parameter (`watch(name as any)`) |
| `checkFieldCalls` | 1 | path | the kind of a called name's declaration (a parameter, a destructured name, a variable), from its handle: no file is read |
| `fieldCalledApart` | 1 | own | the declaration of the called name, for the message |
| `isCallableField` | 1 | path | whether a function in a value's type is the generated module's (`$Field`) |
| `formPart` | 1 | path | whether the declaration a name points to is in this module, and only then a `const` or a name it destructures, for the form it holds |
| `formHandlers` | 1 | path | whether the declaration of a function given to a form's method is in this module, and only then whether it is a function or a `const` of a function written out, to follow it as one written there |
| `formKeys` | 1 | path | whether the declaration a name written where a form takes a path points to is a `const` of this module, and only then its initializer |
| `libraryColumn` | 2 | nodes | the declaration of a function out of sight that makes a column (its generic signature, and that it has no body) |
| `helperTies` | 1 | nodes | the type alias or interface a column helper's type is declared by, out of sight: the names of its type parameters, matched to what the helper's type gives them |
| `madeColumns` | 1 | path |  |
| `addedMemberOwner` | 3 | path | whether a member is declared only by signatures of the project's interfaces, and whether the type it is read on is the library's with an interface of the project merged in (paths and kinds) |
| `hasInstanceRuns` | 1 | path |  |
| `definedAccessorsOf` | 2 | own |  |
| `holdsHidden` | 1 | own |  |
| `declaredSignatures` | 2 | nodes | the declarations of a callee's symbol |
| `handsOn` | 1 | identity |  |
| `accessorLeaves` | 2 | nodes | the bodies of getters declared in other files |
| `constructedOpaque` | 1 | path |  |
| `partialWrite` | 1 | own |  |
| `reassignedIn` | 1 | identity |  |
| `bindingPlace` | 1 | nodes | a declaration's kind and position |
| `returnedPlace` | 1 | path |  |
| `readRoots` | 1 | nodes | a declaration's position (its key) |
| `fieldSitesIn` | 2 | nodes | the bodies of accessors declared in other files |
| `runByHidden` | 1 | path |  |
| `boundOf` | 1 | nodes | a const's initializer |
| `libraryFunction` | 1 | path |  |
| `declaredInProject` | 1 | path |  |
| `heldClass` | 2 | nodes | a const's initializer (the class it holds) |
| `classesOf` | 2 | nodes | a class declaration's members |
| `writeTarget` | 1 | own |  |
| `copyOf` | 1 | path |  |
| `dataReach` | 1 | path | whether a type is a package's |
| `handedWithRefused` | 1 | own | a parameter of a function of the module |
| `bindingDiffers` | 1 | own |  |
| `builtinKeeps` | 1 | path |  |
| `memberWritten` | 1 | identity |  |
| `slotDefaults` | 1 | nodes | a parameter's or binding's default expression |
| `computedOver` | 1 | identity |  |
| `fold` | 1 | nodes | a const's initializer, folded to a literal (an argument's value) |
| `dynamicValue` | 1 | own |  |
| `moduleConstMember` | 1 | nodes | a module-level const's initializer |
| `ambientModuleMember` | 3 | nodes | an ambient declaration's members and modifiers |
| `ambientName` | 1 | nodes | the kind and initializer of a name's declaration |
| `exportAt` | 1 | nodes | the statement around a declaration |
| `importOf` | 1 | own |  |
| `contextHook` | 2 | path |  |
| `promiseUse` | 1 | path |  |
| `contextBinding` | 1 | nodes | a context const's initializer (`createContext`) |
| `isContextCreation` | 1 | path |  |
| `liveBehind` | 1 | nodes | a module-level const's initializer |
| `readsLive` | 1 | nodes | a binding pattern around a declaration, and its initializer |
| `liveAliasAt` | 1 | nodes | an imported const's initializer |
| `liveAlias` | 1 | nodes | a const's initializer |
| `liveAt` | 1 | host |  |
| `signalSites` | 1 | own |  |
| `liveReadersOf` | 1 | identity |  |
| `fromSignals` | 2 | nodes | the parents of a symbol's declarations |
| `foreignComputed` | 1 | nodes | an imported const's initializer (`computed()`) |
| `liveHandoff` | 2 | path | the file of the function a call runs |
| `aliasHandoff` | 1 | identity |  |
| `erasedDataPath` | 1 | path | only for a declaration in this module, checks what the initializer stored as unknown |
| `dataContext` | 1 | nodes | a context const's initializer |
| `contextReadersOf` | 1 | identity |  |
| `providesContext` | 1 | identity |  |
| `contextFunctions` | 2 | nodes | a const's initializer (a hook call) |
| `contextRead` | 1 | path |  |
| `contextFragment` | 1 | host |  |
| `spreadContextReaders` | 1 | host |  |
| `memoized` | 1 | own |  |
| `checkContextUses` | 2 | mixed | a context const's initializer; and the same declaration (identity) |
| `checkContextsThroughNamespaces` | 1 | nodes | a namespace member's initializer (`createContext`) |
| `checkContextDefault` | 1 | nodes | a context's default value, the argument of its `createContext` |
| `projectedFrom` | 2 | mixed | whether a property of a context's value type is declared in the generated module (path), and the name of the interface or alias it is declared in there (nodes) |
| `isNamed` | 1 | mixed | whether what a tag names is a function or a class (nodes: its declaration's kind), and whether it is a package's (path) |
| `declaredAs` | 1 | nodes | the declaration of a name that may be a function: its kind, what an object's method is in, and a `const`'s or a property's initializer |
| `handleFor` | 1 | path | where a name is declared, with an import followed: its path and its kind, without the file |
| `exportedBy` | 1 | path | whether a module handed on by its namespace (`import * as getters`) is one of the project; the functions it exports are read by `declaredAs` |
| `isMemoSignature` | 2 | mixed | whether the function a call runs is a package's (path) and is named memo (nodes: its declaration's name) |
| `comparatorWhy` | 1 | own | whether a name in the module is the comparator's own declaration |
| `projectionBlocked` | 1 | own | whether a use of the prop is the component's own parameter (a binding of M's code) |
| `fixtureShape` | 1 | path | whether a mapped type a prop's member is typed with is declared in TactiQL's own packages (`tactiqlPackageOf`): a mock client's fixture (`Answered<Query>`), which a test writes and no query fetches |
| `projectCallArgument` | 1 | mixed | whether a call's callee is a function of the project: its declaration (a `const`'s initializer) is a function with a body (nodes), outside packages and declaration files (path) |
| `argumentObjects` | 1 | own |  |
| `untracedStep` | 4 | nodes | where a declaration is and whether it is module-level, whether a binding is destructured from a `Promise.withResolvers()` call, and whether what `Object.values()` is given is a parameter of a named function (each a message only) |
| `ownObject` | 2 | mixed | whether the declaration of a called name or of a read's root is in M's file (path); only then its nodes, M's own: a function's return type and returns, a `const`'s annotation and initializer |
| `containerStep` | 1 | own |  |
| `isEmptyCollection` | 1 | path |  |
| `madeHere` | 1 | own |  |
| `writtenOver` | 1 | path | whether a field of an object that is spread is declared in the generated module |
| `signalHeld` | 1 | own |  |
| `isMockValue` | 2 | own |  |
| `isMock` | 1 | nodes | the path of `mock`'s declarations, and through `declaredInModule` whether one sits inside `declare module '@tactiql/runtime/testing'` |
| `declaredInModule` | 1 | nodes | the ancestors of a declaration handed to it, up to a `declare module '…'` and its name. A project file declaring an ambient module or augmenting one is a global file, which every module depends on |
| `memberOf` | 1 | path |  |
| `namedClass` | 1 | own |  |
| `resolveUncached` | 3 | mixed | the declaration of a name (a live query's, in any file); whether a collection is a library's (path); this module's own copies |
| `castFromData` | 1 | own |  |
| `keysOfType` | 1 | own |  |
| `keysPassed` | 1 | own |  |
| `impossibleCause` | 4 | nodes | a declaration's name and a callee's body (a message only) |
| `castToOneName` | 1 | own |  |
| `lodashCall` | 2 | mixed | whether a call's declaration is lodash's (path), and its name (nodes) |
| `mergesOnto` | 2 | mixed | whether a call's declaration is a library's (path), and that declaration, for its declared result and parameters (type) |
| `castBack` | 2 | nodes | a declaration's type annotation, or a prop's in its parameter's pattern, and a const's initializer cast from another name (`const t = value as Todo`): which code a refusal is said with (a message only) |
| `classComponentReading` | 3 | nodes | the declaration of the name a read comes from and of a list filled from props, and whether a receiver names that list (a message only) |
| `loopItemIn` | 2 | nodes | whether a name in a field argument is declared as the first parameter of a function a list's method is given or by a `for...of` loop, and the literals a `const` list it goes over is written with (a message only) |
| `moduleLevelWhy` | 1 | nodes | the file a const a member is read from is declared in, and whether it is module-level (a message only) |
| `stateFunctionWhy` | 1 | own | the parameter a read starts from, a binding of M's code, and the function it belongs to (a message only) |
| `originNodeOf` | 2 | mixed | whether a receiver is a library's (path); this module's own declarations |
| `prototypeMethodWhy` | 1 | nodes | a class declaration's methods (a message only) |
| `keptIn` | 2 | mixed | whether a declaration is of a library (path); whether what `new` makes is a class of the project (nodes) |
| `madeInPlace` | 1 | own | the initializer of a const of the function walked, for whether it is an object written there |
| `typedByUse` | 1 | own | how a variable of M's code is declared: without a type, and with nothing or an empty list to start |
| `mayChange` | 1 | own | whether the variable a computed key names is a const |
| `filledIn` | 1 | type | the type a library's declaration writes for the parameter or the result: whether that is `any` itself |
| `keptFunctionWhy` | 1 | own |  |
| `keptWrapperKeys` | 1 | type | the declaration of each overload of a method called on a library's wrapper kept in a const (lodash's `wrapped.map('text')`), for its declared parameter types: whether a literal there names a field |
| `namedPaths` | 1 | nodes | a const's initializer, which may be another module's (a curried call kept in a const, `const authorName = fp.get('author.name')`), for the field names its arguments spell (a message only: the fix text's plain object) |
| `unionMemberWhy` | 1 | nodes | whether a read's root is declared as a parameter or as a binding element of one, and that parameter's type (a message only) |
| `parameterMemberWhy` | 2 | mixed | this module's own declarations; whether an event type is the standard library's (`lib.*.d.ts`, path), for what it says of `detail` (a message only) |
| `unfollowedSourceWhy` | 1 | own | the declaration of the binding a read starts from, checked to be in this module: a `for await` binding, a parameter of a function called in place or handed to `.call()` (a message only) |
| `callbackPlaceWhy` | 2 | own | the parameter a read starts from, checked to be in this module, and the binding a call in that function's owner names (a message only) |
| `contextFactoryWhy` | 2 | own | the declaration of the value a call or element names, checked to be in this module, through a const or a destructured binding (a message only) |
| `restParameterWhy` | 1 | identity |  |
| `lossInner` | 1 | own |  |
| `checkPages` | 1 | identity |  |
| `foreignDataIn` | 1 | identity |  |
| `readsRoot` | 1 | identity |  |
| `projectResult` | 3 | nodes | the body of the function a call runs, and a declaration's kind |
| `resolveMember` | 3 | mixed | whether a member named `current` or `value` is declared in a package or a declaration file (React's `RefObject`): a property of that name of the project's own type is no ref (path); the declaration of the name a `current` is read of, a ref followed only where it is this module's own (`heldRef`), or checked for a change in place (`refChangedInPlace`); the declaration of a `let` whose value the checker narrows to null, for whether it starts as null and for the type it is declared with (`takenForNull`) |
| `listOfObjects` | 1 | path |  |
| `indexHolds` | 1 | path |  |
| `madeFunction` | 1 | own |  |
| `constValue` | 1 | own | the initializer of a const a function returns, checked to be in this module |
| `dispatchedMethods` | 1 | identity |  |
| `calledFunctions` | 6 | nodes | a const's initializer and a function's body |
| `directCallee` | 1 | nodes | a variable's initializer, or the declaration itself |
| `isCallResult` | 1 | own |  |
| `calleesOf` | 2 | nodes | the body of the function a call runs |
| `isSignalMember` | 2 | nodes | the class around a member's declaration |
| `calleeTarget` | 2 | nodes | a const's initializer |
| `holderOfHookCall` | 2 | nodes | (grouping only, `groupKept`) whether the hook a call runs is declared with code, and whether an imported hook is a store: a module-level `const use… = call(...)` |
| `holderOfIdentifier` | 1 | nodes | (grouping only) an imported name's declaration: a store, or a binding of a state hook's call |
| `isClassComponent` | 1 | path |  |
| `libraryCallbackOf` | 2 | nodes | (grouping only) whether the function a call runs is the project's, with a body |
| `libraryCallbackReading` | 2 | own |  |
| `sliceOf` | 1 | identity |  |
| `accumulates` | 1 | identity |  |
| `importedLet` | 1 | nodes | whether an imported binding is a `let` |
| `moduleLet` | 1 | nodes | whether a module-level binding, imported or not, is a `let` (a message only) |
| `queryDataIn` | 1 | own |  |
| `declaredAfter` | 1 | own |  |
| `unknownLeaf` | 1 | nodes | an imported const's initializer (a literal) |
| `reassignedBinding` | 1 | own |  |
| `lateFrom` | 1 | nodes | the kind of the declaration of each name a passed value reads, and for a parameter of M's code the call its function is given to (a message and recipe only) |
| `fillCall` | 2 | nodes | the body of a helper a call runs |
| `isContainer` | 1 | path |  |
| `actionsOfUncached` | 1 | nodes | a declaration's kind and initializer |
| `unbound` | 2 | nodes | the kind of a method's declaration |
| `isUseAction` | 1 | path |  |
| `functionFromExpression` | 1 | nodes | a declaration, followed to a function's code. For an imported memo wrapper the output also reads that call's comparator diagnostic, even when the fragment comes from another module. |
| `transparentlyWrapped` | 3 | nodes | what a wrapper function returns |
| `wrapperOf` | 1 | nodes | a const's initializer (a wrapper call) |
| `isExternalCall` | 1 | path |  |
| `calleeFunction` | 4 | nodes | the gateway: the function a call runs, through a const's initializer and a wrapper's returned expression |
| `propertyValues` | 2 | nodes | what an imported const holds (through `heldValues`) |
| `isNamespaceImport` | 1 | own |  |
| `elementValues` | 1 | own |  |
| `isGlobalObject` | 1 | path |  |
| `constMapEntries` | 1 | nodes | a const's initializer (a Map's entries) |
| `patternValues` | 1 | identity |  |
| `findVariableNames` | 1 | identity | whether an imported name is the variable, or a module of the project (`import * as ns`) |
| `declaredBy` | 1 | identity | the same, for a property of a namespace |
| `declaredOutside` | 1 | path | whether a name a called function comes from is declared outside the project |
| `functionWrites` | 1 | nodes | whether what a write goes to is a const that holds an object of its own: its initializer |
| `memberWrittenElsewhere` | 1 | identity | whether two types have a member from the same declaration |
| `givenUnder` | 1 | path | whether a property of an object spread is a field of the generated module |
| `dynamicLoadOf` | 1 | path |  |
| `unreadArgument` | 1 | nodes | the declaration a callee names, for a parameter of a function (`visit(column)`) whose callers' functions are followed |
| `unreadSpread` | 1 | nodes | the declaration a callee names, for a parameter of a function a list is spread into (`show(...args)`) whose callers' functions are followed |
| `restHandedOn` | 1 | own | whether a spread names a rest parameter of a function of this module |
| `tagComponent` | 2 | mixed | the props parameter of a component another file declares; the declaration a tag names when it has no function, for whether it is a class or a function without a body (nodes) declared in a package (path) |
| `returnsItem` | 1 | own |  |
| `parameterTag` | 1 | own |  |
| `isLaterTag` | 1 | path |  |
| `laterOf` | 2 | own |  |
| `rendersChildren` | 1 | nodes | whether the class a tag names has `componentDidCatch` or `getDerivedStateFromError`: an error boundary renders its children, so a lazy component in it loads with the query |
| `spreadsFor` | 1 | host |  |
| `spreadsForTag` | 1 | nodes | whether a variable has an initializer |
| `bindsData` | 1 | path |  |
| `definitionHandle` | 1 | own |  |
| `nestedExpected` | 1 | type |  |
| `spreadsByReference` | 2 | nodes | the function a call runs, and whether a class is the project's |
| `registryHandedOut` | 3 | nodes | an imported list's literal (`importedLiteral`) |
| `paramPathOf` | 1 | own |  |
| `ownParamPath` | 1 | nodes | a constructor parameter assigned to an instance field, including in an imported class |
| `registryCall` | 2 | nodes | the kind of a held variable's declaration |
| `spreadRegistry` | 1 | nodes | the kind of a held variable's declaration |
| `functionsCalled` | 2 | nodes | a binding's source (an initializer or a parameter) |
| `foundFunction` | 1 | nodes | a function a name or member is declared as, with the code of its overloads |
| `namedBy` | 3 | nodes | the member of a type that a function handed on as a prop, or assigned to a member, is called by, or that a member of an object is written for (`add` of `{ add }`) |
| `originsOf` | 1 | path | whether a method called is a library's (`accounts.map`) |
| `ranBy` | 1 | nodes | whether a const called is made by a library (`create((set) => ({ ... }))`) |
| `refersTo` | 2 | identity |  |
| `signaturesIn` | 1 | path | whether an object's type is a library's |
| `walkInstance` | 1 | nodes | the member of a class, or of its base class, that holds a function (`new Formats().show`) |
| `walkMember` | 2 | nodes | the property or method a member is declared as; what it holds is asked of its own module (`originsMade`) |
| `walkValue` | 2 | nodes | what a name is declared as; what it holds is asked of its own module (`originsMade`) |
| `writtenFor` | 1 | nodes | where the member a call reads is declared |
| `writtenForItsType` | 2 | nodes | the member of a type that a function value's own type is written at (`act` of `type Store = { act: (what: Known) => void }`) |
| `writtenAs` | 3 | nodes | where a member is declared, and of a class that holds one of that name, what it extends and implements, and what its base classes do |
| `ownMember` | 1 | path | whether a member named as a list's method (`column.sort`) is one a type of the project declares |
| `providedFunctions` | 3 | nodes | a const's initializer |
| `mayBeProjectFunction` | 1 | path |  |
| `valueCallees` | 3 | nodes | the kind of a callee's declaration, and the function a call runs |
| `typeOnlyCallee` | 2 | nodes | the kind of a callee's declaration |
| `absentMemoArgument` | 1 | nodes | a const's initializer, to tell an alias of undefined from a comparator |
| `spreadCallees` | 5 | nodes | a run's declaration (`isActionRun`), and the function a call runs |
| `changedHolder` | 1 | host |  |
| `spreadTagged` | 5 | mixed | a wrapper const's initializer and the functions it runs (nodes); whether a member a tag names is declared only in a package or a declaration file (path): the one component its type names (`<table.FlexRender>`) |
| `placesIn` | 1 | path | whether a type of a structure around a type parameter is a package's or a class: the walk takes neither apart |
| `origin` | 1 | own | whether a function called in a generic helper is written in it, so its own returns say where a value comes from |
| `own` | 1 | own | whether a structure is put into something a generic helper makes itself |
| `grownList` | 1 | own | whether what a value is put in is a list of this module without a type, for the advice to give it one |
| `listedKey` | 1 | own | whether a key is the item of a list of keys, or of a `for in`, of this module |
| `constList` | 1 | own | what a list of keys of this module is made with, where nothing changes it |
| `isWritten` | 1 | nodes | the object a const is made with, whose names are the keys `Object.keys` lists of it |
| `sameValue` | 1 | identity | whether two expressions name one value |
| `calledOfPick` | 1 | identity | which value a field with arguments is called of, to say it once |
| `placeOf` | 1 | nodes | which parameter of a generic function, or member of one, it calls: its name in the pattern, and whether it has a default |
| `plainOwnMember` | 1 | path | where the checker finds a property written or typed, and what kind of declaration that is: the project's own, not the schema's |
| `plainPropLiteral` | 1 | path | only for a declaration in this module, checks the initializer and uses of a local constant passed in component options |
| `outside` | 1 | path | whether the name a mock is made with (`jest` of `jest.fn()`) is declared outside the project, or by `declare` in it; a const only of this module |
| `memberImplementations` | 1 | nodes | the class or interface around a member's declarations |
| `classReceiver` | 1 | nodes | whether the name declares a class, and its modifiers |
| `classMethodCall` | 2 | nodes | the class around a member's declarations |
| `builtinMemberWrites` | 1 | own |  |
| `objectCreateOf` | 1 | path | whether a local constant holds an object made by Object.create |
| `staysLocal` | 2 | own |  |
| `writtenMembers` | 1 | nodes | a const's initializer |
| `providedFunctionContexts` | 1 | nodes | a const's initializer (`createContext`) |
| `writtenList` | 1 | nodes | a const's initializer (an array literal, spread into a call or `.apply()`'s list), where `unchangedList` finds nothing changes it (this module: `assignedWrite`; another: the host's `listWriter`) |
| `passCallbacks` | 1 | nodes | the function a call runs |
| `bindCallbacks` | 4 | nodes | the function a call runs |
| `bindListedCallbacks` | 1 | nodes | the kind of a held list's declaration (a message only: where a module changes it, the host's `listWriter`) |
| `callbacksIn` | 3 | nodes | a variable's kind and initializer |
| `readLazyComponent` | 1 | nodes | what a loaded module exports (through `exportsNamed`), followed to a function |
| `constLoader` | 1 | nodes | a const's initializer (a loader) |
| `lazyThrough` | 1 | nodes | a const's initializer |
| `isReactLazy` | 1 | path | whether the function a loader is handed to is of React's or Preact's packages (by the package.json's name) |
| `unreadLoaderWhy` | 2 | nodes | a const's initializer (a message only) |
| `passedFor` | 1 | own |  |
| `madeBy` | 1 | nodes | a const's initializer |
| `contextPathsOf` | 3 | nodes | a const's initializer and what a hook returns |
| `heldIn` | 1 | nodes | a const's initializer |
| `feedCalls` | 2 | nodes | a const's initializer and what a hook returns |
| `parameterPathOf` | 1 | nodes | a binding's declaration and initializer |
| `feedAlong` | 1 | nodes | a const's initializer (an object literal) |
| `contextFeeds` | 2 | nodes | a const's initializer (a hook call) |
| `spreadPassThrough` | 1 | own |  |
| `spreadObject` | 1 | own |  |
| `spreadItems` | 1 | own |  |
| `expectedAt` | 1 | nodes | a signature's declaration and the type syntax around it |
| `unseenAt` | 2 | nodes | a run's declaration (`isActionRun`); through `builtPackage`, a `.d.ts` callee's parameter type syntax (a message only) |
| `builtPackage` | 1 | nodes | the parameter type syntax of a callee declared in a `.d.ts` (a message only). A workspace package's `dist/` resolves to a project file, in the import closure |
| `actionGiven` | 3 | nodes | a bound method's parameters |
| `reportUnresolved` | 1 | nodes | the declaration of a list or object of functions changed at run time: its type syntax and whether it is a `const` (a message only) |
| `localContextWhy` | 1 | nodes | the const a `.Provider` tag names: its initializer (`createContext`) and the function it is made in (a message and recipe only) |
| `typedHolder` | 1 | own | a `const` of this module that holds functions under a type of its own (`Record<string, ...>`), its type syntax and first key (a message only) |
| `typedComponentHolder` | 2 | own | a `const` of this module a component is picked from by a key, through a `const` the tag names: its type syntax and its value (a message only) |
| `defaultExportedObject` | 2 | nodes | the declaration of a member of what a call's receiver is, and whether it is written in an object another module exports as default (a message only) |
| `refHolding` | 1 | nodes | a const's initializer (`useRef`) |
| `blindCallee` | 1 | nodes | the parameter type syntax of a callee's declaration |
| `selectIndexedParameter` | 1 | identity |  |
| `sink` | 1 | nodes | an imported list's declaration (`importedRegistry`) |
| `checkSerialized` | 2 | nodes | a callee's declared return type syntax (a type predicate); the binding a serialized name is declared by (a key that names object fields) |
| `sameSources` | 2 | identity | whether two subscription calls' argument names are one declaration, so the calls share an operation |
| `checkUntypedTags` | 1 | nodes | whether a tag typed any is a function of the project the compiler finds (`calleeFunction`), in whichever file it is; nothing of its body |
| `storeHookName` | 1 | nodes | (names only, `functionName`) whether the hook a selector is handed to is an imported store: a module-level `const use… = call(...)`; the fragment's name, not what it selects |
| `storeInProperty` | 2 | own |  |
| `onlyFilledHere` | 1 | own |  |
| `assignOnto` | 1 | nodes | whether the object `Object.assign` writes onto is a parameter, in whichever file its name is declared |
| `takenForNull` | 1 | nodes | the declaration of a `let` the checker narrows to null: whether it is one, and the type of what it starts as, in whichever file it is |
| `writtenAgain` | 1 | own |  |
| `typedByFlow` | 1 | own |  |
| `clonesInto` | 1 | identity |  |
| `givenTo` | 1 | nodes | the file a tag is declared in, and whether it is a context: a const's initializer (`createContext`) |
| `makesContext` | 1 | path | whether the `createContext` that made it is React's or Preact's, by the package it is declared in |
| `hiddenByAny` | 1 | identity |  |
| `fillsFollowed` | 1 | own |  |
| `madeMember` | 1 | own |  |
| `givenAs` | 1 | own | the const, parameter or loop variable a name typed any refers to, for what it is given (one of another module is not followed) |
| `ownLists` | 1 | own |  |
| `heldInHook` | 1 | own |  |
| `reportPutElsewhere` | 1 | path |  |
| `mayFill` | 1 | nodes | what a name called with `.call` or `Reflect.apply` is declared as, up to the filling method it takes off a list (`const { push } = Array.prototype`) |
| `methodChanged` | 1 | path | whether the member called is a field of the generated module (`draft.comments({ first: 3 })`), which changes nothing |
| `fillerOf` | 2 | nodes | the body of a function of any module a list is handed to, and of each it hands it on to (`putsOf`), for what it puts into that parameter; the second site compares a name with the parameter |
| `putsInto` | 1 | nodes | the body of a project function a list is handed to, in whichever file it is, for the calls that put data into that parameter |
| `ownFunction` | 1 | own |  |
| `propRooted` | 1 | own |  |
| `mentions` | 1 | identity |  |
| `refChanged` | 1 | identity |  |
| `usesOfName` | 1 | identity |  |
| `usesOfList` | 1 | nodes | a const's initializer, where it is another name of this module (`const same = rows`) |
| `stateOfSetter` | 1 | own |  |
| `heldReducer` | 1 | identity |  |
| `reducerFunction` | 1 | own |  |
| `followedDispatch` | 1 | own |  |
| `followedSetter` | 1 | own |  |
| `updatedState` | 1 | own |  |
| `stateOf` | 1 | own |  |
| `libraryArgument` | 1 | path |  |
| `passedThrough` | 1 | own | whether a spread names a parameter of the function it is in, or a part of one |
| `whyAny` | 2 | nodes | a declaration's initializer and annotation, and an ambient module's declarations (a message only) |
| `anyParameter` | 4 | nodes | the parameters and body of the function a call runs |
| `whyAnyType` | 1 | nodes | the declaration a type name resolves to: an import, a type alias (a message only) |
| `functionGiven` | 1 | mixed | the declaration a name handed to a generic call resolves to: whether a package declares it (path), and the function a const of the project holds, in whichever file it is (nodes), for `any` written in its parameters |
| `inFixture` | 1 | path | whether the function an object is written for is the testing module's `mockClient()` or `defineFixture()` |
| `ofConnectedApi` | 1 | own | the declaration of the name a mutation is called on, for whether it is `connect(client)`'s |
| `inferredAny` | 1 | path | whether the callee a generic call resolves to is declared by a package, for the advice (keep an id in what a hook keeps) |
| `anyStands` | 1 | path | whether the object type the data sits under is declared by a package, the language or the generated module, whose members it does not look under |
| `checkGeneratedImports` | 2 | nodes | whether the module an entry is imported from is the generated module (path), and that module's declaration handed to `unresolvedRuntime`. The generated module is in M's import closure, so rewriting it compiles M again |
| `unresolvedRuntime` | 1 | nodes | the generated module's SourceFile (`generated.resolve()`) and whether the specifiers of its `import type` statements resolve (a message only) |
| `importEdits` | 1 | path |  |
| `namespaceImportEdits` | 2 | path |  |
| `adhocCaptures` | 3 | nodes | the kind of a captured name's declaration, and whether it is a `let` |
| `capturedKey` | 1 | nodes | the kind of a captured name's declaration |
| `wholeCaptureRead` | 1 | identity |  |
| `readsLiveCapture` | 1 | own | the const of the callback a guard names, for the value it is made of |
| `changedInCallback` | 1 | own | the declaration around an `api.query()` call that a name in its callback refers to |
| `readsUndeclared` | 1 | own | whether a name in a const's value is declared at or after that const |
| `variableOrigin` | 1 | path |  |
| `methodFix` | 2 | nodes | the statement declaring an imported API object (a fix only) |
| `isTakenMethod` | 1 | identity |  |
| `handedOut` | 1 | nodes | a const's initializer (`api.live(...)`), in whichever file it is |
| `listLocal` | 1 | own |  |
| `libraryHook` | 2 | own |  |
| `throughLiveField` | 1 | nodes | a class field's initializer |
| `copiedData` | 1 | nodes | the pattern and initializer around a rest binding |
| `checkWholeReads` | 1 | nodes | whether a const's initializer is an object literal |
| `untypedReadsIn` | 1 | own |  |

## The host

`hostFor` in `src/compiler/analyses.ts` builds each analysis's `AnalysisHost`. It records four kinds of use:

- **analyses**: files whose analysis answered. M's output depends on everything that analysis
  depends on.
- **importers**: files whose importers were searched. Any module that starts or stops
  importing one of them changes the answer.
- **names**: member names looked up across the project. A module that starts writing a member of
  that name changes the answer.
- **base names**: the file names (`List` of `src/users/List.tsx`, in any case) whose modules the
  module's name is told apart from. A file of that name that comes or goes changes the answer; it
  reads paths only, no code.

| Member | Records |
| --- | --- |
| `frame` | not a question: the frame its reads of other files' text are recorded in (text-reads.ts) |
| `frameOfQuestion` | not a question: the frame the reads of one question to the module are recorded in (`QUESTIONS`, analysis-frames.ts) |
| `backend` | nothing: every module depends on the program and the config |
| `checker` | nothing: answers are of types (see **type** above) |
| `schema` | nothing: every module depends on the schema |
| `facts` | nothing: the checker's answers, cached |
| `generatedPath` | nothing: the config |
| `generatedFile` | nothing: the config (`output`) |
| `signals` | nothing: the config |
| `batch` | nothing: the checker's answers, batched |
| `locate` | nothing: the line and column of a position in a file, for a related location |
| `position` | nothing: the line and column of a node, for a message |
| `moduleName` | base names: the module's own (the paths of the project's files of that name) |
| `identityOf` | nothing: the schema and the config |
| `keyFieldsOf` | nothing: the schema and the config |
| `keyless` | nothing: the config |
| `formImports` | the text of the project's declaration files it reads when react-hook-form is not installed (a `declare module` of it); the program's files, the package.json files of its installed packages and those nearest its files outside node_modules (`manifestFiles`) are the program's, a change of which makes a new snapshot |
| `refetchFieldOf` | nothing: the schema and the config |
| `entryFor` | analyses: the function's file |
| `summaryFor` | analyses: the function's file |
| `fieldWritesFor` | analyses: the function's file |
| `renderWritesFor` | analyses: the function's file |
| `opaqueFor` | analyses: the function's file |
| `liveOf` | analyses: the declaration's file |
| `computedOf` | analyses: the declaration's file and the function's |
| `consumersOf` | importers: the function's file; analyses: each consumer's |
| `contextReadersOf` | importers: the context's file; analyses: each reader's |
| `contextProvidersOf` | importers: the context's file; analyses: each provider |
| `bindersOf` | importers: the function's file; analyses: each function found |
| `listWriter` | importers: the list's file; analyses: the writer's |
| `mapUse` | importers: the map's file |
| `heldValues` | nothing: what an imported const holds, read from its module's nodes; covered by the import closure only |
| `contextFunctionsOf` | importers: the context's file; analyses: each provider, and each function found |
| `membersNamed` | names: the name; analyses: each member's file |
| `clonedProps` | names: `cloneElement`; analyses: each file that calls it |
| `memberFunctions` | analyses: the member's file, and each function found |
| `implementationsByType` | `get` of an answer another module computed: names, the test files among the members' holders as importers, analyses of each member, and the files computing it read (a `ReadingCache`); of one it computes: what computing it asks |
| `testOnlyForDispatch` | importers: the file, when it is a test |
| `signalsFix` | nothing: the config |
| `keysPassed` | importers: the function's file; analyses: each caller |
| `returnedUse` | importers: the function's file |
| `resultCalled` | importers: the function's file |
| `returnedValues` | analyses: the function's file |
| `genericEffectsFor` | analyses: the function's file |
| `looseEffectsFor` | analyses: the function's file |
| `handedOnFor` | analyses: the function's file |
| `functionsNaming` | importers: the declaration's file; analyses: each function's |
| `functionsKept` | importers: the file of each declaration the search goes through, and of each test that puts a function or a cast key there; analyses: the modules asked what they put there |
| `writesByType` | the files computing the answer read (a `ReadingCache`); asked after `membersNamed` for the same name, which records the rest |
| `exportsNamed` | analyses: the loaded module |

The members that record nothing but read another module's code are the gaps a kept analysis
must close first: `heldValues`, and the positions `locate` and `position` give. Today the
import closures cover them. Whatever they read of another file's text is also recorded in the
analysis's frame, where the checker hands out the file's nodes (text-reads.ts).

Three rules keep that record whole. A new public method or getter of `ModuleAnalysis` goes in
the lists of `analysis/analysis-frames.ts` (a compile error says so). A function an analysis hands out
to be run later is made with `framed` or `lazyValue`, which the `Lazy` type demands. A new
per-snapshot cache that hands out nodes is a `ReadingCache`, or gets a row with its reason in
the table of `test/textReads.test.ts`. A node, or a function the checker API hands out, is kept
only in a frame's own results or in a `ReadingCache`: one kept anywhere else is read later by a
frame that never asked for it, which records nothing.

The record is not all a module depends on: the checker hands an analysis types made from files
whose nodes it never resolves (a union of keys two imports away, a re-export retargeted to
another file). So an edit makes fall (`Compiler.lastEdit`) every frame whose module or recorded
reads the edited file is, every frame of a module that imports, at any depth and through
re-exports, an edited file whose declaration output changed or that has a syntax error (whose
emit says nothing), and every frame that entered one that fell. A declaration file or JSON
counts by its text. A file that is no file of the program (a config file, a schema), a
package's file, or a file created or deleted makes every frame fall.

## What a save compiles again

After an edit, a session compiles again each module whose output the edit can change and compares
the outputs. In an app whose modules import one another, `depends.files` lists most of the app for
every module. So for each module it handed out, the session keeps what the output was made from
(`Compiler.outputReads`): the files whose text was read, by the module and by each frame it
entered, and the names that were searched for across the project. An edited file that `depends`
lists is passed over when all of this holds:

- **The compiler took the change as an edit of a file of its program.** A change it learns of in any
  other way (the schema's) compiles every module that `depends` names.
- **Its text was not read** for the output (`readsNothingOf`).
- **It declares what it did.** Types come from declarations, and no node tells which file a type
  came from. An edit that changes declarations, or any change that is not an edit of the program's
  files, compiles every module that `depends` names.
- **For a module that searched the project** (`importersOf`): the file has the imports it had, and
  its text holds none of the names searched for (`namesNothingFor`). A file that starts to use a
  function was read by nobody. The names are the declaration's own, each name a module exports it
  under, and `.default`. A search that no name bounds (`NAMED_ANYHOW`) is never passed over.

A module made from every file (`WHOLE_PROJECT`), or one whose place on the server was asked for, is
never passed over.

For this to leave out much, what a module asks of another has to owe little. Six questions
(`QUESTIONS` in `analysis/analysis-frames.ts`) that nearly every module is asked have a frame of
their own, beside the frame of the module. All of them share the state of one `ModuleAnalysis`, so
that state remembers which frame made each entry:

- Finding an entry owes the frame that made it. If the entry can be changed in place, it also owes
  each frame that took it since.
- Finding nothing owes the whole module: a function not in `rejectedPages` is one no part of the
  analysis rejected, and an edit can change that. The exceptions are the fields listed in `WORKED`
  (`owed-fields.ts`), where the code that misses works out the entry itself, or which hold what
  is being worked out now. A field goes in that list only when every place that reads it does so.
- A link, or another module's analysis, that reads the state owes the whole module.

The index of what the project's queries read on each type (`SharedFields`) is made from every module,
and a mutation with an optimistic value asks it after each save. It keeps each module's part with the
same record, taken from the module's analysis when the next change comes. A part whose module every
change since passes over by the rules above stands (`contributionStands`), and its module is not
analysed again. A module whose snapshot was dropped before that has no record, and is.

A check that needs the places a field is selected (`readsOf`: what an optimistic value or an
inserted row has to hold) asks the index which modules select a field of that name, and analyses
those. It owes their analyses, and the answer itself (`readersOf`), which changes when another
module starts to select the field.

`test/savedModules.test.ts` holds what a session leaves out to one started cold,
`test/keptReads.test.ts` the same for the parts of the index,
`test/textReads.test.ts` what the state of an analysis owes, and the edit matrix (`pnpm
test:matrix`) compares a session with a cold build after every edit of the fixture apps.

A dev server asks the session what a change affects (`BuildSession.changed`), and the session
holds every use. Webpack, Rspack and Next's loader hold only the files a module's output
depends on (`SessionResult.dependencies`) and compile it again when one of them changes. An
answer with **importers** or **names**, and a module name in a module's code, can change through
a file outside that list, so such a module is marked `watchesEveryFile` and compiled again at
every change. What each tool needed the mark for:

- **Turbopack** (`next dev`): a route added that hands a keyed helper a key of its own edits no
  file the helper depends on. With the mark, the loader makes the helper depend on the
  project's directories, and Turbopack compiles it again (the Next e2e "reports the error of a
  keyed helper when a route added while it runs hands it a key whose field takes arguments").
- **`next dev` on webpack**: that e2e passes without the mark. When a route comes or goes,
  next dev compiles every module of its server compiler again.
- **webpack and Rspack**: a module whose one caller moves to a copy of its module is compiled
  with no caller, and then depends only on its importers. When the caller comes back, it edits
  a file the module does not depend on (`packages/unplugin/test/webpack.test.ts`: a keyed
  helper's TACTIQL1343 warning stayed). Two things hide most other cases:
  - webpack builds a module that failed again at every compilation;
  - a helper with any caller left depends on every file its search read.
- **base names**: a file of a module's name that comes or goes renames the module's operations
  and fragments. The compiler records where it writes a module's name into code: the result's
  `namesInCode` lists the base names. The writers are:
  - a checked read (`verify`, on in `next dev`) naming the operations and fragments it reads in;
  - a `<Later>` part's label;
  - a client component's fragment checked again under `serverComponents`;
  - the artifacts of a module's operations.

  A new writer must record the module it names (`Analysis.namesWritten`).
  `test/namesInCode.test.ts` holds this rule. It compiles the soundness, later and Next projects
  with `verify` on and finds, in every output, each operation, fragment and part name any analysis
  gave. Each name's module must be listed in that output's `namesInCode`. Dropping any one
  writer's record fails it, except the `<Later>` label's: there the same module also has a checked
  read naming it, so only dropping both fails it.

  A module with such names is marked. Without the mark, webpack and Rspack kept a checked read's
  old name when the file went (`packages/unplugin/test/webpack.test.ts`; the full matrix found it
  on four modules of the soundness fixture). A module with operations is held three ways: by its
  operations (`cacheable(false)`), by its artifacts in `namesInCode`, and often by `depends.names`.
  With `verify` on, the record marks 3 of the 86 modules of `examples/next` and 1 of 35 of
  `examples/pokedex` that nothing else marked, and none in the other examples. A dev server
  compiles every module again when a file comes or goes (`BuildSession.changed`). The cut's two
  `moduleName` rows hold both kinds of module, with the file beside the module's directory and
  below it.

The edit matrix's webpack model (`test/editMatrix.ts`) compiles every module of the project at
each step. Webpack compiles only the modules in its graph, and a module that leaves the graph
keeps the dependencies of the last build it was in. So the model is stricter than webpack when
the module that moves is the other module's only importer. Real webpack compiled
`returnedFnMakers.ts` again when `returnedFns.ts` came back; the model reports it stale. When
another importer keeps the module in the graph, webpack keeps the stale warning too, as the
model says.

Linking reads other modules' analyses too, through `LinkHost` (in the compiler's `bind`) and
`TestReadsHost` (`testReadsHost`). It records them as `linkUses`: `fragmentOf`, `inProject`,
`failed`, `rootsOf`, `textOf`, `functionOf` and `keyParameter` record the file's analysis;
`position` and `relative` record nothing; `sharedFields` is held by `sharedReadsChanged`. Linking
reads no node of another file directly.

## Holding the reads to the code

[`test/foreignReads.test.ts`](test/foreignReads.test.ts) scans every file with a
function that takes a `ModuleAnalysis`, and `src/analysis/builtins.ts`, for the sites above and counts them per method or function; that count must equal the `Sites` of
[The reads](#the-reads), row for row. It also requires one row of [The host](#the-host) for
each member `hostFor` gives. A new site or member fails until it has a row that says what it
reads and what records it. The test does not check the **Reads** column. That is the audit, and
each later change to it is reviewed by hand.

# What a check says of a module it leaves out

A check of a project analyses whole only the modules a type of the schema can be in
(`Compiler.schemaModules`): those that reach the generated module or a TactiQL package by
imports. The rest it **leaves out**: for one of these it runs the checks of its text
(`textDiagnostics`), and none of the rules of the analysis. So each code a module's own diagnostics
can have (`ownDiagnostics`) needs a reason why a module that is left out cannot break it, or
something that keeps such a module in. A build analyses every module it compiles.

A module that is left out imports nothing of the schema. Data reaches it only when another module
hands it over, in one of three ways, and each has a question that brings the module back, to be
analysed whole:

- **The data itself**, for a parameter, a member or a type parameter of a type of its own. The
  analysis of the module that hands it over follows it there and records a read, a fragment or a
  member (`ModuleAnalysis.holdsData`).
- **A function that returns data**, which the module keeps or calls later. Nothing is recorded at the
  hand-over: the function fits the type it is handed to. The check asks each module it analysed
  whether it hands such a function on (`handsOnGetter`). Once one does, the check leaves out none:
  which module keeps the function, and what becomes of what it returns, is not guessed at.
- **An object that may hold data, by a type that does not say so**, thrown or given to a component
  that has no name. Two rules ask for the object as it is written, with no data known to be in it
  (`handsLooseObject`).

`handsOnGetter` takes a function for handed on wherever it is anything but called: an argument, a
prop, a member, a returned value, a method of a class or an object. A function is found where it is
written, or by its name, so what takes it next (a `let`, a destructured name, another module that is
analysed) needs no question of its own. A whole module that is handed on (`import * as getters`,
`import('./getters')`) hands on each function it exports. It passes over the name of a `const`, whose uses are asked
about in turn; what TactiQL's own calls are given; and what a list, a promise or a React hook runs
there and then (`RUN_THERE`).

What some functions return, their own code does not say: one a generic function or class makes
(`make(todo)`, `new Box(todo).get`) returns its type parameter, one a library makes has no code
here, and a generator gives its data by `yield`. These are asked by their type where they are handed
on (`returnsData`).

Three places are known to keep a function away from the modules that are left out (`staysInside`): a
handler of an element of the page (`<button onClick={() => save()}>`), whose result React drops; the
list of values a React hook compares; and what a function of the project returns, when every
reference to that function in the project is a call, and each use of its result, or of a name a
`const` gives a member of it, is a call too (`Compiler.resultCalled`). The member is one the project
declares: `forEach`, `at` or `values` of a list or a `Map` hand out the functions it holds. Such a list
says where a function may go. Any other use counts as handing it on.

It also passes over an object that is open only for an `any` spread into it, as long as the
project has no error. Data typed `any` is an error itself (TACTIQL1160), so without one there is none
in there. Mocks in tests have that shape (`{ ...jest.requireActual('./api'), toast: jest.fn() }`).

## The codes

**Why** says which of these holds for a code:

- **schema**: the rule is about a call, a hook or a type of TactiQL's or of the generated module. A
  module that names one imports it, so it is not left out. One that is only handed such a value has
  it as data, or as a function that returns data.
- **data**: the rule is about a value that has query data. The three questions above bring in a
  module that has one.
- **text**: `textDiagnostics` reports it for a module that is left out too.
- **analysis**: it says that the analysis itself failed. A module that is left out has none.

| Codes | Why | The rule |
| --- | --- | --- |
| `definitionPlacement`, `definitionShape`, `definitionReads`, `startInDefinition`, `notADefinition`, `adhocCallback`, `feedDefinitionUse` | schema | What `defineQuery()` and its like are given, and where a definition is used. |
| `startInPages`, `pagesCallbacks`, `pagesShape`, `pageReadsNothing`, `pageParameterData`, `pageDefault`, `pagesSource`, `pagesSourceNullable`, `pagesForeignData`, `pagesBothWays` | schema | What `startPages()` is given. |
| `optimisticLiteral`, `optimisticKey`, `optimisticTypename`, `optimisticArguments`, `optimisticList`, `optimisticTarget`, `optimisticPatch`, `removeTarget`, `insertTarget`, `insertArguments`, `insertValue`, `insertAt`, `eventObject`, `scalarMutation`, `mutationPromiseMember` | schema | The options of a mutation or a subscription, and what it returns. |
| `keyedNotHere`, `refetchTarget`, `refetchFromType`, `refetchConfig`, `helperOnScalar`, `nestedCapture`, `notKnownWhenSent`, `nothingRead`, `rootGuardNotDecided`, `errorsWithoutPartial`, `queryOutsideComponent`, `queryRootEscapes`, `apiMethodNotCalled`, `streamUse`, `watchListener`, `stableUnderUnread` | schema | A call that starts a query, reads one again or watches one, and its options. |
| `livePlacement`, `liveArgument`, `liveOption`, `liveHandoff`, `connectSignalValue` | schema | Queries read as signals, and the client they run on. |
| `laterRead`, `laterDefersNothing`, `laterNotBuilt`, `laterNoDefer` | schema | `<Later>`. |
| `ambientContext`, `ambientContextOutsideRender` | schema | A context a query takes an argument from. |
| `executorNotCalled`, `executorKey`, `executorSpread`, `reducerNotTraceable` | schema | A field of `mutation` or `subscription`: how it is named and called, and a subscription's reducer. |
| `duplicateName`, `fragmentCycle` | schema | Two operations or fragments of one name, and fragments in a ring: of functions that read data. |
| `unresolvedRuntime` | schema | An import that resolves to nothing. `schemaRegion` keeps in every module with one. |
| `fixtureNeedsMock` | schema | An object passed as data of a type of the schema. |
| `argsNotCalled`, `argsNotLiteral`, `notHoistable`, `dynamicInFragment`, `typeCondition`, `guardNotHoistable`, `responseKeyCollision`, `impossibleType`, `deprecatedRead`, `misspeltField` | data | How a field of the data is read: its arguments, the guard around it, its type. |
| `untraceable`, `slotNotTraceable`, `callbackUnbound`, `callbackData`, `callbackReturn`, `contextData`, `castBack` | data | Where data comes from, or goes, by a way the compiler cannot follow. |
| `typedAny`, `structuralArguments`, `structuralDepth`, `libraryAny` | data | Data given a type that no longer says what is read of it. |
| `computedKey`, `wideKey`, `wholeRead`, `serializedData` | data | Data read by a key that is worked out, or as a whole. |
| `unparsable`, `importCasing`, `fileTwoNames`, `importLeavesLink`, `outsideProgram` | text | The module's text, and what its imports name on disk. |
| `checkerFailed` | analysis | The checker failed on the module. |

[`test/leftOutCodes.test.ts`](test/leftOutCodes.test.ts) fails for a code reported in
`src/analysis/` or `src/compiler/module-diagnostics.ts` that has no row here, and for a row whose
code is reported nowhere. It cannot tell whether the reason is right.
`test/schema-region.test.ts` holds each of the three questions to that: it checks projects once with
modules left out and once with every module analysed, and expects the same diagnostics.
