/**
 * What a save of a leaf component taking a value argument costs: the app of `scaled.ts`
 * with `shared/Leaf.tsx` (`user.avatar({ size })`) rendered by `--sites` features' items,
 * each with one value, so no site needs keys of its own. After a first compile, the leaf
 * is edited, the compiler updated, and the leaf compiled again: the checker requests and
 * the CPU time of that `transform()`, and how many modules it analysed. Then the same for
 * a module rendering it (`f0/Item0.tsx`, the site side: what deciding its sites' keys asks).
 *
 *   node packages/compiler/bench/leaf.ts [--features 80] [--sites 1,20,80] [--backend typescript|tsrs] [--runs 3] [--json]
 */
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';
import { writeScaledApp } from './scaled.ts';

const { values } = parseArgs({
  options: {
    features: { type: 'string', default: '80' },
    sites: { type: 'string', default: '1,20,80' },
    backend: { type: 'string', default: 'typescript' },
    runs: { type: 'string', default: '3' },
    json: { type: 'boolean', default: false },
  },
});
const features = Number(values.features);
const backend = values.backend as BackendName;
const runs = Number(values.runs);

const cpu = () => {
  const usage = process.cpuUsage();
  return (usage.user + usage.system) / 1000;
};

/** Counts checker requests and module analyses from here on. */
function count(compiler: Compiler): { requests: number; analyses: number } {
  const counter = { requests: 0, analyses: 0 };
  const transport = (
    compiler as unknown as { api: { client: { transport: Record<string, (...args: unknown[]) => unknown> } } }
  ).api?.client?.transport;
  for (const name of ['requestSync', 'requestBinarySync']) {
    if (!transport?.[name]) continue;
    const send = transport[name]!.bind(transport);
    transport[name] = (method: unknown, payload: unknown) => (counter.requests++, send(method, payload));
  }
  const analyses = new Set<unknown>();
  const analyze = compiler.analyze.bind(compiler);
  compiler.analyze = (file: string) => {
    const analysis = analyze(file);
    if (analysis && !analyses.has(analysis)) {
      analyses.add(analysis);
      counter.analyses++;
    }
    return analysis;
  };
  return counter;
}

type Row = { requests: number; analyses: number; cpuMs: number; wallMs: number };
const rows: { sites: number; leaf: Row; site: Row }[] = [];

/** Edits `file`, updates the compiler and compiles it again: what that compile cost. */
function recompile(compiler: Compiler, file: string, run: number): Row {
  compiler.transform(file);
  appendFileSync(file, `// edit ${run}\n`);
  compiler.update({ changed: [file] });
  const counter = count(compiler);
  const wall = performance.now();
  const used = cpu();
  const result = compiler.transform(file);
  const row = {
    requests: counter.requests,
    analyses: counter.analyses,
    cpuMs: Math.round(cpu() - used),
    wallMs: Math.round(performance.now() - wall),
  };
  if (result?.diagnostics.length) throw new Error(JSON.stringify(result.diagnostics));
  return row;
}

for (const sites of values.sites.split(',').map(Number)) {
  let best: (typeof rows)[number] | undefined;
  for (let run = 0; run < runs; run++) {
    const root = mkdtempSync(join(tmpdir(), 'tactiql-leaf-'));
    try {
      writeScaledApp(root, features, { leafSites: sites });
      const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend }));
      try {
        const leaf = recompile(compiler, join(root, 'src', 'shared', 'Leaf.tsx'), run);
        const site = recompile(compiler, join(root, 'src', 'f0', 'Item0.tsx'), run);
        if (!best || leaf.cpuMs + site.cpuMs < best.leaf.cpuMs + best.site.cpuMs) best = { sites, leaf, site };
      } finally {
        compiler.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  rows.push(best!);
}
if (values.json) process.stdout.write(JSON.stringify({ features, backend, rows }, null, 2) + '\n');
else {
  console.log(`a compile after an edit of it, ${features} features, ${backend}`);
  const show = (row: Row) =>
    `${String(row.requests).padStart(6)} requests ${String(row.analyses).padStart(4)} analyses ${String(row.cpuMs).padStart(6)}ms cpu ${String(row.wallMs).padStart(6)}ms wall`;
  for (const row of rows)
    console.log(`  ${String(row.sites).padStart(3)} sites  leaf: ${show(row.leaf)}   site: ${show(row.site)}`);
}
