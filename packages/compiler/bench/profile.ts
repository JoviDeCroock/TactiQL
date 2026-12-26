/**
 * Where the time of a whole-project analysis goes: creating the program and the checker,
 * analysing each module (the dearest ones named, with their checker requests), linking the
 * operations, and the rest of `check()`. CPU time is the number to compare on a busy
 * machine: this process's, and the checker process's (its children's time once it exits).
 *
 *   node packages/compiler/bench/profile.ts <root> [--schema schema.graphql] [--backend typescript|tsrs] [--top 10] [--json]
 *
 * <root> is a project directory with a tsconfig.json and the schema (the fixture app, or one
 * written by `bench/scaled.ts`).
 */
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    schema: { type: 'string', default: 'schema.graphql' },
    output: { type: 'string' },
    backend: { type: 'string', default: 'typescript' },
    top: { type: 'string', default: '10' },
    json: { type: 'boolean', default: false },
  },
});
const root = resolve(positionals[0] ?? '.');
const backend = values.backend as BackendName;

const cpu = () => {
  const usage = process.cpuUsage();
  return (usage.user + usage.system) / 1000;
};

/** Counts checker requests through the transport every request goes through (see compile.ts). */
function countRequests(compiler: Compiler): { total: number } {
  const counter = { total: 0 };
  const transport = (
    compiler as unknown as { api: { client: { transport: Record<string, (...args: unknown[]) => unknown> } } }
  ).api?.client?.transport;
  if (!transport) return counter;
  for (const name of ['requestSync', 'requestBinarySync']) {
    const send = transport[name]!.bind(transport);
    transport[name] = (method: unknown, payload: unknown) => {
      counter.total++;
      return send(method, payload);
    };
  }
  return counter;
}

const phases: Record<string, { wallMs: number; cpuMs: number; requests?: number }> = {};
let wall = performance.now();
let used = cpu();
const lap = (name: string, requests?: number) => {
  const now = performance.now();
  const nowCpu = cpu();
  phases[name] = {
    wallMs: Math.round(now - wall),
    cpuMs: Math.round(nowCpu - used),
    ...(requests !== undefined ? { requests } : {}),
  };
  wall = now;
  used = nowCpu;
};

const config = resolveConfig({
  root,
  schema: values.schema,
  backend,
  ...(values.output ? { output: values.output } : {}),
});
lap('config');
const compiler = await Compiler.create(config);
lap('create (schema, checker process, program)');
const counter = countRequests(compiler);
const files = compiler.sourceFiles();
lap('list source files');

const perFile: {
  file: string;
  wallMs: number;
  cpuMs: number;
  requests: number;
  operations: number;
  fragments: number;
  lines: number;
}[] = [];
for (const file of files) {
  const start = performance.now();
  const startCpu = cpu();
  const before = counter.total;
  const analysis = compiler.analyze(file);
  perFile.push({
    file: file.slice(root.length + 1),
    wallMs: performance.now() - start,
    cpuMs: cpu() - startCpu,
    requests: counter.total - before,
    operations: analysis?.operations.length ?? 0,
    fragments: analysis?.fragments.size ?? 0,
    lines: analysis ? analysis.sourceText.split('\n').length : 0,
  });
}
const analysed = counter.total;
lap('analyse every module', analysed);

let operations = 0;
for (const file of files) {
  for (const operation of compiler.analyze(file)?.operations ?? []) {
    compiler.link(operation);
    operations++;
  }
}
lap('link every operation', counter.total - analysed);
const linked = counter.total;

// What check() adds on top of analysis and linking (fixture and server diagnostics, duplicates).
const result = compiler.check();
lap('rest of check()', counter.total - linked);

compiler.close();
lap('close');

perFile.sort((a, b) => b.cpuMs - a.cpuMs);
const top = perFile
  .slice(0, Number(values.top))
  .map((entry) => ({ ...entry, wallMs: Math.round(entry.wallMs), cpuMs: Math.round(entry.cpuMs) }));
const childCpu = (() => {
  const usage = process.resourceUsage();
  return usage;
})();
const report = {
  root,
  backend,
  modules: files.length,
  operations,
  diagnostics: result.diagnostics.length,
  phases,
  nodeCpuMs: Math.round(cpu()),
  checkerRequests: counter.total,
  analysisCpuMs: {
    total: Math.round(perFile.reduce((sum, entry) => sum + entry.cpuMs, 0)),
    top10Share: Math.round(
      (100 * perFile.slice(0, 10).reduce((sum, entry) => sum + entry.cpuMs, 0)) /
        Math.max(
          1,
          perFile.reduce((sum, entry) => sum + entry.cpuMs, 0),
        ),
    ),
    median: Math.round(perFile.map((entry) => entry.cpuMs).sort((a, b) => a - b)[perFile.length >> 1] ?? 0),
  },
  dearest: top,
  maxRssMb: Math.round(childCpu.maxRSS / 1024),
};
if (values.json) {
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
} else {
  console.log(`${report.modules} modules, ${operations} operations, ${report.diagnostics} diagnostics, ${backend}`);
  for (const [name, phase] of Object.entries(phases)) {
    console.log(
      `  ${name.padEnd(44)} wall ${String(phase.wallMs).padStart(6)}ms  cpu ${String(phase.cpuMs).padStart(6)}ms${phase.requests !== undefined ? `  requests ${phase.requests}` : ''}`,
    );
  }
  console.log(
    `  checker requests: ${counter.total}; node cpu ${report.nodeCpuMs}ms (the checker process's is not in it)`,
  );
  console.log(
    `  analysis cpu: total ${report.analysisCpuMs.total}ms, median ${report.analysisCpuMs.median}ms per module, top 10 ${report.analysisCpuMs.top10Share}%`,
  );
  for (const entry of top) {
    console.log(
      `  ${String(entry.cpuMs).padStart(6)}ms cpu ${String(entry.requests).padStart(6)} req  ${entry.lines} lines ${entry.operations} op ${entry.fragments} frag  ${entry.file}`,
    );
  }
}
