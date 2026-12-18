/**
 * The one measure of how near a misspelt name is to the name it meant: the field a string names in TACTIQL1019, the
 * messages that say a value names no field (an optimistic value, a patch, an insert, the config's `keys`), a misspelt
 * mutation option, and the CLI's operation names (`nearestName`, which compares stretches of a name).
 */

/** The edit distance of two names where a swap of two neighbouring letters is one edit (`txet`, `text`). */
export function swapDistance(a: string, b: string): number {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i ? (j ? 0 : i) : j)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      let best = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = best;
    }
  }
  return rows[a.length]![b.length]!;
}

/**
 * The names among `candidates` a string that is none of them is most likely a misspelling of (TACTIQL1019): those that
 * differ from it only in case, else those fewest edits away (`swapDistance`, case ignored), where that is at most 1 for a
 * string of up to four letters, 2 for up to eight and 3 for a longer one, and less than half its length (so `'ix'` is
 * no `id`). Empty when none is that near; more than one when several are as near.
 */
export function nearestNames(name: string, candidates: Iterable<string>): string[] {
  const lower = name.toLowerCase();
  const bound = Math.min(name.length <= 4 ? 1 : name.length <= 8 ? 2 : 3, Math.ceil(name.length / 2) - 1);
  let best = Infinity;
  let found: string[] = [];
  for (const candidate of new Set(candidates)) {
    if (candidate === name) return [];
    const distance = candidate.toLowerCase() === lower ? 0 : swapDistance(lower, candidate.toLowerCase());
    if (distance > bound || distance > best) continue;
    if (distance < best) {
      best = distance;
      found = [];
    }
    found.push(candidate);
  }
  return found.sort();
}

/** ` (the nearest is "text")`, or ` (the nearest are "done" and "todos")`, for a message that says `name` is no field; empty when none is near. */
export function nearestNote(name: string, candidates: Iterable<string>): string {
  return nearestPhrase(nearestNames(name, candidates));
}

/**
 * ` Did you mean "check"?`, or ` Did you mean "a" or "b"?`, after the sentence that names what was not found; empty for
 * none. Every misspelt-name message of the compiler and the CLI says it this way.
 */
export function didYouMean(nearest: readonly string[]): string {
  if (!nearest.length) return '';
  const quoted = nearest.map((name) => `"${name}"`);
  return ` Did you mean ${quoted.length > 1 ? `${quoted.slice(0, -1).join(', ')} or ${quoted.at(-1)}` : quoted[0]}?`;
}

/** ` (the nearest is "text")`, or ` (the nearest are "done" and "todos")`, for names already found; empty for none. */
export function nearestPhrase(nearest: readonly string[]): string {
  if (!nearest.length) return '';
  return nearest.length === 1 ? ` (the nearest is "${nearest[0]}")` : ` (the nearest are ${nearest.slice(0, -1).map((each) => `"${each}"`).join(', ')} and "${nearest.at(-1)}")`;
}

/**
 * The type names a name that is no type most likely meant: the nearest (`nearestNames`), else those that start with it
 * or that it starts with, case aside and three letters at least (`Repo` → `Repository`), the shortest of them.
 */
export function nearestTypeNames(name: string, candidates: Iterable<string>): string[] {
  const all = [...new Set(candidates)];
  const nearest = nearestNames(name, all);
  if (nearest.length || name.length < 3) return nearest;
  const lower = name.toLowerCase();
  const started = all.filter((candidate) => candidate.length >= 3 && (candidate.toLowerCase().startsWith(lower) || lower.startsWith(candidate.toLowerCase())));
  const shortest = Math.min(...started.map((candidate) => candidate.length));
  return started.filter((candidate) => candidate.length === shortest).sort();
}

/**
 * The diagnostic codes a code tactiql does not have most likely meant. For one of the right shape, by its four digits
 * (one edit, as for any four letters: `TACTIQL1910` → `TACTIQL1010`, `TACTIQL1110`), and among several those with the
 * same digits in another order where there are any (`TACTIQL1324` → `TACTIQL1342`); for any other, by the whole name.
 */
export function nearestCodes(code: string, codes: Iterable<string>): string[] {
  const shaped = /^([A-Z]+)(\d{4})$/.exec(code);
  if (!shaped) return nearestNames(code, codes);
  const byDigits = new Map([...codes].filter((each) => each.startsWith(shaped[1]!)).map((each) => [each.slice(shaped[1]!.length), each]));
  const nearest = nearestNames(shaped[2]!, byDigits.keys());
  const sorted = (digits: string) => [...digits].sort().join('');
  const swapped = nearest.filter((digits) => sorted(digits) === sorted(shaped[2]!));
  return (swapped.length ? swapped : nearest).map((digits) => byDigits.get(digits)!);
}
