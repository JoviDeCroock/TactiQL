/**
 * `startPages()` in a render of React or Preact: the feed of the call site, its effects, and the
 * `Pages` object it hands out.
 */
import * as optimism from '../views.ts';
import { refreshing as refreshingKey, sentWhenShown, watchRefreshing } from '../reasons.ts';
import type { OperationArtifact, Pages, PagesOptions, PreviousPages } from '../index.ts';
import { callDirectives, changedBy, directivesSeen, onDirectivesChange, valuesOfData } from '../directives.ts';
import { markStale, unguarded } from '../guard.ts';
import { shownAgain } from '../ledger.ts';
import { type OperationResult, stringifyVariables } from '@urql/core';
import { pageError } from '../parts.ts';
import { errorEntries, type FeedError, NO_ERRORS } from '../errors.ts';
import { directionOf, type PageCallback, type PagesSource, type PagesThen, type PageVariables } from '../pages.ts';
import { type Callbacks, type Feed, NO_ERROR, type Pager, type Shown, type Site } from './feed.ts';
import { asServer, repatched, shownNow } from './values.ts';
import { asking, stamp, type Why } from './requests.ts';
import { owners, settleOutside, show } from './settle.ts';
import { adopt, givenErrors, handedOver, lostDocument, routeOf } from './nested.ts';
import { activate, deactivate, loadMore, matches, patchedAnew, poll, retry, sendingDirectives, startFeed, watch } from './site.ts';

/**
 * `isRefreshing(feed)`: a page the list shows is asked for again (after a mutation, by
 * `refetch(feed)`, `cache-and-network`), and not by a poll. A page `loadMore()` asked for is
 * not one the list shows yet, and a feed whose list is of earlier arguments or `isStale` is not.
 */
export const refreshingPages = (feed: Feed): boolean =>
  feed.pages.some((page) => !!page.good && !page.more && refreshingKey(feed.client, page.key));

/** Tells `told` whenever a request for one of the feed's pages goes out or is answered. */
export const watchPages = (feed: Feed, told: () => void): (() => void) => {
  const stops = feed.pages.map((page) => watchRefreshing(feed.client, page.key, told));
  return () => stops.forEach((stop) => stop());
};

/** What a `Pages` object handed out last said (`handed` is another name inside `startPages`). */
const saidOf = (pager: Pager, pages: Pages<unknown> | undefined) => (pages ? pager.handed.get(pages) : undefined);

