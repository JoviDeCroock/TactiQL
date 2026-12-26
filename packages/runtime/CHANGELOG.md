# @tactiql/runtime

## 0.1.2

### Patch Changes

- [#8](https://github.com/JoviDeCroock/TactiQL/pull/8) [`d84269c`](https://github.com/JoviDeCroock/TactiQL/commit/d84269cd756382b1c1f69047e1a709a528099ac5e3ae21054f065813a66aa7a4) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - The optional rejectPartialQueries exchange keeps a failed query from writing a false null to Graphcache when the client rejects partial data.

- [#58](https://github.com/JoviDeCroock/TactiQL/pull/58) [`91cf298`](https://github.com/JoviDeCroock/TactiQL/commit/91cf29824bd36203ee948b2dcf72e8c1afca974f0e252127dfe8b8888e675867) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - An optimistic value whose arms are different types of a union or interface shows every arm while the mutation runs. An arm did not show where the types differ in what a field is (`owner` is a User on one and a Team on the other, or a text on one and an object on the other), or where one of them has no key fields (`c ? { __typename: 'ClosePayload', issue: { ... } } : { __typename: 'Issue', ... }`). A field that is an object with key fields on one type and a plain value on the other was refused with TACTIQL1074, and is accepted now.

- [#25](https://github.com/JoviDeCroock/TactiQL/pull/25) [`8cd15a5`](https://github.com/JoviDeCroock/TactiQL/commit/8cd15a58956d41262b5ad17ee6a7033fac6fb2953e75caaecc6b16f00c6f7994) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A mutation that returns an error type (`PythonError`: no key fields, a name ending in `Error`) no longer has every query asked again that has the type in a union (`stateOrError: State | PythonError`). With urql's document cache, only the queries that show such an error, or have a field of exactly that type, are asked.

- [#49](https://github.com/JoviDeCroock/TactiQL/pull/49) [`5e7ffac`](https://github.com/JoviDeCroock/TactiQL/commit/5e7ffac64856785792ae3e389b826c630add7b5165a6bd916a0278bd7f387126) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A subscription's event carries the objects without key fields that your screens show of the object it changes (a price, a place), and writes them with its other fields. They kept their old value before, without a word. Where an event cannot carry all your queries read there, `tactiql print` names the field with the others the event does not update.

- [#54](https://github.com/JoviDeCroock/TactiQL/pull/54) [`fec815f`](https://github.com/JoviDeCroock/TactiQL/commit/fec815f70624fc3dcb23671410e45b61a6ae1ec39e529063b9bbc273868b6af1) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - On `normalizedCache()`, the end of a subscription's stream is no longer handed out as its last event again (a reducer counted that event twice), and an event with neither data nor errors is an error, as on the default cache.

- [#36](https://github.com/JoviDeCroock/TactiQL/pull/36) [`cc0d7ba`](https://github.com/JoviDeCroock/TactiQL/commit/cc0d7ba18d31b575e5de0f4ae11eb60f6607e36c1bbaa150d9c80d0319a6c791) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A component that hydrates and has a `QueryBoundary` or `Suspense` below it (a list with a boundary in each row) renders
  once. React rendered it again right after it hydrated, which React 18 answered by throwing away the server's HTML of each
  boundary below (error [#421](https://github.com/JoviDeCroock/TactiQL/issues/421)) and React 19 by rendering the component once more for each.

- [#37](https://github.com/JoviDeCroock/TactiQL/pull/37) [`27b8c12`](https://github.com/JoviDeCroock/TactiQL/commit/27b8c124db9c71793c8d98fb4d763d0bfe87def45acf4e8f100b966c73e42ddd) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - In development, reading a key that the value of a custom scalar (`JSON`) does not have gives `undefined`, as it does in production. It threw as if the key were a field the query had not asked for. A bundle built with `NODE_ENV=development` (or `tactiql transform` without `NODE_ENV=production`) is told so too, and of the members an app adds to its types of the data, which until now only a dev server's modules were.

- [#49](https://github.com/JoviDeCroock/TactiQL/pull/49) [`d1d0b51`](https://github.com/JoviDeCroock/TactiQL/commit/d1d0b51032ac07391e920395bdf8d5e327ade874ef75997e8ea3cd4195ff0567) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A list with `stableUnder` is no longer left with old values, or asked again for nothing, after a mutation. When your code reads one list with two sets of arguments, the mutation's result carries the fields of both reads. When a row links to a union whose types all have key fields, the result carries that link, as it does a link to an object type.

- [#42](https://github.com/JoviDeCroock/TactiQL/pull/42) [`db2e79d`](https://github.com/JoviDeCroock/TactiQL/commit/db2e79dad2d3b1d3c8c051066e182d64f4c9ceb919fd8ed28a2135bbdaab95d7) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - - With Graphcache and `@inContext`-like operation directives, a mutation sent with other values no longer makes each later mutation send an extra query, and `isRefreshing()` goes back to `false`.
  - `api.watch()` no longer shows data from before `update(null)` while the next argument loads.
  - `mockClient()` keeps the first part's fields of a list that a deferred part also selects from.

- [#54](https://github.com/JoviDeCroock/TactiQL/pull/54) [`6bc39c3`](https://github.com/JoviDeCroock/TactiQL/commit/6bc39c3d85ffe918250dfeb2de203bb2e438a133ad9ce526fd212af267b490bb) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - In Preact, a component whose variables change while a mutation has a query of the new variables asked again waits for that request: the query was sent a second time.

- [#56](https://github.com/JoviDeCroock/TactiQL/pull/56) [`47bc604`](https://github.com/JoviDeCroock/TactiQL/commit/47bc6045f08aed7e1b8f79a308546ff2072b24e2d479dd52c4992d094e7d74d4) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - Three fixes for server rendering and tests. `hydrationStream().into()` puts the scripts of the first flush in the document's `<head>` also when React's buffer ends inside `</head>`; they came after `</html>` then, and the page could ask again for what the server had sent. A client that replaces another of the same session under a mounted `<Hydrate>` gets the later parts the server streams, where it asked for the query again. `mockLive(feed, undefined, { loading: true })` goes on loading when a reader leaves, until it is undone.

- [#30](https://github.com/JoviDeCroock/TactiQL/pull/30) [`67480a6`](https://github.com/JoviDeCroock/TactiQL/commit/67480a6003b82d0bb8b13eb5855864e653a1192179442c3e1b0d7d597a731e84) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A field that the types of a union or interface return with different types (`Run.status: RunStatus!`, `Backfill.status: BulkStatus!`), or one a type makes non-null where its interface does not, is no longer TACTIQL2003. The request asks for each under a key of its own, and the code reads it by its name. `tactiql print` shows the document that is sent. The runtime part (0.5 KB) ships only in apps with such a field.

- [#26](https://github.com/JoviDeCroock/TactiQL/pull/26) [`b1fb0d7`](https://github.com/JoviDeCroock/TactiQL/commit/b1fb0d7b112aa928bd41e6429d93e5326cc5fdeb31863db73856bd312cc5fd11) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `pollInterval` goes on after a first load that failed: the `QueryBoundary` that shows the failure asks again on each tick, keeps its fallback until an answer is in, and then shows the component with it. Queries and feeds, in React and Preact.

- [#21](https://github.com/JoviDeCroock/TactiQL/pull/21) [`dfb221a`](https://github.com/JoviDeCroock/TactiQL/commit/dfb221a6c26db12792d4b849501126d25c6ea227a2a9133ae9aabdc6a8ec244e) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - After `resetHydration()` a test can hydrate the same server response again: whether the client of the page before was garbage collected no longer decides if its queries are asked again.

- [#47](https://github.com/JoviDeCroock/TactiQL/pull/47) [`9baca00`](https://github.com/JoviDeCroock/TactiQL/commit/9baca004531145ee6cf9659ffa8c66189f82a5d88c3c4f56d290389f48cfc49e) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - - An argument that can throw is an error (TACTIQL1015) also after `new X()` whose field initializer may throw, with a getter read by key (`box['count']`), and with a zero bigint divisor in hex, octal or binary.
  - A `reduce` callback in a generic function that takes its arguments as a list (`(...args) => ...`) is an error: the field it read was missing.
  - A condition stays on a query (`@include`) when the module assigns an object's function again, and a nested list that is always asked is paged also when a condition asks it first (it was TACTIQL1165).
  - The fix for TACTIQL1186 follows a client that a module exports under another name, and the note on private caches says nothing of a `stale` that is not written in the call.
  - `api.fetch()`, `api.query()` and `api.preload()` settle when something else ends their request: they threw a TypeError, or with a `signal` never settled.
  - The language server answers a malformed message with an error instead of ending. Commands that messages name (`tactiql at`, `usage`, `impact`, `lsp`) are printed as the project runs them.
  - When Next.js's shared compiler does not start, the warning says why.

- [#32](https://github.com/JoviDeCroock/TactiQL/pull/32) [`21f3970`](https://github.com/JoviDeCroock/TactiQL/commit/21f3970261564ab2987d9490d261ab7083a75eda7aff7746c645696c63d4a24e) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A component that renders while a transition of it waits for other arguments (typing in a search field while the last search is on its way) no longer asks again for what is on screen. With `requestPolicy: 'cache-and-network'` it asked once per answer, in a loop, until the transition was done. And a request with `partial: true` whose answer has an error under its data is sent once with `cache-and-network` and `network-only`, not twice.

## 0.1.1

### Patch Changes

- [#6](https://github.com/JoviDeCroock/TactiQL/pull/6) [`3f9b100`](https://github.com/JoviDeCroock/TactiQL/commit/3f9b1000d112a74ff25363d575ade401e52dd281a15105e7c263cad03efd8d2a) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - The code of a component made with `lazy()`, or with `next/dynamic` in the query's module, loads beside the query, where the component is certain to render, instead of after the answer.

- [`6b04ab9`](https://github.com/JoviDeCroock/TactiQL/commit/6b04ab902239dd7228778b099142131fe7a5a0418c97b38f7518ec0db12569aa) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - `next dev` with Cache Components no longer stops a page that fetches with "encountered unstable value `Date.now()`": on a server, urql's debug events are not sent.

- [#5](https://github.com/JoviDeCroock/TactiQL/pull/5) [`3006dd9`](https://github.com/JoviDeCroock/TactiQL/commit/3006dd9e79d60d6b10171191597fa79de4a3f4280fd3784d5b060797cc028607) Thanks [@JoviDeCroock](https://github.com/JoviDeCroock)! - A refetch, a poll or a query asked again after a mutation keeps the objects that did not change: a `memo` row whose data is the same does not render again.
