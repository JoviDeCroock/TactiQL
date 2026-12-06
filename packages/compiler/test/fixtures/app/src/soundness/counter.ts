// A binding its module changes: importers cannot hoist it.
export let count = 1;
export function bump() {
  count++;
}
