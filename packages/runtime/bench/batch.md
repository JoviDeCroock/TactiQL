# Do two queries benefit from one POST?

Run `pnpm build` and `pnpm exec vitest run packages/runtime/test/batch-transport.test.ts`
from the repository root. The [experiment](batch.ts) stays outside the published runtime.
It uses urql's fetch exchange and a local transport that answers an array in request order.

The test starts two queries together. The server can answer the title immediately.
A gate holds the comments until the test releases them, then they fail. The test compares
a normal client with one using the adapter.

| Transport | POSTs | Operations | Title available before comments finish | Title cached after the error |
| --- | ---: | ---: | --- | --- |
| Independent | 2 | 2 | Yes | Yes |
| Ordered array | 1 | 2 | No | Yes |

The array saves one POST. Both operations still run. A GraphQL error belongs to its
own result. A transport failure affects both. Separate Suspense boundaries cannot
make the title appear while the server is still building the array.

The adapter groups up to four known queries in the same microtask. Each client needs
its own adapter. It compares the URL, headers and credentials. Other fetch options,
GET, uploads, extensions and ID-only requests bypass it. A singleton sends the usual
object. A cancellation before dispatch removes that request. After dispatch, its
position stays reserved and the fetch is aborted only when all callers have left.

This requires a server that accepts arrays and guarantees response order. An incorrect
length or missing result rejects everyone. A same-length reorder is undetectable.
The adapter constructs new JSON responses, so callers lose the original HTTP headers
and status on success. It assumes ordinary JSON requests without body signatures.

Try this only where the results can wait for one another. Before considering a public
API, measure time to first useful data, total time and bytes with independent HTTP/2
requests against a real server. This test measures ordering and counts, not latency.
