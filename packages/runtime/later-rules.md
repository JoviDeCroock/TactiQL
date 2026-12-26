# `<Later>` at run time: the rules

One rule per line, then the test that holds it. `later/` (`suite.ts` and its parts) runs in React (`react-later.test.ts`) and Preact
(`preact-later.test.ts`), on urql's document cache and without a cache, unless the line names Graphcache;
`later-live.test.ts` runs in Preact on all three. The code: `src/parts.ts` (status, places, responses),
`src/payloads.ts` (the payloads), `src/bindings.ts`, `src/pages.ts` and `src/signals.ts` (the readers).

## When the part is in

Every rule has a test; a new rule comes with one.

- A `<Later>`'s part is in on an object when every path of its `has` is there (`in`, never a read; `null` or an empty list on the way counts as there; `"*"` is every item); then it renders its children. — later/first-loads.ts › a first load in parts › shows the first part, then the comments
- A `<Later>` with `has: []` (nothing to tell by) is pending while its response may still bring parts, in once it is complete, and fails with the errors that came under its object (any field: it names none). — later/first-loads.ts › a <Later> whose part tells nothing by its fields (has: []) (both)
- A value no query handed out (an inserted row, a fixture) is in when it has the part's fields, and fails at once when it does not. — later/after-first-load.ts › mutations and values no query handed out › a value no query handed out
- Pending: the object lacks the part and its response may still bring it (a reader holds the request open, it did not settle, its latest result says `hasNext`). — later/first-loads.ts › a first load in parts › a part that never comes: pending stays, and nothing else is asked
- A server that answers in one piece never shows pending. — later/first-loads.ts › a first load in parts › a server that answers in one piece

## Around a first load in parts

- A persisted operation whose document was stripped (only its id is sent) is answered in parts as one with its text: nothing tells it does not defer, so its payloads are followed. — later/first-loads.ts › a first load in parts › a persisted operation whose document was stripped (document cache, no cache)
- A lazy component inside `<Later>`: its code loads when it renders, once the part came, and `pending` shows until both are in. — later/first-loads.ts › a first load in parts › a lazy component inside <Later> (both bindings)
- StrictMode: a first load in parts is one request, and shows `pending`, then the part. — later/first-loads.ts › a first load in parts › StrictMode (React)

## What ends a response

- A payload with `hasNext: false` ends it, once urql made a result of every payload (`settled`). — later/first-loads.ts › a first load in parts › shows the first part, then the comments
- A stream that ends after a payload that said more comes (a connection cut) ends it: the fallback says "the part <label> did not arrive". — later/first-loads.ts › a part that does not arrive › the response ends without it (the stream is cut)
- The last reader leaving midway tears the request down: that response is no answer to what it lacks, not an ended one (a mount asks again). — later/after-first-load.ts › after the first load › unmounted mid-stream
- A response that ended stays ended after its readers leave: mounting again shows the fallback again and sends nothing until retry. — later/graphcache.ts › Graphcache › a part that failed, then the page left and mounted again
- Graphcache's `hasNext` on its own reads is not trusted: tactiql ends the response from its payloads. — later/graphcache.ts › Graphcache › a part that failed (both rows)

## What shows when it did not come

