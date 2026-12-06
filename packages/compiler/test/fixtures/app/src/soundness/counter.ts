// A binding its module changes: importers cannot hoist it.
export let count = 1;
export function bump() {
  count++;
}

// An object other modules can change the properties of.
export const defaults = { n: 1 };
