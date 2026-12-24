/**
 * `tactiql explain`: what a diagnostic code means, and its recipes.
 */
import { formatExplanation, registry, didYouMean, nearestCodes } from '@tactiql/compiler';
import { UsageError } from './errors.ts';
import { Context } from './context.ts';

export function explain(context: Context, code: string | undefined): number {
  if (!code) {
    // By code, as the guide's table lists them.
    const codes = Object.entries(registry).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    if (context.json) {
      context.emit({ ok: true, diagnostics: [], codes: codes.map(([key, info]) => ({ code: key, ...info })) });
    } else {
      for (const [key, info] of codes) console.log(`${key}  ${info.title}`);
    }
    return 0;
  }
  // `TACTIQL1349`, any case, or the number alone; an O typed for a 0 in the number.
  // A code by the name it had before the rename (NOGQL1342): explained by the name it has now, and said so.
  const upper = code.trim().toUpperCase();
  const renamed = /^NOGQL\d{4}$/.test(upper);
  const key = renamed ? `TACTIQL${upper.slice(-4)}`
    : /^(TACTIQL)?[\dO]{4}$/.test(upper) ? `TACTIQL${upper.slice(-4).replace(/O/g, '0')}` : /^\d+$/.test(upper) ? `TACTIQL${upper}` : upper;
  const info = registry[key];
  if (!info) {
    const nearest = nearestCodes(key, Object.keys(registry));
    throw new UsageError(`Unknown code "${code}".${didYouMean(nearest)} Run "tactiql explain" for the list.`, 'usage', undefined, nearest);
  }
  if (renamed) console.error(`${code} is ${key} now: tactiql's codes are named TACTIQL.`);
  if (context.json) context.emit({ ok: true, diagnostics: [], codes: [{ code: key, ...info }] });
  else console.log(formatExplanation(key));
  return 0;
}
