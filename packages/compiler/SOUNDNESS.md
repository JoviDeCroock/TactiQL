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

A **site** is a line of `src/analyze.ts` that does one of these:

- calls `this.signatureOf(`, `this.calleeFunction(` or `checker.getResolvedSignature`;
- reads `signature.declaration`.

`signatureOf`, `prefetchSignatures` and `calleeFunction` are the primitives the sites go through,
so they are not rows. No other file of `src/` has a site.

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

| Method | Sites | Takes | A callee that is a value | Pinned by |
| --- | --- | --- | --- | --- |
| `isExternalCallLike` | 1 | outside | Inside: followed where it is called. | `soundness/src/soundness/annotatedLibraryCallbacks.ts` |
| `isExternalCall` | 1 | outside | Inside, as above. | `soundness/src/soundness/castIntoLibrary.ts` |
| `libraryArgument` | 1 | outside | Whether a cast `as any` is an argument of a library call, for NOGQL1160's wording. A value of project functions is inside. | `soundness/src/soundness/castIntoLibrary.ts` |
| `unbound` | 1 | outside | Whether `.bind` is `Function.prototype`'s (outside) or a `bind` the project declares. | `soundness/src/soundness/actionsBoundMethod.ts` |
| `mayBeProjectFunction` | 1 | outside | Every call signature of the value's type, not one: any declared in the project, or none, says it may be the project's. | `soundness/src/soundness/qa8ProtoLooseReader.ts` |
| `registryHandedOut` | 3 | outside, type | Whether a list of functions is handed to code out of sight, and whether the callee is declared to take functions there. A value of project functions is inside: not handed out. Not probed. | `soundness/src/soundness/registryErrors.ts` |
| `callbackAt` | 3 | outside, type | A callback handed to a value of several functions that calls it with schema data is refused before this: NOGQL1055 "Call or render "each" by its name". Probed; a value of library functions is outside. | `soundness/src/soundness/annotatedLibraryCallbacks.ts` |
| `guardContext` | 2 | type | Only `nogql why`: a type predicate around a read is the document's condition, so no dropped guard is listed. A value of a predicate and a plain function takes the checker's one. Open, tooling only. | `soundness/src/soundness/guardPredicate.ts` (nogql why) |
| `checkSerialized` | 1 | type | A type predicate or `asserts` looks at the data and does not copy it, so it is no serialization warning (a warning, not a selection). | `soundness/src/soundness/erased.ts` |
| `nestedExpected` | 2 | type | The parameter type the checker's one declares for a value nested in an argument, before inference. Not probed for a value. | `soundness/src/soundness/nestedCallbacks.ts` |
| `expectedAt` | 2 | type | The parameter type the checker's one declares for an input. For a value of several, `spreadEach` also selects by each function's own parameter types. | `app/src/soundness/declared.ts` |
| `bindListedCallbacks` | 1 | type | The instantiated parameter type of a generic callee (`table<Row>(rows, columns)`). The function it binds to comes from `bindCallbacks`. | `app/src/soundness/columns.ts` |
| `spreadFunctions` | 1 | type | Structural selection by the checker's parameter types. Each function's own parameter types are selected by `spreadEach`, and one typed `any` is NOGQL1160 (ef52e601). | `soundness/src/soundness/valueCalleeSites.tsx` |
| `spreadBinders` | 1 | type | As `spreadFunctions`, for the functions bound to a callback parameter (`bindersOf`), each one's fragments spread. | `soundness/src/soundness/callbackObjects.ts` |
| `sinkInput` | 1 | type | Only whether the checker resolved a signature at all: an input with no parameter to land in is an error or read whole. | `optimistic/src/calls/CallErrors.tsx` |
| `unseen` | 1 | type | Wording of the error only, for an action's `run` or a callee with no declaration. | `app/src/soundness/declared.ts` |
| `impossibleCause` | 2 | code | Wording of NOGQL1085 only: the return type a function declares. | `soundness/src/soundness/narrowedTypeErrors.ts` |
| `callMayThrow` | 2 | code, type | `asserts` throws. A missing declaration throws. A library throws unless it is one of the few that cannot (`quietLibraryCall`). A value throws if the code of any function it may be throws (`valueCandidates`); one it cannot find throws. A function's code is its body and its parameters' defaults and patterns (QA12 #3), walked by the closed list below (`codeMayThrow`). | `soundness/src/soundness/qa10Library.ts` |
| `valueCallees` | 2 | code | The detector: compares the declaration with what the callee names (`functionsCalled`). | `soundness/src/soundness/valueCalleeSites.tsx` |
| `typeOnlyCallee` | 1 | code | The detector for a callee that names no function: a value, `list[i]`, `make()()`, a conditional, a loop's binding. | `soundness/src/soundness/valueCalleeSites.tsx` |
| `spreadCallees` | 3 | code | Each function the value may be is spread (`spreadFunctions`), and one it cannot find is NOGQL1055. The checker's one is skipped only when it is the one function found. | `soundness/src/soundness/valueCalleeSites.tsx` |
| `spreadTagged` | 2 | code | A tag of several components: each one's reads are spread, or NOGQL1055. The checker's one is skipped only when it is the one found. A tag a function typed `any` returns is refused where it is passed (`untyped`). | `app/src/soundness/pickedComponentErrors.tsx` |
| `spreadsFor` | 1 | code | The fragment slots of the checker's one only where no slot was decided by value (`slot && !slot.param`). `spreadCallees` has spread each before. | `soundness/src/soundness/heldCallbacks.ts` |
| `resolveCall` | 2 | code | What the call returns: `valueCallees` first (each one's result merged, or "call each by its name"), then the checker's one. | `soundness/src/soundness/returnedFollowed.ts` |
| `calleesOf` | 2 | code | A conditional, an action's `run`, then `valueCallees`, then the checker's one. | `soundness/src/soundness/returnedFns.ts` |
| `hooksCalled` | 2 | code | `valueCallees` first; a value it cannot follow runs no hook it knows of. | `soundness/src/soundness/hookBranches.ts` |
| `calleeBodies` | 2 | code | A const of a member (`functionsRun`), a name holding a value (`valueBodies`), the symbol's declarations and reassignments, a class method's overrides, then a non-name callee (`callbacksIn`). The checker's one only for a property or parameter holding a function. | `app/src/soundness/pickedComponents.tsx` |
| `dispatchedMethods` | 1 | code | Identity only: `functionsRun`'s one function is the declared one, so there is nothing to merge. | `soundness/src/soundness/classForms.ts` |
| `fillsOf` | 1 | code | What a list is filled with by a helper: `valueCallees` first, each helper's puts (ef52e601: `addSecond`'s were missed). One it cannot follow is a hand-off. | `soundness/src/soundness/grouping.ts` |
| `transparentlyWrapped` | 1 | code | A higher-order component of the project that renders what it wraps. A callee that is a value (`valueBodies`, `typeOnlyCallee`) is none. | `app/src/soundness/pickedComponents.tsx` |
| `passCallbacks` | 1 | code | The callee a callback parameter is handed to, for the declared type it is called with: the checker's one. Not probed for a value. | `soundness/src/soundness/registries.ts` |
| `bindCallbacks` | 4 | code | The project function callbacks are handed to, so its side finds them (`callbacksPassed`). A value of several that calls them with schema data is refused (see `callbackAt`). | `app/src/soundness/callbacks.ts` |
| `spreadsForTag` | 1 | type | A tagged template is a call of its tag (QA12 #1): each function the tag may be (`functionsCalled`) gets what each substitution passes, its strings first; a tag it cannot follow is NOGQL1055. The signature only for a tag of no function found, a library's or one declared without a value: what its type says each parameter takes. | `soundness/src/soundness/taggedTemplateCalls.ts` |
| `blindCallee` | 1 | type | A callee typed `Function` (or `unknown` narrowed to it) or `(...args: any[]) => any` says nothing of the function that runs: schema data handed to it is NOGQL1007 whatever else is read of it (QA12 #8). The declared signature's parameters, of each call signature of the value's type. | `soundness/src/soundness/opaqueCalleeErrors.ts` |
| `spreadsByReference` | 1 | code | As `bindCallbacks`, for a function with fragments passed by reference. | `soundness/src/soundness/nestedCallbacks.ts` |
| `anyParameter` | 5 | code | The function whose parameter is typed `any`. For a value, `spreadEach` asks for each function (ef52e601: `showAny`'s was passed over). | `soundness/src/soundness/erased.ts` |
| `libraryKeys` | 3 | outside, type | Schema data handed to a library at a position typed with a type parameter `T`: the generic signature the checker's one declares says which arguments of the same call name keys of `T` (see [Libraries that read fields by name](#libraries-that-read-fields-by-name)). A value of project functions is followed before this; a value of several library functions takes the checker's one. Not probed for that: open. | `soundness/src/soundness/libraryKeys.ts` |
| `libraryReadsAnything` | 4 | outside, type | Schema data handed to a library at a position typed so it can read any field is NOGQL1352. Whether the declaration has no code and is not the runtime's or the generated module's, and its parameter type. A value of several library functions takes the checker's one. Not probed for that: open. | `soundness/src/soundness/libraryAnyErrors.tsx` |
| `contextPathsOf` | 1 | code | The checker's one hook. A hook that is a value of two reading two contexts is followed into both through `resolveCall` (`ContextEither` in valueCalleeSites.tsx). | `soundness/src/soundness/feedContextReaders.tsx` |
| `feedCalls` | 1 | code | The checker's one hook. A feed made by a value of two hooks is followed through `resolve` (the value's `feed`). Probed, no fixture: open. | `soundness/src/soundness/feedContext.tsx` |
| `isMockValue` | 1 | code | The checker's one helper. `resolveCall` asks only after `valueCallees`; the other callers ask only for a value with no data in it. Not probed: open. | `soundness/src/soundness/testOnlyRenderers.ts` |
| `liveHandoff` | 2 | code | Whether a live query is handed to a project function: the same answer for each project function. A value of a project and a library function is not probed: open. | `live/src/liveErrors.tsx` |
| `valueBodies` | 1 | code | A parameter of a callback whose callee is a project function with code is `unknown`: the same answer for each. A value that may also be a library function is not probed: open. | `soundness/src/soundness/qa9Refused.ts` |
| `unreadUse` | 1 | code | The props of the component a tag names. A tag that is a value of several takes the checker's one. Not probed: open. | `app/src/flows/columns.tsx` |

Paths are under `test/fixtures/`. The fixture is the one whose test reaches the site. A fixture
that pins how a value is handled is named in the value column when it is another one.

## Open

These places take the checker's one function and have no fixture for a value of several:

- `guardContext`: tooling only.
- `feedCalls`: probed, followed elsewhere.
- `isMockValue`
- `liveHandoff`
- `valueBodies`
- `unreadUse`
- `registryHandedOut`, `nestedExpected`, `passCallbacks`: these read the checker's one declared type.
- `libraryKeys`, `libraryReadsAnything`: the checker's one library function's declared types.

None is known to be wrong. A fixture that shows one wrong moves it into the table with its fix.

## Summaries that follow calls through rings

A ring is functions that call each other (`request` -> `receive` -> `request`). These summaries follow calls into function
bodies. The table says how each one keeps a function it is still working on, and what a ring costs. The count tests
are in `test/scaling.test.ts` ("summarizes a ring of functions ... once per function"). Each compares a ring of 12
functions, each calling two others, with a ring of 4. The count must grow less than 4.5 times: linear is 3 times, and
following every path is 2^8 times.

| Summary | Kept | A function still being worked on | Ring cost | Count test |
| --- | --- | --- | --- | --- |
| `fieldWrites` | By function, once nothing it used was provisional. | Assumed to write anything under its parameters and `this` (`assumed`, which the write rule does not count), and what the rounds of its own summary found so far (`ringRounds`). A summary that used that is provisional: kept for the rest of the outermost summary, and used only while every function it assumed is still in progress (`fieldsInProgress`), and in the round it was made. A function whose summary reaches itself is summarized in rounds until a round finds no more; `RING_DEPTH` (4) steps below a parameter it writes anything, so the rounds end (closed, not cut off). | Linear, also with every function of the ring as an entry, and with a deeper object handed each round (`fieldSitesIn` 78 → 110 from 4 to 12; ran out of memory at 12). | `writes`, `writesEach`, `deepWrites`, `deepRuns`; soundness `fieldWritesRing.ts`, `fieldWritesRingLeak.ts`, `fieldWritesRingDeep.ts` |
| `callMayThrow` / `bodyMayThrow` | By body, and by call once final. | Taken not to throw; whatever was found with that waits until the walk that started the cycle ends, then gets its answer. Every function of a cycle reaches all the others, so they throw alike. | Linear. | `throws`; soundness `throwingRings.ts` |
| `returnedFunctions` (`callbacksIn` through calls) | By call. | What the call returns cannot be told (`unknown`: NOGQL1055 at the call), as a recursion followed to `CALLS_DEEP` was. | Linear. | `returned` |
| `bindersOf` (`valueBodies`, `calleeBodies` of a parameter) | By function and parameter. | Each caller once in one search, `MAX_CALLBACK_HOPS` hops: past that, `overflow` (NOGQL1055). | Linear for one search, quadratic over all the ring's parameters (`callSitesOf` 16 → 135 from 4 to 12). A ring of 12 handing a callback on is refused past 8 hops. Functions that hand each other the same object make fragments that spread each other on it: linked as one flat selection (`sameLevelCycle`), NOGQL2002 only for a cycle through a field (QA12 #10, `sameObjectRing.ts`). | `callbacks` (counts `calleeBodies`) |
| `returnedValues` / `propertyValues` | Not kept. | Depth-bounded (`depth`): past it, unknown. | Bounded by the depth, not by the ring. | none (measured: the same counts for 4, 8 and 12) |

Before this round:
- **`fieldWrites` (80792dc6):** a provisional summary was reused after the function it assumed was done.
  `fieldWritesRingLeak.ts` `Both` hoisted `b.n` silently.
- **`callMayThrow`:**
  - A call five functions down was taken not to throw, because of a depth limit of 4.
  - A call reached inside a ring was cached as not throwing.
  - `throwingRings.ts` `DeepBefore` and `Answer` were both hoisted.
  - A function's parameters' defaults were not walked (QA12 #3): `peer(depth, value = JSON.parse('invalid'))` in a
    ring was taken not to throw (`throwingKindsErrors.ts` `DefaultInRing`).
- **`returnedFunctions`:** followed every path, and overflowed the stack on a ring of 7.
- **`fieldWrites`, a ring that hands a deeper object each round** (`walkB(p)` -> `walkA(box)` -> `walkB(box.child)`):
  what the ring writes one step down was the assumption for a function in progress, which the rule does not count.
  `fieldWritesRingDeep.ts`'s eight hoisted `$n` silently. With two ways down (`child`, `other`), a summary named the
  object of every path through the ring: a ring of 12 ran out of memory, and with a callback, 150,000 summaries were
  asked at 8.

## Libraries that read fields by name

Code outside the project (a package, the language's library, a `declare`) has no body to follow.
What it reads of schema data handed to it is taken from its declared parameter types, one rule per
kind of type, and what the types cannot answer is a diagnostic:

| The parameter's type | What is selected | Fixture |
| --- | --- | --- |
| Names the fields (an interface, an object type) | Those fields (`sink`), as before | `app/src/soundness/declared.ts` |
| Built from a type parameter `T` of the call (`List<T>`, `TData[]`) | What the same call hands the library in terms of `T`: a callback taking `T` is followed; a string literal (or a union of them, or a module constant) at a key position names a field, a dotted one a path; an array of literal strings is a path; an object literal under a type mapped over `T` names its keys. A key position is `T`, `keyof T`, a type parameter tied to `T` through an alias's arguments (`GetFieldType<TObject, TPath>`, conditional branches included), an alias applied to `T` (`ListIteratee<T>`), a union with `string` holding one (`(string & {}) \| keyof TData`), a template literal, a list of those. A string there not known until run time is NOGQL1013; a field with arguments NOGQL1007. A name that is no field of the data is left to the library. | `soundness/src/soundness/libraryKeys.ts`, `libraryKeysErrors.ts` |
| Lets it read anything: `any`, `unknown`, `object`, `{}`, an index signature with such values, a list of those | Nothing: NOGQL1352, with the data mapped to the fields the call names beside it (`dataKey="text"`) | `soundness/src/soundness/libraryAnyErrors.tsx`, `libraryKeysErrors.ts` |

The rule ties key and data through the type parameter, so they may meet in different statements
(`const columns: ColumnDef<Todo>[]` at module level, handed with `data` to `useReactTable`).

Quiet where the declared type says "anything" but the code only compares, keeps, converts or prints
the reference (`QUIET_ANY_CALLEES` in `analyze.ts`, an explicit list of the language's built-ins;
there is no list for third-party libraries):

- `Object.is`, `Array.isArray`, `Object.freeze`, `isFrozen`, `seal`, `isSealed`,
  `preventExtensions`, `isExtensible`, `getPrototypeOf`; `String`, `Number`, `Boolean`, `isNaN`,
  `isFinite`; `alert`, `confirm`, `queueMicrotask`; `register`, `unregister` (a
  `FinalizationRegistry`'s);
- `console.*`: prints what was fetched; NOGQL1096 warns when nothing else reads the data;
- React's and Preact's hooks that do not suspend (`useMemo`, `useEffect`, ... their dependency lists);
- `.call()`, `.apply()`, `.bind()`, `Reflect.apply()`, `Reflect.construct()`: the data goes to the
  function they run, followed or refused as that function;
- NOGQL1351's functions (`JSON.stringify`, `Object.keys`, ...): that code says it.
- a declared type guard or assertion (`isComment(value: unknown): value is Comment`): it tells what the
  value is, and a read it guards is selected on the type it narrows to.

`new Set(todos)`, `set.has`, `map.set`, `includes`, `indexOf`, a `WeakMap`'s key and a JSX `key`
take a type parameter or a primitive, not "anything", and read no field.

## The write rule: what is followed and what is assumed

An argument of a query is computed where the query starts. A write between that and the read that lands on the
value read is NOGQL1004 (must-alias: the same place, see `placeOf`). The writes come from `fieldSitesIn`: the code of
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
  the check (`verify.ts`, `verifyExact.ts`). (`callbackNeighboursCaught.ts` `AnyHelper`.)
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
by themselves; any other kind may (QA12 #2; it listed the kinds that may, and missed some).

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
| A property read or assignment: `o.p`, `o['p']`, `o[key]`, `{ ...o }`, `const { p, ...rest } = o`, `({ p } = o)` | anything, but a getter or setter of the project runs: the one of each property named (by a constant's key too), any of the type's where the key is not known, an object's own for a spread or a rest element, not a class's, which are its prototype's (`accessorMayThrow`, `propertiesMayThrow`; QA13 #1, #2) |
| A call, `new`, a tag | as `callMayThrow`: the function's code, and a parameter's default where the call leaves the argument out or may pass `undefined` by its type (`defaultsMayThrow`, QA13 #5) |
| A hook of React's or Preact's that does not suspend (`useState`, `useMemo`, `useRef`, `useEffect`, ... not `use()`), imported from the library | what it runs during the call: `useMemo`'s function, `useState`'s initializer, `useReducer`'s `init`, `useSyncExternalStore`'s snapshot (`libraryHook`, QA13 #6) |

What may throw: `instanceof`, `delete`, `await`, `yield`, a class, a decorator, `using`, `for await`, a pattern in a
`catch`, `with`, and the kinds above on anything else, including a value typed `any` or `unknown`, or a type parameter
by its constraint. In the code before the value, a `throw` and an `if` that exits are guards (`guardsOnPath`).

**Assumed:**
- **A proxy** is not handed where a type is declared: its traps would make any property read, and `in`, throw. QA12's
  `in` on a proxy (`InOperator`) compiles by this.
- **A binding read before its declaration** (`let`'s temporal dead zone) is TypeScript's to report.
- **A library's iterator** (`Array`, `Set`, `Map`) is the language's, not patched.
- **An accessor added at runtime** (`Object.defineProperty(list, '0', { get })`, on an index or any property) is outside
  the model, like a patched prototype: a property read runs what the value's type declares. QA13's `SpreadListGetter`
  compiles by this.
- **A hook throws only outside a render**, where the program is broken either way: React's and Preact's own hooks that
  do not suspend are quiet when their arguments are, and what they run during the call is walked. A hook of the
  project's is followed as any function; one declared without code, or `use()`, may throw.

The oracle matrix holds the family: `throwCells` runs each kind that may throw (12) before the value, in the cell, in a
function it calls, in a parameter's default of one, in a ring of two: each is refused. The same kinds on what they
cannot throw on (12) compile.

## The test

[`test/soundnessSites.test.ts`](test/soundnessSites.test.ts) checks three things:

1. **The sites match the table.** It scans `src/*.ts` for the patterns above and counts sites per
   method. That count must equal the table's `Sites`, row for row. A new site in a method without
   a row fails, and so does a site added to or removed from a row's method. A site outside
   `analyze.ts` fails until the test learns that file.
2. **Each fixture is in a test.** The file named under `Pinned by` must exist, and its name must
   appear in a test file other than this one.
3. **Each fixture reaches its site.** It copies `src/` to `test/.scratch`, puts a call before each
   site, and compiles each row's fixture with that copy (typescript backend only). It also runs
   `nogql why` where the row says so. Each row's method must have run while its fixture was
   analyzed.

**What it costs to keep:**

- **A new site** in `analyze.ts`: a row (method, count, what it takes, what a value does) and a
  fixture that reaches it. Without a fixture, the row cannot pass check 3.
- **A site moved to another method**: the two counts change, and so does the row's fixture if it
  no longer reaches the site.
- **A renamed method**: its row's name.
- **A site added to a file other than `analyze.ts`**: the scan has no `this.file` to report there,
  so that file needs its own hook first.
- **Run time**: one copy of `src/` and the compilation of the pinned fixtures, in four projects
  (app, soundness, live, optimistic), on one backend. About fifteen seconds alone on a quiet
  machine.
- **What it does not check**: that the value column is true. That is what each row's fixture
  and the soundness tests it names are for. The test only keeps the list complete and each row
  reachable.
