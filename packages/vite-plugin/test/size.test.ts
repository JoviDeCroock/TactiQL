import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  APPS,
  BUDGET,
  COSTS,
  documentedRows,
  kb,
  measure,
  rowKb,
  SLACK,
  sizeProjects,
  tableRows,
  type Measured,
} from './size.ts';

const scratch = sizeProjects(join(import.meta.dirname, '.scratch', `size-${process.pid}`));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Each module of an app with its rendered bytes, largest first: what to look at when a budget is exceeded. */
function breakdown(name: string, result: Measured): string {
  const modules = [...result.modules]
    .sort((a, b) => b[1] - a[1])
    .map(([module, bytes]) => `    ${module}  ${kb(bytes)} KB`);
  return `  ${name}: ${kb(result.gzip)} KB gzip (${kb(result.bytes)} KB minified), by module before gzip:\n${modules.join('\n')}`;
}

describe('the size of an app', () => {
  it(
    'stays within the budget of size-budget.json, and the table in docs/guide/costs.md says what was measured',
    async () => {
      const budget = JSON.parse(readFileSync(BUDGET, 'utf8')) as Record<string, number>;
      const results = new Map<string, Measured>();
      for (const app of APPS) results.set(app.name, await measure(scratch, app));
      const over: string[] = [];
      const under: string[] = [];
      for (const app of APPS) {
        const result = results.get(app.name)!;
        const limit = budget[app.name];
        if (limit === undefined || result.gzip > limit)
          over.push(`${breakdown(app.name, result)}\n  budget: ${limit === undefined ? 'none' : `${kb(limit)} KB`}`);
        else if (result.gzip < limit - SLACK)
          under.push(`  ${app.name}: ${kb(result.gzip)} KB gzip, budget ${kb(limit)} KB`);
      }
      // A budget exceeded: the breakdown says which module grew. Make it smaller, or, when the growth is wanted,
      // record the new numbers with `node packages/vite-plugin/test/size-print.ts --write` and say why in the commit.
      expect(over.join('\n\n'), 'over budget').toBe('');
      // Far under its budget: record the smaller numbers (the same command), so the next growth is caught.
      expect(under.join('\n'), 'under budget by more than the slack: lower the budget').toBe('');
      const gzip = new Map([...results].map(([name, result]) => [name, result.gzip]));
      const documented = documentedRows(readFileSync(COSTS, 'utf8'));
      const measured = tableRows(gzip);
      expect(documented.map((row) => row.split('|').slice(1, 3).concat(row.split('|')[4]!).join('|'))).toEqual(
        measured.map((row) => row.split('|').slice(1, 3).concat(row.split('|')[4]!).join('|')),
      );
      // The KB column within 0.3 KB of what was measured: a number that moved further is recorded again.
      documented.forEach((row, index) =>
        expect(
          Math.abs(rowKb(row) - rowKb(measured[index]!)),
          `${row}\nmeasured: ${measured[index]}`,
        ).toBeLessThanOrEqual(0.3),
      );
    },
    compileLimit(6),
  );

  it(
    'leaves development-only code out of a production build, which a development build has',
    async () => {
      // A read with arguments: development builds check them (verifyArguments).
      const app = APPS.find((candidate) => candidate.name === 'mutation')!;
      const production = (await measure(scratch, app)).code;
      const development = (await measure(scratch, app, 'development')).code;
      // What is left in production of each, by a sentence of its own.
      const left = Object.entries(DEVELOPMENT_ONLY)
        .filter(([, sentence]) => production.includes(sentence))
        .map(([area]) => area);
      const missing = Object.entries(DEVELOPMENT_ONLY)
        .filter(([, sentence]) => !development.includes(sentence))
        .map(([area]) => area);
      expect(missing, 'not in a development build: the sentence no longer tells its code').toEqual([]);
      expect(left, 'in a production build').toEqual([]);
    },
    compileLimit(2),
  );
});

/** Development-only code, each by a sentence only it has. */
const DEVELOPMENT_ONLY: Record<string, string> = {
  'the guard of reads the operation does not select': 'the compiler did not see this read',
  'the check of the arguments a read is made with': "which another site's value is under",
  'the guard of reads of a part that has not come': 'that brings it did not come',
};
