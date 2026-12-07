import { data, destructured, same } from './aliases';

// Reads through the aliases alone: this module never names the live query.
export function onlyAliases() {
  return [data.value?.tags, destructured.value?.author?.id, same.loading.value];
}