- A part whose fields failed shows that `<Later>`'s `fallback(error, retry)` with the errors that came under its object ("<Query> failed at <path>: <message>"); the rest of the page stays. — later/first-loads.ts › a part that does not arrive › fails: its <Later> shows the fallback
- A nullable field of a failed part: the fallback; with `partial: true` the field is `null` and `errorsOf(data)` lists it. — later/after-first-load.ts › partial data › a nullable field of a part that failed
- A part's errors are never the page's: `startQuery` does not throw, a feed's page stays, a live query's `error` stays `undefined`. — later/first-loads.ts › a part that does not arrive › fails; later/after-first-load.ts › a feed's rows › a row whose part failed; later-live.test.ts › a part that failed
- A part's failure belongs to the client whose data it came under: when the Provider's client changes, the `<Later>` showing it starts over, as a `QueryBoundary` does (its children mount anew, and the other client's data shows with its own parts); the render that still hands out the old client's data shows `pending`, not its failure. Back to the first client, its failure shows again. — later/first-loads.ts › a <Later> showing a part's failure, then the Provider's client changes (both; document cache, no cache, Graphcache)
- In development, a read of a part's field outside `<Later>` before it came says the part has not come (not that the operation does not select it). — later/first-loads.ts › the development guard

## Which results show their parts as they come

- Only a first load, from the network, in the browser: its first payload renders, then each part. — later/first-loads.ts › a first load in parts; later/after-first-load.ts › a feed's rows › page one and a page loadMore(); later-live.test.ts › a first load shows its first payload
- A refetch, a poll, a re-ask after a mutation, `keepPrevious` with new variables and the render of a server that does not stream show what they bring once complete: a `<Later>` never goes back to pending for data on screen. — later/after-first-load.ts › after the first load › a refetch shows what it brings; later/after-first-load.ts › a feed's rows › refetch(feed); later-live.test.ts › a refetch shows what it brings; the re-ask: later/after-first-load.ts › a mutation between parts; a poll: later/after-first-load.ts › after the first load › a poll shows what it brings; `keepPrevious`: later/after-first-load.ts › after the first load › keepPrevious with new variables. Without a cache the call site hears only complete answers (`onAnswer`); with urql's document cache its hook was never handed the first payload of a poll or of new variables: the hook's own check (`firstPart` in bindings.ts) is a second line, which these tests do not reach
- A refetch or a poll whose part fails is a failure of that answer, as one with errors elsewhere is: the data on screen stays, its parts in, and the `<Later>` around them never falls back (its fallback is for a part that was never in); `refetch()` rejects with the part's error, and `isStale` and `errorsOf` behave as after every failed refresh: they speak of the data on screen and the result it came from (not stale; that result's errors). A `<Later>` reads the errors of the result the data on screen came from (`place(…, from)`), not of a later result of the request. — later/after-first-load.ts › after the first load › a refetch whose part fails / a poll whose part fails (both; Graphcache too)
- An optimistic value or a mutation's result never writes a field a part has not brought: the part shows once it came. — later/after-first-load.ts › mutations and values no query handed out › a mutation between parts
- On a server that does not stream (`api.fetch`, `api.preload`, the HTML pass, `<Hydrate>`) a result is used only complete; the browser hydrates it without a request. — later-server.test.ts › on the server › api.fetch, api.preload, the HTML pass; › in the browser › hydrates the server's HTML
- On a server that streams (`connect({ stream: true })`, a property of the server's api): `api.fetch` and `api.preload` answer with the first part, and the objects `api.fetch` gave get the part's fields when it comes, from the one request; the HTML pass's first flush holds the first part with `pending` and a script with the first part, a later flush the part after a script with the rest; a failed part renders the `<Later>`'s fallback in that flush. — later-server.test.ts › on a server that streams › api.fetch answers with the first part; › the objects api.fetch gave; › api.preload; › the first flush holds the first part; › a part that fails
- In the browser, from a server that streams: the shell hydrates without a request and shows `pending`; the script of the next flush brings the part, still without one; a page whose code loads after the whole stream hydrates the part at once; a failed part shows the same fallback after hydration, without a request (a `<Later>` renders a failed part's fallback inside its `Suspense`, on the server and in the browser alike, so the two match). — later-server.test.ts › in the browser, from a server that streams › hydrates the first flush without a request; › two readers of the query, streamed, whose code loads after the whole stream came; a failed part: qa13/hydrate-part-ended.test.ts › the part failed, the page hydrated once the whole stream came
- Server components on a server that streams: `<Later>` waits for its part there, so the Flight payload holds the page with the first part and `pending` first, then the part (its HTML too); a failed part renders the `<Later>`'s fallback (a node: `retry` is no server component's). `<Hydrate>` sends the first parts with a promise of their rest, sent once, once each response ended (a failed part's error marked as a part's); the HTML pass and the browser restore it when it came, and the client components under it show the part, asking nothing; on the server the rest is read for an operation its render let go of (a server reads once). A server component's `api.fetch` and a client component's preload of the same query in one render share one request. — later-server.test.ts › server components on a server that streams; › in the browser, from a server that streams › the titles that start "server components"
- In the browser, a client component's part that failed while its boundary waited for the part's HTML (the rest comes first in a payload): React renders that boundary anew, the failure reaches the `<Later>`, which shows the same fallback, without a request. — later-server.test.ts › server components: a part that failed shows each <Later>'s fallback
- Next.js streams by default: under `@tactiql/next` (`@tactiql/runtime/request`'s `rendersInStream`) a server api streams unless it says `stream: false`; without a framework it waits for the complete result unless it says `stream: true`. — examples/next e2e › <Later> streamed (dev and start, both bundlers)
- `stream: true` under a renderer that does not stream (`renderToString`): the page holds the first part and `pending`; once the page loaded the browser says so in development, with the fix, and asks for the query: no `<Later>` stays pending for good. — later-server.test.ts › renderToString cannot stream; › stream: true under renderToString
- Preact: a server renders the complete result whatever the api says, since Preact has no `<Hydrate>` yet to send each part with its HTML; `stream: true` there is said once in development (it is for React). — later-server.test.ts › Preact on a server, with stream: true
- In a render whose output serves other visitors (a prerender, a `'use cache'` scope) a server that streams waits for the complete result: a cache never keeps half a result. — `streams` in hydration.ts (the Next.js tests hold it end to end)

## A mutation while a response in parts is coming

One rule for both caches and both bindings (ledger.ts, rules 1 and 2). `later-mutation-compiled.test.ts` runs the
compiler's own page on both caches, in React and Preact.

- The mutation's result shows and stays: the query is asked again at once, beside the response from before it
  (urql's document cache asks it; Graphcache reads its cache again, and tactiql asks the network beside it); what of
  the earlier response comes after the newer answer passed, every payload of it, is dropped before the cache stores
  it, and the part shows from whichever response brings it. — later-mutation-compiled.test.ts › a mutation between
  the parts (both caches); later/after-first-load.ts › mutations and values no query handed out › a mutation between parts
- An older response in parts that answers after a newer answer replaces nothing, on screen or in the cache, and a
  page mounted again shows the newer one without a request. — later-mutation-compiled.test.ts › an older response in
  parts that arrives after a newer answer
- `refetch()` after such a mutation sends its own request at once and settles with its answer: never a promise that
  waits for good. — later/after-first-load.ts › mutations and values no query handed out › a refetch() after a mutation that settled
  while the first load is still in parts; later-mutation-compiled.test.ts › refetch() after a mutation (both caches)

## What `retry` sends

- Every cache: one `network-only` request of the query (a feed: of the row's page), sent at once, not shared with an ask of the key already on its way; its answer shows once complete. — later/first-loads.ts › a part that does not arrive (both); later/after-first-load.ts › a feed's rows › a row whose part failed; later-live.test.ts › a part that failed
- Graphcache: urql is first made to let go of the key (Graphcache's own read says `hasNext`, which makes urql drop every other ask of it), then the same one request. — later/graphcache.ts › Graphcache › a part that failed / a stream cut before the part (with and without another reader); › a feed's row whose part failed

## A part asked alone

The compiler gives a part a `retry` operation (`<label>_retry`) when its object can be asked by its key (`node(id:)`, or the config's `refetch` field for its type) and the part is in no list; `tactiql print` says which way each part's retry asks. The code: `retryParts` and `askPart` in `src/parts.ts`, `answerWith` in `src/hydration/restore.ts`.

- A client of `connect()` whose queries pass through a cache (document cache, Graphcache): the retry sends the part's operation alone, `network-only`, with the query's variables it takes and the object's key (`part` in the request log, `cause.name` the label); the `<Later>` is `pending` until it is given. — later/retry-alone.ts › a part's retry asked alone › asks the part alone (document cache, Graphcache)
- The answer is merged at the part's place into the query's latest result, the part's errors replaced by the retry's, and given to the query as the network's answer (`answerWith`, through the cache, which keeps it; `carried`, which sets the key's errors and tells call sites that hold their result): mounting again reads it from the cache, also after the reader left before the answer. — › answered after its reader left (document cache, Graphcache)
- The part's spread keeps its `@defer` in the retry, so a part that fails again does not null its object; it gives no data, and its `<Later>` shows the fallback with the new error. — › a retry that fails again
- A given result is never "less" than what is on screen (`partGiven`, read in bindings.ts): it shows though another part of it is still failed. Until its parent renders the given data, the `<Later>` stays `pending` (its objects of the replaced data still lack the part). — › two parts that failed, both retried at once
- A retry asks only its own `<Later>`'s part on an object; two retried at once are two requests. — › two parts that failed
- A query whose response is still open (a `refetch()` on its way) is given the part once that ended, into its last result. — › during a refetch() (both orders)
- No cache (urql lets go of a query once answered, and nothing would hear the part), an app's own urql client, a part in each item of a list: the query is asked again, as above. — › a client without a cache lets go of the query; later/first-loads.ts › a part that does not arrive
- The fixture client answers the part's operation from the query's fixture, at the part's place. — later/mock-client.ts › the fixture client › a part's retry asked alone

## An older response in parts

- A response in parts that answers a request sent before the request of an answer already passed (a refetch answered after a mutation's re-ask) is dropped by `afterCacheExchange()` from its first payload to its last: no cache stores any of it, nothing of it shows, the log says `superseded` once, and the request is answered with its last payload. Mounting again reads the newer answer from the cache and sends nothing. — later/after-first-load.ts › after the first load › a response in parts that answers a request sent before the answer on screen (document cache, both bindings)

## Following the cache after a part failed

- Graphcache reads a request whose part failed as still coming (`hasNext`), and urql holds its key then, dropping every ask of it that is not `network-only`. Once the response ended, the ledger lets urql go of the key before each such ask (`heldWhen` in ledger.ts, the predicate in parts.ts): the page follows every write to the cache, as it does without a failed part. — later/graphcache.ts › Graphcache › another query writes the list in another order (nothing; a row's part failed; the stream was cut before the parts)
- A response in parts that ended without a part: Graphcache reads it as `partial` (the part's fields missing), and that read is an answer, all of it that comes (`partsEnded` in parts.ts, read in bindings.ts): the page follows the cache after a cut stream too, and the part that came before the cut shows, the other says it did not arrive. With Graphcache the part's result, the cut's and Graphcache's read come in one task; Preact renders the last. — later/graphcache.ts › Graphcache › another query writes the list in another order (the stream was cut before the parts); later/suite.ts › a stream cut between two parts (every cache, incremental and event-stream)

## What a mount with a cache lacking a part does

- urql's document cache kept the first payload of a response left midway (`hasNext`): no answer; the mount asks once, `network-only`. — later/after-first-load.ts › after the first load › the document cache keeps the first payload
- Graphcache reads what it has without the part (a response left midway, or other queries wrote the rest) and no response of it ended: the mount asks once. — later/graphcache.ts › Graphcache › a page left midway; › what other queries wrote lacks the part
- No cache: a mount asks, as always; a feed's page one is held as the first render received it (one request). — later/after-first-load.ts › a feed's rows › a server that answers in one piece (no cache)

## What the request log says

- `log.parts`, in arrival order: `<kind> <Operation>: first part`, `… <label> at <path>` (` failed` when it came as errors only), `… complete`, `… ended without <label> at <path>` for a cut stream; a response in one piece has none. — later/first-loads.ts › a first load in parts › shows the first part; › a part that does not arrive (both); › a feed's rows (both)
- `log.sent`: a retry is `(refetch: retry)`, a part asked alone `query <label>_retry (part: <label>)`; a mount asking for a missing part is `(stale: parts)`; a feed's requests are `page …`, `loadMore()` is `(page) after N`; a re-ask after a mutation is `(mutation: <name>) after N`. — later/first-loads.ts › a part that does not arrive › fails; › after the first load (both); › a feed's rows; › mutations… › a mutation between parts; Graphcache (all)
- A partial read of the cache (Graphcache, `cacheOutcome: partial`) is the cache's, not a request; a stale answer is the cache's only under `cache-and-network`. — later/graphcache.ts › Graphcache (log.sent of each); react-pages/preact-pages › Graphcache: the request log tells why each request of an approval was sent
