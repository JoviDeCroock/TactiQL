/**
 * Optimistic updates: while a mutation called with `optimistic` runs, the objects its
 * literal names show the values it gives, in every mounted query and feed of the
 * client. The store keeps a stack of overlays per urql client, ordered by when their
 * mutations started; `patch` applies them where `startQuery()` and `startPages()` hand
 * out data, copying only along the paths to the objects they change.
 *
 * The hard part is letting go. A mutation that succeeded leaves its overlay in place,
 * holding the values the server returned, until each query that shows the object has
 * data at least as new as the mutation: data that agrees with it (rule 1), data from a
 * request sent after the mutation settled (rule 2), or no one showing the query any
 * more (rule 3). A query with data from before that disagrees, and nothing newer on
 * its way, is requested again, once (rule 4, and the fetch that swallowed the cache's
 * refetch: urql drops a request for a query that is in flight already). While a
 * request from before is still on its way, the overlay stays, even over data that
 * agrees, so its late answer cannot bring the old value back. And while an earlier
 * mutation that writes the same field is still running, a confirmed overlay stays
 * over it: letting go would show the earlier one's value again. When that one
 * settles, the later overlay needs data from after that, as if it had just settled.
 *
 * That needs to know which request a result answers: urql can have two requests for
 * one query in flight (a fetch, and the refetch the cache asks for once a mutation
 * returns), and they can answer in any order. While any overlay exists, the store
 * gives each query operation a stamp that its result carries along (the operation's
 * context is copied, not replaced, on the way through the exchanges), and numbers it
 * when it reaches the exchanges on the client's `operations$`. Requests from before
 * the first overlay carry no stamp, and neither do requests of code that does not go
 * through the client's methods; stamps of an earlier run of overlays are as good as
 * none. Such a request is from before, and whether one may still be on its way is known
 * from what the views last received (stale, or still fetching) and from seeing it pass.
 *
 * Nothing here repeats without new input: a result is classified once, as it arrives;
 * a key is requested again only when nothing newer is on its way, and at most once per
 * overlay and settle (of the overlay's own mutation, or of an earlier one it covers)
 * that reaches the network; one urql drops because the key is in flight is asked again
 * only after that request answers, which is new input. The reviews a settle schedules
 * run once.
 *
 * With no overlay, nothing of this runs: `patch` returns the data it is given. The
 * client is left as it is until its first mutation; from then on its query operations
 * carry when they went to the network, for the staleness rule (see `mark`, `mounted`).
 *
 * Overlays come from more than `optimistic`. Every mutation result and subscription event
 * patches the objects with key fields it has (`artifact.entities` lists the fields it
 * selects for that) into what is on screen: a confirmed overlay without a pending phase,
 * kept only where the data on screen does not agree yet. `remove` hides objects from
 * every list, `insert` shows one in a list, and a mutation that returns a scalar can name
 * the objects it changes (a typed patch): all of them overlays like the others, taken
 * back on failure, let go by the same rules. Overlays apply in the order their mutations
 * were called, so a `remove` hides what an earlier `insert` shows. An insert's list is
 * refetched whatever it shows, and once the mutation returned, the object it returned
 * takes the inserted value's place. What `refetch` allows decides which keys rule 4 asks
 * again, and which of the cache's refetches pass (see `instrument`).
 *
 * A patch also makes the cached results of its types older than it: a query or feed that
 * mounts later with such a result asks the network once (see `mounted`).
 */
import type { MutationStore } from './views.ts';
import { patch, removedIn } from './optimistic/patching.ts';
import { refill, stores } from './optimistic/operations.ts';
import { left, mounted, outdated, patches, reasking } from './optimistic/staleness.ts';
import { answered, displayed, fetched, received } from './optimistic/answers.ts';
import { moved, owes } from './optimistic/review.ts';
import { event, start } from './optimistic/mutations.ts';

export { type OptimisticShape, type OptimisticValue, type EntityFields, type NullableShape, type Shapes, Ref, Written, Refs, writtenAt, type Entity, type Inserted, type Scoped, type Overlay, type Store, deciding, type FieldNode, type ValueNode, type Alias } from './optimistic/model.ts';
export { nameOfDocument, unshaped, storeOf, typenamesIn } from './optimistic/operations.ts';
export { isObject, ALIAS, UNCARRIED, valueAt, entityKey, keyOf, rebuildTypenames } from './optimistic/entities.ts';
export { type Merged, equal, entityOf, memberOf, type FeedOrigin, type FeedTarget, fieldsNamed, valueOf, type ListAt, contains, writesShown, sameContext, memos, overlayCount, aliasCount } from './optimistic/patching.ts';
export { byMember } from './refetch-rule.ts';
export { patched } from './optimistic/staleness.ts';
export { type Received } from './optimistic/answers.ts';
export { update } from './optimistic/review.ts';
export { type Pending, type Request, asArray, overlayFor, verdictFor, type EventLists } from './optimistic/mutations.ts';
export { confirm, coming } from './optimistic/settle.ts';

/** The store, as `installMutations()` puts it in the runtime's slot (see views.ts, which hands over to it). */
export const store: Omit<MutationStore, 'accept'> = {
  mounted,
  owes,
  left,
  received,
  answered,
  fetched,
  displayed,
  moved,
  patch,
  patches,
  outdated,
  removedIn,
  reasking,
  refill: (client, operation) => {
    const store = stores.get(client);
    return store && refill(store, operation);
  },
  start,
  event,
};
