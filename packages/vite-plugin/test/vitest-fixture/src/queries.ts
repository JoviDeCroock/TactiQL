import { defineQuery } from './graphql';

/** The definition: its document holds what every reader below reads. */
export const viewer = defineQuery((query) => query.viewer);
