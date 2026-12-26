/**
 * Prints what each app of the size test weighs, by module. `--write` records the measures as the new budget
 * (size-budget.json) and table (docs/guide/costs.md): run it after a change that moves a number, and commit both.
 * Run after `pnpm build`: node packages/vite-plugin/test/size-print.ts [--write] [app...]
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { APPS, BUDGET, budgetFor, COSTS, documentedRows, kb, measure, sizeProjects, tableRows } from './size.ts';

const args = process.argv.slice(2);
const write = args.includes('--write');
const only = args.filter((arg) => arg !== '--write');
const scratch = sizeProjects(join(import.meta.dirname, '.scratch', `size-print-${process.pid}`));
const measured = new Map<string, number>();
try {
  for (const app of APPS.filter((app) => write || !only.length || only.includes(app.name))) {
    const result = await measure(scratch, app);
    measured.set(app.name, result.gzip);
    const modules = [...result.modules]
      .sort((a, b) => b[1] - a[1])
      .map(([name, bytes]) => `${name} ${kb(bytes)}`)
      .join(', ');
    console.log(`${app.name}: ${kb(result.gzip)} KB gzip, ${kb(result.bytes)} KB minified\n  ${modules}`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
if (write) {
  writeFileSync(
    BUDGET,
    JSON.stringify(Object.fromEntries(APPS.map((app) => [app.name, budgetFor(measured.get(app.name)!)])), null, 2) +
      '\n',
  );
  const costs = readFileSync(COSTS, 'utf8');
  const old = documentedRows(costs);
  if (!old.length) throw new Error(`No table in ${COSTS}`);
  writeFileSync(COSTS, costs.replace(old.join('\n'), tableRows(measured).join('\n')));
  console.log('wrote size-budget.json and the table in docs/guide/costs.md');
}