export const startPages = (
  pager: Pager,
  artifact: OperationArtifact,
  variables: PageVariables,
  page: PageCallback,
  then: PagesThen,
  options?: PagesOptions,
  source?: PagesSource,
): Pages<unknown> => {
  const { host } = pager;
  const direction = directionOf(then);
  if (!direction) throw new Error('tactiql: startPages() takes the function of the page after one, or { next } or { previous }, after the page function.');
  const { next, backward } = direction;
  const client = host.useClient('startPages');
  // `isRefreshing(feed)` is false while hydrating: the first client render matches the server's HTML.
  const hydratingHTML = host.useHydrating?.() ?? false;
  const [, setVersion] = host.useState(() => 0);
  const [site] = host.useState<Site>(() => {
    const created: Site = {
      mounted: false,
      feed: undefined,
      draft: undefined,
      update: () => {
        if (created.mounted) setVersion((version) => version + 1);
      },
      loadMore: () => loadMore(created),
      retry: () => retry(created),
      last: undefined,
      previous: undefined,
    };
    return created;
  });
  // A callback threw while the feed settled outside rendering: it goes to the error boundary.
  const crashed = site.feed?.thrown ?? site.draft?.thrown;
  if (crashed) throw crashed.error;
  const partial = !!options?.partial;
  // A feed read again by the path its parent's query took: the route that query noted on page one's object.
  const routed = artifact.feed?.via === 'path' && source ? routeOf(artifact, source.value) : undefined;
  const note = routed && 'note' in routed ? routed.note : undefined;
  if (note) artifact = note.route.pages;
  const query = routed && !note ? lostDocument(pager, artifact) : host.toDocument(artifact);
  // Later pages are sent with the values the parent's request was sent with, never computed again.
  const own = variables;
  const pageVariables: PageVariables = note ? (param) => { const [values, resolved] = own(param); return [{ ...note.variables, ...values }, resolved]; } : variables;
  // A nested feed's pages are asked in the values its parent object came in, unless the call names its own.
  const values = callDirectives(options) ?? (source ? valuesOfData(optimism.unpatched(unguarded(source.value))) : undefined);
  const callbacks = sendingDirectives(client, artifact, { variables: pageVariables, page, next }, values);
  // The committed feed, or the one a render for these variables already started;
  // a feed for other variables starts over. Nothing committed changes while rendering.
  let feed = matches(site.feed, client, query, callbacks, backward) ? site.feed : matches(site.draft, client, query, callbacks, backward) ? site.draft : undefined;
  if (!feed) {
    feed = startFeed(pager, client, artifact, query, callbacks, partial, backward, source);
    if (feed.nested) feed.nested.note = note;
    if (routed && 'lost' in routed) feed.lost = routed.lost;
    owners.set(feed, site);
    site.draft = feed;
  }
  // `partial` is set as the render commits (below): a render a transition leaves pending must not change it.
  feed.stableUnder = options?.stableUnder;
  const current = feed;
  // What this render made of the feed, committed with it: a render React does not commit
  // (a pending transition) must not change the callbacks `loadMore`, `refetch` and the
  // pages' subscriptions go by, nor the list they keep on screen.
  const rendered: { callbacks: Callbacks; shown: Shown | undefined; complete?: boolean; asServer?: boolean } = { callbacks, shown: undefined };
  host.useLayoutEffect(() => {
    const before = site.feed;
    site.feed = current;
    if (site.draft === current) site.draft = undefined;
    // The feed it replaces starts nothing from now on (Preact cleans up its passive effect
    // after paint: a refresh of it could ask for a page of arguments no longer shown).
    if (before && before !== current && before.active) deactivate(before);
    return () => {};
  }, [site, current]);

  // On screen from the commit that shows it to the one that removes or hides it (see `onScreen`).
  host.useLayoutEffect(() => {
    current.onScreen = true;
    // Shown again (a boundary that hid it shows it): what was kept back for its pages is asked.
    for (const page of current.pages) shownAgain(current.client, page.key, sentWhenShown);
    return () => void (current.onScreen = false);
  }, [current]);
  host.useLayoutEffect(() => {
    current.callbacks = rendered.callbacks;
    // `partial` too is the committed render's: what the pages keep of an answer with errors.
    current.partial = partial;
    if (rendered.shown) show(current, rendered.shown);
    return () => {};
  }, [current, rendered]);
  // A render that hydrated handed out the list as the server rendered it: what the tab has pending (a mutation called
  // before the hydration rendered) shows in the render right after the commit, and so does that its pages are asked again.
  host.useLayoutEffect(() => {
    if (rendered.asServer || (hydratingHTML && rendered.complete && !feed.skipped && refreshingPages(current))) setVersion((version) => version + 1);
    return () => {};
  }, [rendered]);
  // A nested feed's page one is the parent's data of the render committed last.
  const given = source?.value;
  host.useLayoutEffect(() => {
    if (source) adopt(current, given);
    return () => {};
  }, [current, given]);
  host.useEffect(() => {
    site.mounted = true;
    activate(current);
    // Preact runs effects after paint: an overlay that changed what the pages show since
    // the render (a mutation's result), or an error `loadMore()` set meanwhile (see `routeOf`),
    // could not re-render a site that was not mounted.
    if (patchedAnew(current) || (current.lost && site.last?.error !== current.error)) site.update();
    return () => {
      site.mounted = false;
      deactivate(current);
    };
  }, [site, current]);
  // api.setDirectives(): rendered again, the feed starts over in the new values (after the
  // effect above: `site.update` renders a mounted site only).
  const seen = directivesSeen(client);
  host.useEffect(() => onDirectivesChange(client, site.update, seen), [client, site]);
  // `isRefreshing(feed)`: rendered again when a request asking again for a page it shows goes
  // out or is answered. Watched again each commit: `loadMore()` adds pages.
  host.useLayoutEffect(() => {
    if (!rendered.complete || feed.skipped) return () => {};
    return watchPages(current, () => {
      const last = saidOf(pager, site.last);
      if (site.feed === current && last && !last.stale && refreshingPages(current) !== last.refreshing) site.update();
    });
  }, [site, current, rendered]);
  // Registered once a render of it has its data: Preact runs the layout effects of a render
  // that suspended, and never cleans them up. A feed watched so, its page one never in, would
  // say that page is on its way (`replacing`) for good, and hold a patch over it.
  host.useLayoutEffect(() => {
    if (rendered.complete) current.unwatch ??= watch(current);
    return () => {};
  }, [current, rendered]);
  host.useLayoutEffect(() => () => {
    current.unwatch?.();
    current.unwatch = undefined;
  }, [current]);
  // Started once a render of it has its data, as `watch` is: Preact runs the layout effects
  // of a render that suspended and never cleans them up, so a poll started there would tick
  // beside the committed one's for good. Stopped when the commit no longer shows the feed
  // (Preact runs passive cleanups after paint, also on unmount).
  const interval = options?.pollInterval;
  host.useLayoutEffect(() => {
    const polling = current.polling;
    if (!rendered.complete || (polling?.site === site && polling.interval === interval)) return () => {};
    polling?.stop();
    current.polling = { site, interval, stop: poll(site, current, interval) };
    return () => {};
  }, [site, current, interval, rendered]);
  host.useLayoutEffect(() => () => {
    current.polling?.stop();
    current.polling = undefined;
  }, [current]);
  // The second callback runs with this render's closure: when what it says about the
  // loaded pages changed (a lower cap), the chain is reloaded or cut where it differs.
  host.useEffect(() => {
    settleOutside(current);
    return () => {};
  }, [current, next]);

  if (feed.skipped) {
    // Every root field of the first page is excluded: nothing is sent, and there are no pages.
    site.previous = undefined;
    rendered.complete = true;
    return handOutPages(pager, site, { values: [], hasMore: false, sources: [] }, false, NO_ERROR, false, partial, backward);
  }

  // The first page suspends, like `startQuery()`; later pages arrive through their subscriptions.
  const first = feed.pages[0]!;
  if (!first.good) {
    let result: OperationResult;
    try {
      // The call site showed a list of other arguments: its new first page is for them.
      const earlier = site.feed && site.feed !== feed ? site.feed.pages[0]?.variables : undefined;
      const why: Why | undefined = earlier
        ? (() => { const changed = [...new Set([...Object.keys(earlier), ...Object.keys(first.variables)])].filter((name) => stringifyVariables(earlier[name]) !== stringifyVariables(first.variables[name])); return { reason: changedBy(artifact, changed), cause: { name: artifact.name, variables: changed } }; })()
        : undefined;
      feed.replaced = why;
      result = asking(feed, why, () => host.awaitResult(client, query, first.variables, first.key, feed.context, feed.parts ? artifact : undefined));
    } catch (thrown) {
      // `keepPrevious`: the list of the previous arguments stays while the first page of
      // these loads, when it has the same shape. The site renders again once it is in.
      // Only a list of this client: under another one (a `Provider` switch) nothing of it stays.
      const previous = site.previous?.client === client ? site.previous : undefined;
      const committed = site.feed?.client === client ? site.feed : undefined;
      const shown = previous?.shown ?? (committed !== feed ? committed?.shown : undefined);
      const before = previous?.variables ?? committed?.pages[0]?.variables;
      const owner = previous?.feed ?? committed;
      if (options?.keepPrevious && thrown instanceof Promise && shown && owner && before && host.sameShape(artifact, before, first.variables)) {
        // The server's pages of those arguments with the overlays as they are now: one
        // taken back (a failed mutation) or confirmed since leaves or changes them there too.
        const kept = repatched(owner, shown, owner.callbacks);
        site.previous = { client, feed: owner, shown: kept, variables: before, error: previous?.error ?? committed?.error };
        void thrown.then(() => site.update());
        rendered.complete = true;
        return handOutPages(pager, site, kept, true, site.previous.error, true, partial, backward);
      }
      throw thrown;
    }
    const errorOf = (answer: OperationResult) => (feed.parts ? pageError(answer.error) : answer.error);
    const fails = (answer: OperationResult) => !!errorOf(answer) && (answer.data == null || !partial);
    if (fails(result)) throw host.failedLoad({ artifact, client, query, variables: first.variables, key: first.key, context: feed.context }, errorOf(result)!, interval, fails);
    if (result.data == null) throw new Error(`tactiql: ${artifact.name} returned no data.`);
    first.good = result;
    // Sent when the feed started: a `refetch(feed)` started since does not take it for its answer.
    first.sent = stamp(pager, result.data, first.opened);
  }
  site.previous = undefined;
  const before = feed.shown;
  let shown: Shown;
  const handed = feed.nested && feed.nested.source !== source!.value ? handedOver(feed, feed.nested, source!.value, callbacks, before) : undefined;
  shown = handed ?? shownNow(feed, callbacks, before);
  // Page one handed over with errors inside its list (the parent shows it with `partial`): a
  // first page with errors, which only a feed with `partial` shows, like a feed's own.
  const head = shown.sources[0];
  if (!partial && head?.page.given && head.good.error) throw head.good.error;
  rendered.shown = shown;
  const loading = !!feed.wanted || feed.pages.some((candidate) => !!candidate.more);
  // Its pages overlapped and are being asked for again: what shows may change (see `checkOverlap`).
  // A nested feed's parent shown for its query's previous arguments (`keepPrevious`): so is the feed.
  const parentStale = !!feed.nested && typeof source?.value === 'object' && source.value !== null && host.parentStale(client, unguarded(source.value) as object);
  rendered.complete = true;
  const checking = !!feed.refresh?.overlap || parentStale;
  // Hydrating: the list as the server rendered it, and nothing refreshing (the first client render matches its HTML).
  const out = hydratingHTML ? asServer(feed, shown, callbacks) : shown;
  rendered.asServer = out !== shown;
  return handOutPages(pager, site, out, loading, feed.error, false, partial, backward, checking, !checking && !hydratingHTML && typeof document !== 'undefined' && refreshingPages(feed));
};

