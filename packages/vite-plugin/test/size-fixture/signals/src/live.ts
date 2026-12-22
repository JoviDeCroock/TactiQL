// One live query with signals, no view library.
import { effect } from '@preact/signals-core';
import { connect, defineQuery } from './graphql';

const viewer = defineQuery((query) => query.viewer);
const api = connect({ url: '/graphql' });
export const live = api.live(viewer);
effect(() => { document.title = live.data.value?.name ?? ''; });
