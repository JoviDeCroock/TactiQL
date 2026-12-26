const names = new Intl.Collator('en');

/** Orders names the same on every machine: `localeCompare` alone sorts by the machine's own locale. */
export const compareNames = (a: string, b: string): number => names.compare(a, b);
