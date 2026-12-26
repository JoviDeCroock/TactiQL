import { describe } from 'vitest';
import { refreshingFeedScenarios } from './refreshing-feeds.ts';
import { refreshingScenarios } from './refreshing.ts';
import { bindings, view } from './preact-view.ts';

describe('isRefreshing: a request asking again for what is on screen (Preact)', () =>
  refreshingScenarios(view, bindings));

describe('isRefreshing of a feed: a page asked again (Preact)', () => refreshingFeedScenarios(view, bindings));
