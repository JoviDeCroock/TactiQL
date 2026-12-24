/**
 * A feed outside rendering (`api.live()` of a feed definition): the same chain of pages as
 * `startPages()`, read by `read()` whenever it may have changed.
 */
import type { Client, OperationContext } from '@urql/core';
import type { OperationArtifact } from '../index.ts';
import type { DirectiveValues } from '../directives.ts';
import { markStale } from '../guard.ts';
import { errorEntries, NO_ERRORS } from '../errors.ts';
import type { PagesRun, PagesView } from '../pages.ts';
import type { Callbacks, Pager, Shown, Site } from './feed.ts';
import { shownNow } from './values.ts';
import { owners, show } from './settle.ts';
import { activate, deactivate, loadMore, refetchPages, retry, sendingDirectives, startFeed, watch } from './site.ts';
import { inListOrder, refreshingPages, watchPages } from './start-pages.ts';

/**
 * A feed outside rendering (`api.live()` of a feed definition): the same chain of pages
 * as `startPages()`, started at once, its first page subscribed to rather than awaited;
 * `update` is called whenever what it shows may have changed, and `read()` says what.
 */
export const runPages = (
  pager: Pager,
  client: Client,
  artifact: OperationArtifact,
  callbacks: Callbacks,
  partial: boolean,
  context: Partial<OperationContext> | undefined,
  update: () => void,
  backward = false,
  directives?: DirectiveValues,
): PagesRun => {
  const { host } = pager;
  const query = host.toDocument(artifact);
  const feed = startFeed(pager, client, artifact, query, sendingDirectives(client, artifact, callbacks, directives), partial, backward);
  if (context) feed.context = context;
  const run: Site = {
    mounted: true,
    feed,
    draft: undefined,
    update: () => {
      if (run.mounted) update();
    },
    loadMore: () => loadMore(run),
    retry: () => retry(run),
    last: undefined,
    previous: undefined,
  };
  owners.set(feed, run);
  const unwatch = watch(feed);
  activate(feed);
  let view: PagesView | undefined;
  // `isRefreshing`: watched again when the pages change (`loadMore()` adds one).
  let watched: { keys: string; stop: () => void } | undefined;
  const watchKeys = () => {
    const keys = feed.pages.map((page) => page.key).join();
    if (watched?.keys === keys) return;
    watched?.stop();
    watched = { keys, stop: watchPages(feed, () => { if (run.mounted && view && view.refreshing !== (!view.stale && !!view.values && refreshingPages(feed))) update(); }) };
  };
  const read = (): PagesView => {
    // What a callback threw while the feed settled: the reader gets it.
    if (feed.thrown) throw feed.thrown.error;
    const first = feed.pages[0]!;
    let shown: Shown | undefined;
    if (feed.skipped) shown = { values: [], hasMore: false, sources: [] };
    else if (first.good) {
      shown = shownNow(feed, feed.callbacks, feed.shown);
      show(feed, shown);
      for (const value of shown.values) markStale(value, false);
    }
    const errors = partial && shown ? (backward ? [...shown.sources].reverse() : shown.sources).flatMap((source) => errorEntries(feed.query, source.good.error)) : [];
    const next: PagesView = {
      values: shown && (backward ? inListOrder(shown.values) : shown.values),
      hasMore: !!shown?.hasMore,
      backward,
      loading: shown ? !!feed.wanted || feed.pages.some((page) => !!page.more) : !first.failed,
      error: feed.error,
      errors: errors.length ? Object.freeze(errors) : NO_ERRORS,
      stale: !!feed.refresh?.overlap,
      refreshing: !feed.refresh?.overlap && !!shown && refreshingPages(feed),
    };
    if (run.mounted) watchKeys();
    // The same view when nothing changed: signals compare with `===`.
    if (view && view.values === next.values && view.hasMore === next.hasMore && view.loading === next.loading && view.error === next.error &&
      view.stale === next.stale && view.refreshing === next.refreshing && (view.errors === next.errors || (!view.errors.length && !next.errors.length))) {
      return view;
    }
    return (view = next);
  };
  return {
    key: feed.pages[0]!.key,
    read,
    loadMore: run.loadMore,
    retry: run.retry,
    refetch: (policy) => refetchPages(run, policy),
    adopt: (target) => void pager.sites.set(target, run),
    stop: () => {
      if (!run.mounted) return;
      run.mounted = false;
      deactivate(feed);
      unwatch();
      watched?.stop();
    },
  };
};
