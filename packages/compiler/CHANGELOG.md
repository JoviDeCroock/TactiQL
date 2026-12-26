# @tactiql/compiler

## 0.1.2

### Patch Changes

- [#42](https://github.com/JoviDeCroock/TactiQL/pull/42) [`30279f3`](https://github.com/JoviDeCroock/TactiQL/commit/30279f387d2a7e34c684d8cda19cf22764ab269ddcaa1e146c2b22c22dabbf1b) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - - The fix for TACTIQL1353 names `@tactiql/cli`, not the unrelated npm package `tactiql`, and the fix for TACTIQL1186 leaves `'use server'` above the import it adds.
  - `graphql.ts` lists the schema's types in the same order on every machine: under some locales `codegen --check` failed on a file written elsewhere.
  - `check --watch --json` gives the lines and columns of the file as it is now, after an edit too.
  - `impact` puts a request that sends a removed input field under that field, `diff` says which condition a field had before, and `print` no longer advises narrowing a union where that would change nothing (`mutationResults: 'own'`, the default).
  - `print --fixture` includes what a screen loads through a hook or component called by another name (`hooks.useMe()`, `const useData = useProfile`).

- [#35](https://github.com/JoviDeCroock/TactiQL/pull/35) [`e1bd3cf`](https://github.com/JoviDeCroock/TactiQL/commit/e1bd3cf4bf7f7eb96e2d33bc62fd8377272e5b7e853e1edc9fee6aadaff537d4) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Three errors now advise what works. A parameter typed `Pick<Todo, 'text' | 'note'>` that calls `todo.note({ … })`
  (TACTIQL1016) is to be typed `Todo`. Data read of an object a helper spreads the props into (TACTIQL1001) is to be read of
  the props. A function given beside data that a generic helper is refused (`group(connection, row)`, TACTIQL1007) is no
  longer reported on its own.

- [#52](https://github.com/JoviDeCroock/TactiQL/pull/52) [`e5c7db3`](https://github.com/JoviDeCroock/TactiQL/commit/e5c7db30ea0f6ecff42b8f2e81da9983a5aab2d3f4b6fbaf14041e0b14ce7e10) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - An object whose type has a member typed `unknown` beside one typed `any`, as a router's location has, can be spread into a prop of a component a library made (`styled(Link)`). It was TACTIQL1055 though it held no data.

- [#51](https://github.com/JoviDeCroock/TactiQL/pull/51) [`2b5b4fd`](https://github.com/JoviDeCroock/TactiQL/commit/2b5b4fdbc3e6dde7e8b1373df8a08997cf89d5de0526d62cdd0bf73195d680fd) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - An argument after a spread (`pick(...pair, todo)`) is followed to the parameter it fills. What a function gave back was taken for another argument's data, so the fields read of it were fetched for the wrong object. A function `toSpliced` puts into a list (`[readText].toSpliced(0, 0, readAuthor)`) is followed as one `concat` adds.

- [#49](https://github.com/JoviDeCroock/TactiQL/pull/49) [`5248539`](https://github.com/JoviDeCroock/TactiQL/commit/5248539acf1cc58e3c7738d6735cccdb621a1ee7df22f6a94ca7476ff3bc4b7a) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A test that renders a component of your app with another argument than the app passes there (`<Avatar user={todo.author} size={48} />` where the app fetches the avatar at 24) is now the error TACTIQL1320. Before, the test got the app's value for size 24 and nothing said so. Start a query in the test for what only the test shows.

- [#49](https://github.com/JoviDeCroock/TactiQL/pull/49) [`eb13d46`](https://github.com/JoviDeCroock/TactiQL/commit/eb13d4636020e239935bcd69449a9459135bea9d6f0582a381a76a22e881973f) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - An `optimistic` value written as a condition, or a `patch` of several objects of one type, now shows what each arm and each object writes. Before, only the last one's lists, values and nested objects were known: another screen could throw or lose a field while the mutation ran, or go on showing the old value.

- [#49](https://github.com/JoviDeCroock/TactiQL/pull/49) [`bcc9c15`](https://github.com/JoviDeCroock/TactiQL/commit/bcc9c1577d1f8c205986b8fc5f075085a27e5d1ae5b09d8dab1c03e098b99f0c) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Three valid programs are no longer refused. A `Map` of functions written `as const` with keys that are names (`new Map([[A, (todo: Todo) => todo.text], [B, ...]] as const)`) and two callbacks written as methods of one nested object (`{ cols: { a(row) { ... }, b(row) { ... } } }`) each get a fragment of their own. `errorsOf()` takes a query whose options have `partial: true` in a spread (`startQuery({ ...base })`) or from a constant. The last value written counts, so `{ partial: true, ...off }`, where `off` is `{ partial: false }`, is TACTIQL1100 now.

- [#51](https://github.com/JoviDeCroock/TactiQL/pull/51) [`8932f4d`](https://github.com/JoviDeCroock/TactiQL/commit/8932f4db9cf44b5ffe0503df450215683c3883fa4668ae19eb47befec04b0c19) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A callback or component passed on through more components than the compiler follows is reported as TACTIQL1055 also when it
  is run as a member (`actions.onSelect(todo)`), out of a copied list, after a condition, or as a tag. Data written between
  the tags of a component your code chooses (`const Tag = wide ? Wide : Narrow; <Tag>{todo}</Tag>`) is followed into each of
  the components. Before, the fields read there were not fetched.

- [#49](https://github.com/JoviDeCroock/TactiQL/pull/49) [`ded8e57`](https://github.com/JoviDeCroock/TactiQL/commit/ded8e572b91034a86f232aaca838e14c2e6b7019a7c739612f584d7199d7e9b3) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A variable the function of `api.query()` changes before it reads it is no longer sent as it was before: `n = 3; return query.todos({ limit: n })` is TACTIQL1004, and a field behind a changed guard is always fetched. A half-written `const n = n` in that function no longer ends the compiler with a stack overflow.

- [#51](https://github.com/JoviDeCroock/TactiQL/pull/51) [`ddd61fb`](https://github.com/JoviDeCroock/TactiQL/commit/ddd61fb219d0022b9049340631325bf5f60f7cce1af3436caf0016ad3a18c72f) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Props that a component adds to an element it is given with `cloneElement` (`<ui.Tabs><Tab todo={todo} /></ui.Tabs>`) are taken into account in
  three cases where they were not: the component is written as a member of a lowercase name, the element is
  exported and another module gives it to the component, and the element is inside a component made by a `createContext` that is
  not React's or Preact's. A field read only when such a prop is set is now fetched.

- [#49](https://github.com/JoviDeCroock/TactiQL/pull/49) [`9187278`](https://github.com/JoviDeCroock/TactiQL/commit/91872784b6a6c006406c13fe1bb68849a08085af79d11f2a76156023a6720eb6) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - What a callback of `api.query()` uses from around the call is as it was at the call in more forms. An object handed on by `let`, by a default or by `??`, and then read inside, is copied as one named by `const` is. A variable around the call that the callback assigns in a pattern or in the head of a loop (`[first] = rows`, `for (row of rows)`) is assigned, not its copy.
  
  An object the callback hands on in place (`JSON.stringify(settings.nested)`) is not copied inside, so a condition on it (`settings.nested.on ? query.todo(...) : null`) no longer leaves the field out of the request: the object could change while the request was on its way, and the field was missing then.

- [#51](https://github.com/JoviDeCroock/TactiQL/pull/51) [`a53aad0`](https://github.com/JoviDeCroock/TactiQL/commit/a53aad0802e2a10001fb56c3c2c5fa5c298f430f1f95b3b6f2d2f1b787139191) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A default in a pattern (`const { first = other } = props`, `const [one = other] = list`) is followed: fields read of the name are fetched for what is there and for the default, and a function that is the default runs. Only what was there was followed, and the default's fields were missing.

- [#58](https://github.com/JoviDeCroock/TactiQL/pull/58) [`91cf298`](https://github.com/JoviDeCroock/TactiQL/commit/91cf29824bd36203ee948b2dcf72e8c1afca974f0e252127dfe8b8888e675867) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - An optimistic value whose arms are different types of a union or interface shows every arm while the mutation runs. An arm did not show where the types differ in what a field is (`owner` is a User on one and a Team on the other, or a text on one and an object on the other), or where one of them has no key fields (`c ? { __typename: 'ClosePayload', issue: { ... } } : { __typename: 'Issue', ... }`). A field that is an object with key fields on one type and a plain value on the other was refused with TACTIQL1074, and is accepted now.

- [#53](https://github.com/JoviDeCroock/TactiQL/pull/53) [`f03ddf8`](https://github.com/JoviDeCroock/TactiQL/commit/f03ddf8476295d3e93e932ff37875b22528aeacb56843e21ded1c5e8d4b75967) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Data read through the props of a JSX element is TACTIQL1001 also where the code types the element `any`: `tabs.map((tab: any) => tab.props.todo.text)`, `const tab: any = tabs[0]`, `(tabs[0] as any).props.todo`. It said nothing there, and the field was not fetched.

- [#25](https://github.com/JoviDeCroock/TactiQL/pull/25) [`8cd15a5`](https://github.com/JoviDeCroock/TactiQL/commit/8cd15a58956d41262b5ad17ee6a7033fac6fb2953e75caaecc6b16f00c6f7994) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A mutation that returns an error type (`PythonError`: no key fields, a name ending in `Error`) no longer has every query asked again that has the type in a union (`stateOrError: State | PythonError`). With urql's document cache, only the queries that show such an error, or have a field of exactly that type, are asked.

- [#49](https://github.com/JoviDeCroock/TactiQL/pull/49) [`5e7ffac`](https://github.com/JoviDeCroock/TactiQL/commit/5e7ffac64856785792ae3e389b826c630add7b5165a6bd916a0278bd7f387126) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A subscription's event carries the objects without key fields that your screens show of the object it changes (a price, a place), and writes them with its other fields. They kept their old value before, without a word. Where an event cannot carry all your queries read there, `tactiql print` names the field with the others the event does not update.

- [#51](https://github.com/JoviDeCroock/TactiQL/pull/51) [`17256e9`](https://github.com/JoviDeCroock/TactiQL/commit/17256e9c075a06a0c5949570d38c8aa83239346adf2f15ff81cfc575545688af) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A write by a pattern (`[key, next] = [next, key]`), by a loop (`for (read of readers)`) or through a cast (`(ref.current as Read) = other`) counts as one everywhere. A parameter given back, a key, and a function in a ref that were changed that way were followed as if they never changed, and fields read through the new value were not fetched. Where the compiler cannot tell what is written, it says so: TACTIQL1007 for a function given back, TACTIQL1055 for a ref, TACTIQL1001 for a pattern in a pattern with defaults.

- [#29](https://github.com/JoviDeCroock/TactiQL/pull/29) [`c1ce0f5`](https://github.com/JoviDeCroock/TactiQL/commit/c1ce0f5ac531e91ea95b9d72db9b5317f10eea458c6d7522c95a3e7c9ca59405) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A field an object writes after a spread (`{ ...run, status: run.runStatus }`) is no longer fetched for the object that is spread: the place it is handed to reads what was written. `{ ...account, imageUrl: account.imageUrl() }` handed to a prop that reads `imageUrl` is no longer TACTIQL1016.
  
  Two copies of one object that write a field with different data (`{ ...run, owner: run.starter }` and `{ ...run, owner: run.helper }`) are each followed.

- [#50](https://github.com/JoviDeCroock/TactiQL/pull/50) [`1e6e0dd`](https://github.com/JoviDeCroock/TactiQL/commit/1e6e0dd6666e93cceb6853d2ffbbc96340bcd3bbe518b45e54030a69cd6f78b1) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A generic function of your app that takes a list and a key (`pluck(todos, 'text')`) gets its field selected however it
  takes an item out of the list: a `let`, `pop()`, `shift()`, `splice()`, `with()`, a default in a pattern, the list or the
  key a `forEach` callback is given. So does one that is given a function returning data beside other values
  (`make: () => T | false`). Each of these fetched too little and said nothing. Where the function uses the list in a way
  the compiler does not follow (a generator, an iterator's `next()`), `tactiql check` now reports TACTIQL1007 at the call.

- [#49](https://github.com/JoviDeCroock/TactiQL/pull/49) [`0efff4a`](https://github.com/JoviDeCroock/TactiQL/commit/0efff4ae4bc90a38e403195af405357c30fac44f187d5dfdfd75e9af418c64c3) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A guard that runs a getter your code reads by key (`box['open']`, `const { open } = box`) is no longer sent as a variable of the query, in `api.query()` and in definitions. The getter ran once more than your code says, and the two answers could differ, so a field could be missing.

- [#37](https://github.com/JoviDeCroock/TactiQL/pull/37) [`4fce7c2`](https://github.com/JoviDeCroock/TactiQL/commit/4fce7c28e5a7d1630066e68e66c25535863cfc713244841769c5e10bbbbd655c) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A module the TypeScript program does not hold (`Badge.jsx` beside a `Badge.d.ts`) may have a `#` in its JSX text: `<b>#{n}</b>` made the build run until it was out of memory.

- [#51](https://github.com/JoviDeCroock/TactiQL/pull/51) [`902524a`](https://github.com/JoviDeCroock/TactiQL/commit/902524a753710b8f3383788dd26c6dd1ef5dbc2aa3075655f7f0698d1f9bf354) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Items a `flatMap` callback spreads beside an object it writes (`[{ item: todo }, ...more]`) are followed: the fields read of the result are fetched for both.

- [#50](https://github.com/JoviDeCroock/TactiQL/pull/50) [`38aa173`](https://github.com/JoviDeCroock/TactiQL/commit/38aa17379b473c05e6638008b0c878213f6d9b76a08bd6369fdff790359fe2e6) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - The keys in a grid's columns and a form's paths are found in more shapes: a getter (`get accessorKey() { ... }`), a key
  under a computed name, groups of groups of columns, and a path passed through several consts. Each selects its field, or is
  reported where only the running program knows it.
  
  Reading data back out of an element's props is reported as TACTIQL1001 also with a pattern in a parameter
  (`tabs.map(({ props }) => props.todo.text)`), in a `for...of` loop or an assignment, and with `tab['props']`.

- [#37](https://github.com/JoviDeCroock/TactiQL/pull/37) [`27b8c12`](https://github.com/JoviDeCroock/TactiQL/commit/27b8c124db9c71793c8d98fb4d763d0bfe87def45acf4e8f100b966c73e42ddd) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - In development, reading a key that the value of a custom scalar (`JSON`) does not have gives `undefined`, as it does in production. It threw as if the key were a field the query had not asked for. A bundle built with `NODE_ENV=development` (or `tactiql transform` without `NODE_ENV=production`) is told so too, and of the members an app adds to its types of the data, which until now only a dev server's modules were.

- [#19](https://github.com/JoviDeCroock/TactiQL/pull/19) [`2a425d9`](https://github.com/JoviDeCroock/TactiQL/commit/2a425d954a738ce4407437fd8a5790c9ead086a97d646d41fdae78bc507c19c9) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A check of a large project takes less time: in a generated app of 2,000 modules it uses about half the CPU time it did.

- [#29](https://github.com/JoviDeCroock/TactiQL/pull/29) [`47c2147`](https://github.com/JoviDeCroock/TactiQL/commit/47c2147031bcb39d95341ded786672b1658a79b647b9f4fbf17faf07c9acca49) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Data typed by some of its fields that is cast to `any` further on (`(account as any).isPrivate`), or read by a key (`Reflect.get(account, 'isPrivate')`), in a function the first one calls, through a const, a member or an item of a list, is followed there: the field is fetched, or the check says where it is lost. It was missing and nothing said so.
  
  A component that hands such data to one function and casts it for another is no longer refused, and the error for a use the compiler cannot follow names the function it is in.

- [#53](https://github.com/JoviDeCroock/TactiQL/pull/53) [`a7262da`](https://github.com/JoviDeCroock/TactiQL/commit/a7262dac65d02358073d3d6aa72e438d95f8e96a4c08a4fe663f6eaeebfd02df) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Data pushed into a list kept in a record that already has entries is followed: `(byKind[key] ??= []).push(todo)`, `(byKind[key] || (byKind[key] = [])).push(todo)` and `const into = byKind[key]; into.push(todo)` with `byKind = { open: [...todos] }`. What code read of the pushed item was left out of the query without a word. Through a function that hands the list out (`listFor(key).push(todo)`) it is TACTIQL1007.

- [#51](https://github.com/JoviDeCroock/TactiQL/pull/51) [`71b754b`](https://github.com/JoviDeCroock/TactiQL/commit/71b754bb11d8165d75a4df9cef7251710c270937dac6af42ba164a282e175c40) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Data put into a list through a cast, `!`, `?.(` or after a comment (`(rows as Todo[]).push(first)`), or through another name for it (`let out = rows`, `rows ?? []`, an object, a `Map` or a ref that holds it, a function that gives it back) is followed to what reads the list. Its fields were not fetched. A list carried through a `reduce` inside a `reduce` (`todo.comments().reduce(add, all) ?? all`) is followed too, where it was TACTIQL1001.

- [#49](https://github.com/JoviDeCroock/TactiQL/pull/49) [`d1d0b51`](https://github.com/JoviDeCroock/TactiQL/commit/d1d0b51032ac07391e920395bdf8d5e327ade874ef75997e8ea3cd4195ff0567) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A list with `stableUnder` is no longer left with old values, or asked again for nothing, after a mutation. When your code reads one list with two sets of arguments, the mutation's result carries the fields of both reads. When a row links to a union whose types all have key fields, the result carries that link, as it does a link to an object type.

- [#55](https://github.com/JoviDeCroock/TactiQL/pull/55) [`8c27efd`](https://github.com/JoviDeCroock/TactiQL/commit/8c27efdff89e332eb55828ecd868660ef2c183db26f81625bab6eed9c1d5d8f0) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Reads many steps away are followed however many steps there are: a list handed through more than five functions before an item is put into it, functions that call each other with it, and a function that calls itself with more than four keys. Fields read that way could be missing without an error. A type the compiler had checked in one call no longer hides the error of a later call that is out of sight.

- [#51](https://github.com/JoviDeCroock/TactiQL/pull/51) [`f967de2`](https://github.com/JoviDeCroock/TactiQL/commit/f967de27c5c40c8f580072ac06ce171c62264b13988199915a00dc33bb054469) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Schema data taken out of a list typed `object[]` or `unknown[]` with `splice`, `reverse`, `flat`, `concat`, `reduce` and the other methods that give back a list's items is an error where a cast reads it (TACTIQL1001), as it was after `pop` and `slice`. The fields read there were in no query. Type the list by what it holds (`Todo[]`).

- [#31](https://github.com/JoviDeCroock/TactiQL/pull/31) [`281f008`](https://github.com/JoviDeCroock/TactiQL/commit/281f008f54860de531f21a2091b1023f1e1084fcdac7dbdf0b16a577b37f06e8) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A member of an object written from itself, or from another that is written from it (`window.track = window.track || (() => {})`), no longer ends the check with "Maximum call stack size exceeded" where it is called: each function it may hold is followed. A function written there directly (`window.track = window.track || ((todo) => ...)`) has its reads fetched too, where it was TACTIQL1001.

- [#41](https://github.com/JoviDeCroock/TactiQL/pull/41) [`e1124f2`](https://github.com/JoviDeCroock/TactiQL/commit/e1124f2bb05161ff59a9e6e4dbd0b475acc0c0cecd59595ddd0c42d4c94d1068) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Data put into a member typed `unknown` (`state?: unknown` of a location, `held: unknown` of a class) is an error where it is put in when something reads the member, with a cast, a guard or a call: TACTIQL1007 names the member and what takes the data out. The fields read there were in no query, and nothing said so. An object whose type only has such a member is no longer refused at a component the compiler cannot see into (`<Link to={{ ...location, state: { open: true } }} />`, TACTIQL1055), because data that would be in it is said where it is put.

- [#33](https://github.com/JoviDeCroock/TactiQL/pull/33) [`b66ed98`](https://github.com/JoviDeCroock/TactiQL/commit/b66ed9839014675c0d1713b270a07f97de2f03ea3f897f40efeac7ebf6f422c1) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A member of a union narrowed by its `__typename` and handed to a prop or parameter typed by some of its fields (`entry.__typename === 'Backfill' && <Row backfill={entry} />` with `backfill: { id: string; logs: string }`) has those fields fetched for that member only, not for every type the union can be.

- [#42](https://github.com/JoviDeCroock/TactiQL/pull/42) [`fc7159e`](https://github.com/JoviDeCroock/TactiQL/commit/fc7159ede43131409caffeec687dd23baa0e9b01f88aa15f9f1d70649dc2da40) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - The compiler no longer stops with "Maximum call stack size exceeded" on a const that names itself, or with "Cannot read properties of undefined" on an array pattern that skips an item (`const [, setX] = useState(0)`). A module that exports the generated namespace or `defineQuery` again (`export { graphql }`) keeps its import, so the build no longer fails with a missing export.

- [#22](https://github.com/JoviDeCroock/TactiQL/pull/22) [`151783a`](https://github.com/JoviDeCroock/TactiQL/commit/151783ac5d63680253459728241fea3627f541c2a0f87a616050e326a8747a7c) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - An argument whose value is `undefined` gets the schema's default when the argument is non-null (`on: Boolean! = true`). The compiled document gave the variable a default of its own, so the server got `false`, `0`, `""`, `[]` or the first enum value. The same holds for a prop passed to a component that reads a field with it, and a component that is not given that prop is no longer an error (TACTIQL1011). Documents with such an argument change: the variable is nullable (`$on: Boolean`), so persisted operations get new ids.

- [#55](https://github.com/JoviDeCroock/TactiQL/pull/55) [`8c27efd`](https://github.com/JoviDeCroock/TactiQL/commit/8c27efdff89e332eb55828ecd868660ef2c183db26f81625bab6eed9c1d5d8f0) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - - A function wrapped in `!` (`const load = (() => ...)!`) is followed as the function it is, a page function included.
  - `- -size.value` in an argument is no longer compiled to `--size.value`.
  - `if (!open) { log(); return null; }` holds the reads after it behind `open`, as a lone `return` does.
  - A `flatMap()` in an optimistic value whose function may return null is an error, as with `map()`.
  - A loader with a getter in it is read, development builds check the props of a client component exported with `export default Name`, and a watcher selects a mutation's fields again after an edit removes an `import()` of a module that exports a `Map` of functions.

- [#30](https://github.com/JoviDeCroock/TactiQL/pull/30) [`67480a6`](https://github.com/JoviDeCroock/TactiQL/commit/67480a6003b82d0bb8b13eb5855864e653a1192179442c3e1b0d7d597a731e84) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A field that the types of a union or interface return with different types (`Run.status: RunStatus!`, `Backfill.status: BulkStatus!`), or one a type makes non-null where its interface does not, is no longer TACTIQL2003. The request asks for each under a key of its own, and the code reads it by its name. `tactiql print` shows the document that is sent. The runtime part (0.5 KB) ships only in apps with such a field.

- [#22](https://github.com/JoviDeCroock/TactiQL/pull/22) [`1bfbe08`](https://github.com/JoviDeCroock/TactiQL/commit/1bfbe088313e30ba21a744fc453de496bd4910ece8c8d4fac98d4efe43f3805c) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A mutation that returns a union or an interface of payloads selects the key fields of the objects in each member, also in one the code does not read. Code that reads only the error member (`if (result.__typename === 'Failed')`) left the changed object out, and the queries that show it were not asked again.

- [#50](https://github.com/JoviDeCroock/TactiQL/pull/50) [`f50236f`](https://github.com/JoviDeCroock/TactiQL/commit/f50236fc4fcbff17f1972fae1738f0a424938965cc2d40748e81323d18585cdf) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Data put where the type says nothing of it is reported in the places that were silent. `tactiql check` now gives
  TACTIQL1160 for data given to a `useState<any>`, or to a list, `Map` or object typed `any`, also through a cast, and for a
  callback or function of yours whose parameter has `any` where the data has a type (`(row: { author: any }) => ...`,
  `Record<string, any>`, a list or tuple of rest parameters). The same goes for data that `Array.isArray` narrows to `any[]`
  through a const, a comparison, `switch (true)` or an assertion function. `JSON.stringify` and `Object.keys` handed on under
  another name (`const { stringify } = JSON; todos.map(stringify)`) are TACTIQL1351, as they are under their own name. Type
  the place with the data's type to fix any of these.

- [#51](https://github.com/JoviDeCroock/TactiQL/pull/51) [`5a1f69e`](https://github.com/JoviDeCroock/TactiQL/commit/5a1f69e0ed11beacc9b09507f417208ba1ba6818a2843f16f5b527c116096c25) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A reducer written in a `const` is checked as one written with `function`: exported, or called somewhere besides `useReducer`, its actions are more than what is dispatched, and reads of them are an error (TACTIQL1001) where they were not fetched. Keep the reducer to its `useReducer` call, or keep the id in the state.

- [#51](https://github.com/JoviDeCroock/TactiQL/pull/51) [`336a4b4`](https://github.com/JoviDeCroock/TactiQL/commit/336a4b4f10376983cf1fbf69f49eb05d6751ef67379e4c32b732d3002fa04134) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A function another module puts into an exported object through a namespace (`import * as ns`, `export * as ns`, `ns['registry']`, `const { registry } = ns`) or through an object that holds it is seen where the object is read: TACTIQL1055, as for a write to its name. The fields the new function reads were not fetched.

- [#51](https://github.com/JoviDeCroock/TactiQL/pull/51) [`3360bf9`](https://github.com/JoviDeCroock/TactiQL/commit/3360bf9f4afec304461d4e9ce609308b61399c6032c7e4206877517ac44abd75) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A function put into an object of functions by a pattern (`[registry.text] = [other]`), a loop, its own method, or through something that holds it (`held.registry.text = other`, a `Map`, a function that returns it) is seen where the object is called: TACTIQL1055 says that what runs there is not known. The fields the new function reads were not fetched. Write it by the object's own name, or in the object.

- [#57](https://github.com/JoviDeCroock/TactiQL/pull/57) [`68bc553`](https://github.com/JoviDeCroock/TactiQL/commit/68bc553ae054a2c5844195680e75d15d7da6bbe15dc06963d1f3d6208a507291) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - - `tactiql print --fixture` writes a value for a custom scalar whose type has an optional function, escapes an apostrophe in a prop's text, and finds the client of `connect(client)` through an import that ends in `.js` or uses a path alias.
  - `tactiql print` says what a query mounted later asks after `remove: { from: list }`, takes a path from the project root in a directory below it, and says when the project has no operations.
  - `tactiql usage` no longer calls a field a key of a type the config gives none (`keys: { Money: null }`).
  - `tactiql init` reads `include` as TypeScript does: `.`, `**/name.ts` and `packages/*/src`.
  - `tactiql codegen` says to run it again only when a file is out of date. With `--json`, a module that does not parse is in `diagnostics` alone.
  - `tactiql impact --json` names the project of each place in `notKnown` when it reads several.
  - A schema or config with a space JSON does not take (a no-break space) is refused where that space is.

- [#51](https://github.com/JoviDeCroock/TactiQL/pull/51) [`062a6ea`](https://github.com/JoviDeCroock/TactiQL/commit/062a6ea42ad3b9c7e0b6717e3ab3477e13b2381357d65a1e01d5f15d2e61ae20) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A function or component you give to a library's chart or table (`<Tooltip formatter={(value, name, item) => ...} />`) and
  that reads fields of the row it is called with is reported as TACTIQL1352 in more shapes: `(item ?? {}).done`,
  `(item || {}).done`, `'done' in item`, a row assigned to a variable or put in an object first, a function of your own that
  is called `Number` or `String`, and a row in a type with more than forty members. These fields were missing at run time
  and nothing said so.

- [#52](https://github.com/JoviDeCroock/TactiQL/pull/52) [`745a6f4`](https://github.com/JoviDeCroock/TactiQL/commit/745a6f487d8c50ff3d72cee4922c36b97e15b38185f8889eb4c305dce3e9026c) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A function that gets schema data as `any` on its way from the data to it is an error, where what it read was left out of the query without a word:
  
  - a package that is given your rows and calls a function beside them with a value it types `any` (`columns: { render(row: any): ReactNode }[]`) is TACTIQL1352 where that function reads a name of a field of the rows. Type the parameter as a row and the field is selected.
  - a function that comes in as a parameter or a prop typed with an `any` parameter and is handed on by name (`items.map(render)` of `render: (item: any) => ReactNode`) is TACTIQL1160, as calling it (`render(items[0])`) already was. In a function or component generic in the data it is TACTIQL1007 or TACTIQL1352.

- [#34](https://github.com/JoviDeCroock/TactiQL/pull/34) [`5971381`](https://github.com/JoviDeCroock/TactiQL/commit/59713819f41725256c2cc657b2e8faa30b2dd5979682a81e2747e4a77f0923b5) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Styles, event handlers and refs that an app's shared components hand on to a component made by a library
  (`<Box {...{ name, onBlur, ...props }} />` with ``const Box = styled.div`...` ``) are no longer taken for query data. Each
  was an error (TACTIQL1055 or TACTIQL1007), also in an app where the component is never given any, and blocked its whole
  check.

- [#49](https://github.com/JoviDeCroock/TactiQL/pull/49) [`2bf71d7`](https://github.com/JoviDeCroock/TactiQL/commit/2bf71d7a463b51589ef32ba57047ce467a91a232a31f6f025d3cb4b2c60c8edf) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `insert: { into, value }`, `remove: { from, value }` and a subscription's `insert: { into }` and `remove: { from }` compile when the list is written in shorthand, as `into: into` does. The compiled module was not valid JavaScript before.

- [#47](https://github.com/JoviDeCroock/TactiQL/pull/47) [`9baca00`](https://github.com/JoviDeCroock/TactiQL/commit/9baca004531145ee6cf9659ffa8c66189f82a5d88c3c4f56d290389f48cfc49e) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - - An argument that can throw is an error (TACTIQL1015) also after `new X()` whose field initializer may throw, with a getter read by key (`box['count']`), and with a zero bigint divisor in hex, octal or binary.
  - A `reduce` callback in a generic function that takes its arguments as a list (`(...args) => ...`) is an error: the field it read was missing.
  - A condition stays on a query (`@include`) when the module assigns an object's function again, and a nested list that is always asked is paged also when a condition asks it first (it was TACTIQL1165).
  - The fix for TACTIQL1186 follows a client that a module exports under another name, and the note on private caches says nothing of a `stale` that is not written in the call.
  - `api.fetch()`, `api.query()` and `api.preload()` settle when something else ends their request: they threw a TypeError, or with a `signal` never settled.
  - The language server answers a malformed message with an error instead of ending. Commands that messages name (`tactiql at`, `usage`, `impact`, `lsp`) are printed as the project runs them.
  - When Next.js's shared compiler does not start, the warning says why.

- [#49](https://github.com/JoviDeCroock/TactiQL/pull/49) [`129caa1`](https://github.com/JoviDeCroock/TactiQL/commit/129caa14fc22565d244f1a2d7a68e9e8464c060defd5349be3512ce193654296) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - The operations snapshot is written after several saves in quick succession. When a request compiled every module that the saves left to follow up on, a dev server kept the old snapshot until the next request.

- [#51](https://github.com/JoviDeCroock/TactiQL/pull/51) [`6dc48c8`](https://github.com/JoviDeCroock/TactiQL/commit/6dc48c84209b803634cae3a34fd98acd5ee01e87f3136159adc6fc09eaebe37a) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A spread that may write a property leaves what was written before it: `{ todo: first, ...(flag ? { todo: other } : {}) }`, `...(flag && { todo: other })` and the same in the attributes of an element read their fields of both. The fields were missing for the first.

- [#38](https://github.com/JoviDeCroock/TactiQL/pull/38) [`7dcb837`](https://github.com/JoviDeCroock/TactiQL/commit/7dcb8377676027eb48241545c2dc084ed7ac155a47d5f3e2aee51ac81cfea6e2) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A test of an element's props no longer counts as a read of everything in them: `typeof child.props === 'object'`, `child.props !== null` and `'onClick' in child.props` were TACTIQL1001 in any project that hands schema data to some component. The note of a guard on a list made from the pages of a feed (`nodes.length === 0`) says that it is query data, and no longer that it is the component's own state.

- [#57](https://github.com/JoviDeCroock/TactiQL/pull/57) [`3379e43`](https://github.com/JoviDeCroock/TactiQL/commit/3379e43be0bba0707add4aa0371125898a585ac5ddb86b0ff4c82dfed96994cf) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - - Fixes that messages suggest compile as written: a cast is put in parentheses (`(t as Todo).id`), a missing object is written with the key fields of its own type, arguments name the variables of your code also inside an object or a list, and a wrapper around `mutation.move` types its parameters as the generated method does.
  - TACTIQL1120 no longer offers to remove a method that `export { run }` or `{ run }` still names, and TACTIQL1020 no longer suggests `unknown` for a union.
  - `pending['then']` with the key in a constant is read as `pending.then`: it was a warning.
  - Messages say the config gives a type no key where it does, name the path a `lazy` loader leaves unwritten, and spell plurals and articles (`repositories`, `a User`).
  - A file in a directory beside the project whose name starts with the project's (`app-ui` beside `app`) is printed with its whole path.
  - TACTIQL1250 says to update Graphcache to version 9, the one the generated file is typed for.

- [#27](https://github.com/JoviDeCroock/TactiQL/pull/27) [`8bc6fac`](https://github.com/JoviDeCroock/TactiQL/commit/8bc6fac5cac8527c9e28381df7c22913e678e1cd65276f890cd51a4092a02d84) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Schema data that is thrown is an error (TACTIQL1160): `throw result.problem`. What catches it has it typed `any` or `unknown`, so the fields read there were missing and nothing said so. Throw the fields: `throw new Error(result.problem.message)`.

- [#31](https://github.com/JoviDeCroock/TactiQL/pull/31) [`32e36f6`](https://github.com/JoviDeCroock/TactiQL/commit/32e36f6ff1952dca0c465f5c813e978113e2961c1d209ba78cfa1d30789a836f) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A check ends in seconds where it ran out of stack or did not end: a value handed to an `any` prop whose type links a thousand others (the types a codegen writes for another client), a function that takes a `z.ZodType`, and schema data handed to a recursive type, which is TACTIQL1017 at once. Whether schema data can be in a type at all is now asked once per type.

- [#24](https://github.com/JoviDeCroock/TactiQL/pull/24) [`5deeabe`](https://github.com/JoviDeCroock/TactiQL/commit/5deeabe491e987d98a4096681d6082b748afbc2a8e5e6ac69c962a3fd53ed1f0) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - These programs are no longer refused:
  
  - A plain object that holds no query data: with a conditional spread for a component a library makes (`<Input style={{ ...(wide ? { width: 100 } : {}) }} />` of a `forwardRef`, was TACTIQL1055), as the value of a `createContext<any>` (TACTIQL1160), or assigned to an object of the browser (`Object.assign(navigator, { ... })`, TACTIQL1007).
  - An argument that tests what it reads, `query.runs({ limit: range ? range.size : 5 })`, below a check of the answer (`if (schedule.__typename !== 'Schedule') return null;`, was TACTIQL1015). Where that error remains, it says whether the check has to hold or not.

- [#29](https://github.com/JoviDeCroock/TactiQL/pull/29) [`d26569b`](https://github.com/JoviDeCroock/TactiQL/commit/d26569b0becf5c7687f9393c4287e384fc7af9d4eae88dfca3f61ca67f4cdf54) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `Object.assign(navigator, { clipboard: { writeText: vi.fn() } })` and `<StyledLink to={{ ...to }} />` are no longer errors where they hold no schema data.

- [#43](https://github.com/JoviDeCroock/TactiQL/pull/43) [`e606033`](https://github.com/JoviDeCroock/TactiQL/commit/e606033db8da5b9919de43b02ef196dfa462b8ed8888b7b164548604d590068f) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A check of a project with large generic types asks the type checker up to a third fewer questions.

- [#28](https://github.com/JoviDeCroock/TactiQL/pull/28) [`e90aced`](https://github.com/JoviDeCroock/TactiQL/commit/e90aced954bd958a85b5f3198c95243a139c5dd219bafdea7d1367c1ec06160a) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Data typed by some of its fields and handed on is also followed where the function that reads more of it is generic (`<T extends Pictured>(account: T)`), takes it as `unknown` or `object` and casts or tests it (`(account as Pictured).imageUrl`, `'imageUrl' in account`), or is run through `.call`, `.apply`, `.bind` or `Reflect.apply`. The fields read there were missing and nothing said so.

- [#23](https://github.com/JoviDeCroock/TactiQL/pull/23) [`8a88da8`](https://github.com/JoviDeCroock/TactiQL/commit/8a88da8ebbcb4c612b354e49d8d0fea94d653eec12ada1ff4019616e26a104ac) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Data handed to a place typed with some of its fields, and from there to code whose type names more of them, is now fetched
  with those fields too. In this example the query left out `imageUrl`, and nothing said so:
  
  ```tsx
  function image(account: { slug?: string; imageUrl?: string }) {
    return account.imageUrl ?? `/generated/${account.slug}.png`;
  }
  
  function Header({ account }: { account: { slug?: string; name?: string } }) {
    return <img src={image(account)} alt={account.name} />;
  }
  ```
  
  The same goes for data a hook returns with such a type, and data kept in a context, a store or an object with one.

- [#34](https://github.com/JoviDeCroock/TactiQL/pull/34) [`b0b1d14`](https://github.com/JoviDeCroock/TactiQL/commit/b0b1d1451ee2750f7f5944782de9103c802e42b9a878ebc8fbdba8b351c7aeef) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - An object that spreads data and writes some fields after it (`{ ...plain(todo), avatar: todo.avatar() }`) no longer asks
  the data for the fields written there. The check refused those that take arguments (TACTIQL1016), and the query fetched
  the others for nothing.

## 0.1.1

### Patch Changes

- [`056b106`](https://github.com/JoviDeCroock/TactiQL/commit/056b106e36df53d7b24f0172f76e1f36a75ec63524dccf89d9ce5670be42b799) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A helper may add a value to a copy of the data under any name: `const toRow = (todo: Todo) => ({ ...todo, label: todo.text })` compiles also when another schema type has a field called `label`.

- [`7865d14`](https://github.com/JoviDeCroock/TactiQL/commit/7865d14c493669f11ff969f7383d70c430c53eaee83ea59a7854567fa296c4e7) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A TanStack Router context typed with `Api` no longer reports TACTIQL1160 in the generated route tree.

- [`b22ca70`](https://github.com/JoviDeCroock/TactiQL/commit/b22ca70d2876cfa2f1a68e66c86ec614f217fc22f144d72402b8cd917c6977b8) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - In a component given data, a field's arguments may be a module-level const object (`user.avatar(SMALL)`) or one of two object literals a prop picks (`user.avatar(big ? { size: 96 } : { size: 32 })`), as in a component that starts its own query. A field called in a loop with each item of a list (`SIZES.map((size) => user.avatar({ size }))`) is TACTIQL1005 in a component given data and TACTIQL1004 in one with its own query, and now says to write one call per value, listing them where the list is written out.

- [`64cc3ea`](https://github.com/JoviDeCroock/TactiQL/commit/64cc3ea8d100357451a1b11c7c295c1bb27333ae4f1f875f53d2cf844837ccec) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A field a component reads under a prop that `cloneElement()` sets is fetched. It was left out of the query when the element itself was written without that prop, with no diagnostic.

- [`5667bb5`](https://github.com/JoviDeCroock/TactiQL/commit/5667bb5d5c1b3e1177ac1a8fca85de059145010a0d3b289cbc855d4354e60a4b) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A generic helper that returns a member of what it is given (`nodesOf(user.repositories)` of `nodesOf<T>(connection: { nodes: readonly T[] })`) is followed to the data its caller passes, where it was error TACTIQL1001. A helper that also puts that data into a list it is given, a cache or JSON is now an error; what was read from there was missing without a word.

- [`ba6a2d9`](https://github.com/JoviDeCroock/TactiQL/commit/ba6a2d9256844e63dda98420e358eecba6d04b62362e13904292358f69cd73e2) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Data handed to a package under a key, in a spread, or at a type the call leaves open is reported for what it is (TACTIQL1352), with the fields to hand over instead. More errors now show a form that compiles for the code they are about.

- [`300f6a8`](https://github.com/JoviDeCroock/TactiQL/commit/300f6a8095d9d5c7cbd06e9b44d46896ff3ca07e6c2bc671daa131975b4a6710) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A library call that puts data under a name of other data, `R.assoc('author', viewer, todo)`, remeda's `set(todo, 'author', viewer)` and `addProp(todo, 'owner', viewer)`, is followed as `{ ...todo, author: viewer }`. It was refused with TACTIQL1352. A template beside the data, `t('{text} left', todo)`, is no longer taken for a misspelt field, and the advice for `Object.assign(draft, [first])` on a list keeps the list.

- [`3ea13a2`](https://github.com/JoviDeCroock/TactiQL/commit/3ea13a23f24296797e08389e1123c958289731571c3c09a056e5b88c013e4d46) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `todo.comments.bind(todo)`, `.call(todo, …)` and `.apply(…)` on a field with optional arguments are error TACTIQL1002: they passed the type check and failed at run time. Its advice no longer suggests one of them.

- [`12ed28d`](https://github.com/JoviDeCroock/TactiQL/commit/12ed28dc04db314e8689e4b113c2a73330a12fe1722759228d9280411c11370f) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `'author' in hit`, `hit.hasOwnProperty('author')` and `Object.hasOwn(hit, 'author')` on query data ask whether the object is of a type that has the field. They were false whenever no other code read the field, with no error, so a search result narrowed with `in` took the wrong branch.

- [`0f20e30`](https://github.com/JoviDeCroock/TactiQL/commit/0f20e30acb3b5f8f7f1b03e9f9cce3217a1b433409d99deca3c8c34ff717967b) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A field with optional arguments that is called after it was taken out of its object (`const { comments } = todo; comments({ first: 2 })`, or a prop typed `Todo['comments']`) is an error, TACTIQL1002, which says where to call it. The call passed the type check, was in no query and failed at run time. The quick fix of TACTIQL1002 no longer writes `()` inside the braces of a destructuring.

- [`c90ce6c`](https://github.com/JoviDeCroock/TactiQL/commit/c90ce6c3eafc0cf029f5ec5aa032c33b75864b0abc2fd198b3b878d6c1bbe65d) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A test's own helpers may take a fixture or make one: `renderWith(ui, fixture: ClientFixture)` and `listFixture(todos: Todo[])` were compile errors (TACTIQL1008, TACTIQL1016).

- [`8877536`](https://github.com/JoviDeCroock/TactiQL/commit/8877536bda2fbabc99905d025516a3399e0564532878985ec31be83b77e1ffee) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A form given a copy of the data with a member your code adds, `useForm({ defaultValues: { ...todo, owner: viewer } })`, reads the paths it is asked for: `register('owner.name')` selects `name` on the viewer. The copy in a const left the field out with nothing said; written in place it was refused and selected several levels of the schema.

- [`118f4a0`](https://github.com/JoviDeCroock/TactiQL/commit/118f4a0e52d43dec3715a39c69b5eae8d5450cbc7e77a9965fd3094fbae460d9) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A generic hook that computes with `useMemo` from what it is given (`useSorted(todos, (todo) => todo.text)`, `useFiltered`) is followed like one typed with the schema type, where it was error TACTIQL1001.

- [#6](https://github.com/JoviDeCroock/TactiQL/pull/6) [`3f9b100`](https://github.com/JoviDeCroock/TactiQL/commit/3f9b1000d112a74ff25363d575ade401e52dd281a15105e7c263cad03efd8d2a) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - The code of a component made with `lazy()`, or with `next/dynamic` in the query's module, loads beside the query, where the component is certain to render, instead of after the answer.

- [`a149658`](https://github.com/JoviDeCroock/TactiQL/commit/a1496580f9821aa52f5e7409bfca09516b3ba8b8196aa10b55a59ca84f962de9) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A field a component reads under a prop that a library adds to it is fetched: `selected` by Material UI's `Tabs`, `in` by react-transition-group, any prop by Radix UI's `Slot` and `asChild` (so shadcn/ui). It was left out of the query when the element was written without that prop, with no diagnostic.

- [`38da2cb`](https://github.com/JoviDeCroock/TactiQL/commit/38da2cb17c8f1465dbc9375d9b574b57a1021c7ad44f4a0bb0b80ddea2e73460) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `tactiql print --fixture` tests a list argument for a value it holds in the line that shows how to answer per value (`states?.includes('OPEN')`), where it compared the list with a string, a test that was always false.

- [`895d7bb`](https://github.com/JoviDeCroock/TactiQL/commit/895d7bb0f1f646a10ca0d3e87fedfc330a94f180ee5d16697ea7bb7f3d390a49) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A generic `pick(obj, keys)` that copies each key in a `for (const key of keys)` loop selects the fields the call names, as one written with `Object.fromEntries(keys.map(...))` does, for a list or rest keys. Where the function adds to the list of keys, hands it to a function that may change it, or assigns the loop's key, TACTIQL1013 now says which line does it; before, a list changed that way in a `map` helper fetched only the keys the call wrote.

- [`2f6e262`](https://github.com/JoviDeCroock/TactiQL/commit/2f6e26223571136285e56660c1b6c8e8b99a24c83f3f6ff66e078c3d35d52e7a) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A function handed to a package's function, `R.filter((todo) => todo.done)`, whose reads are in no query is reported (TACTIQL1020) also where another call of that package has an error.

- [`4c26147`](https://github.com/JoviDeCroock/TactiQL/commit/4c261470d538b3067468fc5ecc9985c62bb6b0a991d6eb1e30b4ab02e165a466) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A production build fails on a read that ends in no query (TACTIQL1020), as `tactiql check` does. It built, and the page read `undefined`.

- [`daf017d`](https://github.com/JoviDeCroock/TactiQL/commit/daf017d07dff411a20c9928b2223f32827ec6bea24b5c62be2a3e4210d7c860f) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Saving a component many modules use is fast when the save changes only comments, layout, the text of a host element or its `className`: no other module is compiled again. In an app of 500 modules such a save took several seconds and takes under 0.1 s.

- [`8316de1`](https://github.com/JoviDeCroock/TactiQL/commit/8316de1f6c5612d32787c11941517a6ba87e753a516ffca729ddadc68e9b5904) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A function whose parameter mixes the types of a mutation's result, `unwrap(result: Order | ErrorResult)`, is reported (TACTIQL1008) with the fix for it: a type guard that takes `{ __typename: string }`, called where the result is read.

- [`ab1818d`](https://github.com/JoviDeCroock/TactiQL/commit/ab1818dabce55b4159097ec978ac7335f308373fb573de7f08d771ed832415f1) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - TACTIQL1005 on an argument that reads a module's `let` says so, and that declaring it with `const` is the fix when it never changes.

- [`02d0c44`](https://github.com/JoviDeCroock/TactiQL/commit/02d0c44ca19e6241f63eb7ec4b0a251114961861c5b9c207ae5cb2b136d21546) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - State that is an object is followed by its members: `useState({ step: 1 })` that is later set to `{ step: 2, todo }`, `useState<{ todo?: Todo }>({})`, `useState({ index: 0, todo: todos[0] })`. And a form that sets `{ ...form, text }` fetches only the fields it shows, not every field of the todo.

- [`5e88f57`](https://github.com/JoviDeCroock/TactiQL/commit/5e88f572993a7c67210f01a2a16c731445b51c38859689e61fd8a8d75aaec3f9) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Calls of one subscription field in one component or hook with the same arguments (the same literals, or the same variables) are one operation and open one stream; each call keeps its own value and options.

- [`5a163cf`](https://github.com/JoviDeCroock/TactiQL/commit/5a163cfb041eb8b28a6d732bcb460f4200a2540904aea6054f4919ae4df02277) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A path given to a library is followed into a member your code added to a copy of the data: `get({ ...todo, owner: viewer }, 'owner.name')`, `sortBy(rows, 'owner.name')`, a grid's `field: 'owner.name'`. The field was left out of the query with nothing said. So is each key of remeda's `prop(todo, 'author', 'name')`.

- [`ba6a2d9`](https://github.com/JoviDeCroock/TactiQL/commit/ba6a2d9256844e63dda98420e358eecba6d04b62362e13904292358f69cd73e2) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - An object of plain values typed as a schema type (`const start: PageInfo = { __typename: 'PageInfo', hasNextPage: true, endCursor: null }`) is read without an error, and `reduce` may start from `new Array<Todo>()`.

- [`ba6a2d9`](https://github.com/JoviDeCroock/TactiQL/commit/ba6a2d9256844e63dda98420e358eecba6d04b62362e13904292358f69cd73e2) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A component whose props are a union of objects (`{ todo: Todo; kind: 'a' } | { todo: Todo; kind: 'b' }`) reads its data like any other. It was TACTIQL1007 where the component is rendered.

- [`26a2554`](https://github.com/JoviDeCroock/TactiQL/commit/26a25545e074fc395e253c26fb7eb50af1d92718713cb9b69c484c7f93f304d1) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Two components of a module may each hold a function of the same name made in `useMemo`, `const pick = useMemo(() => (todo: Todo) => todo.done, [])`. The second was refused with TACTIQL2001.

- [`e5cd09a`](https://github.com/JoviDeCroock/TactiQL/commit/e5cd09a0d84bd6e2abe947c2f7faeee5b62336b0311e6240c60009bb24aef217) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A mutation that returns no object (`deleteTodo: Boolean!`), called without saying what it changes, is warning TACTIQL1374: when it succeeds nothing on screen changes and nothing is asked again, so a deleted row stays. Say `{ remove: todo }`, `{ refetch: ['Todo'] }` or `{ refetch: false }`. Until now only a development console message said so, at the first call.

- [`6b1df8d`](https://github.com/JoviDeCroock/TactiQL/commit/6b1df8d12e7ae52bbde6798338c87e7162af828cd7e8febd7300f01141ab5676) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `tactiql check`, `codegen` and `print --fixture` say when `scalars` gives a custom scalar a type JSON does not have (`{ DateTime: 'Date' }`). The server sends a string, so `createdAt.toISOString()` passed the type check and a fixture's test, and threw in production.

- [`2f6e262`](https://github.com/JoviDeCroock/TactiQL/commit/2f6e26223571136285e56660c1b6c8e8b99a24c83f3f6ff66e078c3d35d52e7a) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A dev server does not write the operations snapshot after an edit that leaves a function's reads in no query (TACTIQL1020), as `tactiql codegen` does not.

- [`3ecdca2`](https://github.com/JoviDeCroock/TactiQL/commit/3ecdca2575ea2d3081d05324ef3d9fcacef9aad9e923d29b54365f84b76e55f8) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - In an app with a mutation, a dev server that keeps the operations snapshot no longer analyses every module after each save to write it: 44 ms instead of 1.35 s in an app of 300 modules.

- [`b8b930d`](https://github.com/JoviDeCroock/TactiQL/commit/b8b930d0d92315a408ee76fc829a6f75074cf6135e4f98886a6f6e055dbd7062) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A part of a file that a code splitter takes out is compiled, such as a route's component in TanStack Start: it no longer fails with "startQuery() reached the runtime without being compiled". Where another plugin cut the file before TactiQL saw it, the build says so.

- [`d9cff60`](https://github.com/JoviDeCroock/TactiQL/commit/d9cff60582e838c08c7511c8baf66bf5be0cd7764676690f8ed81f31cfbbf0e5) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Two components that read one field of the same object, each with a constant of its own (`user.avatar({ size: SMALL.size })` and `user.avatar({ size: LARGE.size })`), are no longer refused with TACTIQL2005.

- [`ba6a2d9`](https://github.com/JoviDeCroock/TactiQL/commit/ba6a2d9256844e63dda98420e358eecba6d04b62362e13904292358f69cd73e2) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Reads that ended in no query are now fetched or reported: a member added to a copy of the data (`{ ...todo, owner: viewer }`, then `row.owner.name`), functions of one name in several components of a file, and a function given to a library's curried `find`, `map` or `filter`.

- [`131d5fe`](https://github.com/JoviDeCroock/TactiQL/commit/131d5fe81b50f08c89a93aeededd4cf648fab6a644c1145184a54d7e4842335b) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - TACTIQL1012 for props handed on whole (`<Face {...props} />`) names the prop that carries the field's argument (`look` of `user.avatar({ size: look.size })`) and the component by its name, and says to pass each prop by name, where it named the argument (`size`) and suggested a line without the component's other props.