/** A `{ previous }` feed's values in list order (the chain's reversed), the same array for the same list. */
const reversed = new WeakMap<readonly unknown[], readonly unknown[]>();
export const inListOrder = (values: readonly unknown[]): readonly unknown[] => {
  let found = reversed.get(values);
  if (!found) reversed.set(values, (found = values.length > 1 ? [...values].reverse() : values));
  return found;
};

/** The `Pages` object for a list: the one handed out last when nothing changed. */
const handOutPages = (pager: Pager, site: Site, shown: Shown, loading: boolean, error: FeedError | undefined, previous: boolean, partial: boolean, backward: boolean, checking = false, refreshing = false): Pages<unknown> => {
  const last = site.last as (Pages<unknown> & PreviousPages<unknown>) | undefined;
  // Data of earlier arguments: the development check does not check the arguments of reads on it.
  for (const value of shown.values) markStale(value, previous);
  const stale = previous || checking;
  const values = backward ? inListOrder(shown.values) : shown.values;
  const more = !previous && shown.hasMore;
  if (last && last.pages === values && (backward ? last.hasPrevious : last.hasMore) === more && last.loading === loading && last.error === error &&
    pager.handed.get(last)?.stale === stale && pager.handed.get(last)?.refreshing === refreshing) {
    return last;
  }
  // A `{ previous }` feed: the pages in list order, and the members of its direction.
  const pages = (backward
    ? { pages: values, hasPrevious: more, loading, error, loadPrevious: site.loadMore, retry: site.retry } satisfies PreviousPages<unknown>
    : { pages: values, hasMore: more, loading, error, loadMore: site.loadMore, retry: site.retry } satisfies Pages<unknown>) as Pages<unknown>;
  const feed = site.feed ?? site.draft;
  // Page one handed over by the parent: its errors as the parent's query has them. In the
  // order of the pages handed out (list order, for a `{ previous }` feed).
  const sources = backward ? [...shown.sources].reverse() : shown.sources;
  const errors = partial && feed
    ? sources.flatMap((source) => givenErrors.get(source.good) ?? errorEntries(feed.query, source.good.error))
    : [];
  pager.handed.set(pages, { errors: errors.length ? Object.freeze(errors) : NO_ERRORS, stale, refreshing });
  pager.sites.set(pages, site);
  site.last = pages;
  return pages;
};
