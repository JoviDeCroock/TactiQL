import { describe } from 'vitest';
import { refreshingFeedScenarios } from './refreshing-feeds.ts';
import { refreshingScenarios } from './refreshing.ts';
import { bindings, view } from './react-view.ts';

describe('isRefreshing: a request asking again for what is on screen (React)', () =>
  refreshingScenarios(view, bindings));

describe('isRefreshing of a feed: a page asked again (React)', () => refreshingFeedScenarios(view, bindings));
