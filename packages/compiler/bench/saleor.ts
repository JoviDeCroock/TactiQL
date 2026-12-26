/**
 * Compile a partial migration against a real dashboard checkout, without changing it,
 * installing its dependencies or running its code. See saleor/README.md.
 */
import assert from 'node:assert/strict';
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { Program } from 'typescript/sync';
import { Compiler, resolveConfig } from '../src/index.ts';
import { checkerCpu, countRequests } from './app.ts';
import { reference } from './saleor/compare.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { backend: { type: 'string', default: 'typescript' }, scoped: { type: 'boolean' } },
});
const backend = values.backend;
assert(
  positionals.length === 1 && (backend === 'typescript' || backend === 'tsrs'),
  'node packages/compiler/bench/saleor.ts <saleor-dashboard> [--backend typescript|tsrs] [--scoped]',
);
const dashboard = resolve(positionals[0]!);
const runtime = resolve(import.meta.dirname, '../../runtime/dist');
assert(existsSync(join(runtime, 'react.d.ts')), 'Run pnpm build first');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-saleor-')));
const src = join(root, 'src');
const rows = join(src, 'Rows.ts');
const files = [join(src, 'Dashboard.ts'), rows];
try {
  cpSync(join(dashboard, 'src'), src, {
    recursive: true,
    filter: (path) => {
      const stat = lstatSync(path);
      return stat.isDirectory() || (stat.isFile() && /\.tsx?$/.test(path));
    },
  });
  copyFileSync(join(dashboard, 'schema-main.graphql'), join(root, 'schema.graphql'));
  for (const file of ['Rows.ts', 'Dashboard.ts'])
    copyFileSync(join(import.meta.dirname, 'saleor', file), join(src, file));
  writeFileSync(
    join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'esnext',
        module: 'esnext',
        moduleResolution: 'bundler',
        jsx: 'preserve',
        skipLibCheck: true,
        types: [],
        paths: {
          '@dashboard/*': ['./src/*'],
          '@tactiql/runtime': [join(runtime, 'index.d.ts')],
          '@tactiql/runtime/react': [join(runtime, 'react.d.ts')],
        },
      },
      include: ['src'],
    }),
  );

  const start = performance.now();
  const compiler = await Compiler.create(
    resolveConfig({ root, backend, schema: 'schema.graphql', output: 'src/tactiql.ts' }),
  );
  try {
    const createMs = Math.round(performance.now() - start);
    const counts = countRequests(compiler);
    const modules = compiler.sourceFiles().length;
    assert(modules >= 4500, 'expected the Saleor Dashboard source tree');
    const original = readFileSync(rows, 'utf8');
    const edited = original.replace('category.name,', 'category.name, category.slug,');
    assert.notEqual(edited, original);
    function measure(change?: string) {
      counts.clear();
      const cpu = process.cpuUsage();
      const wall = performance.now();
      if (change !== undefined) compiler.update({ overlay: { [rows]: change } });
      const result = compiler.check(change !== undefined || values.scoped ? files : undefined);
      const used = process.cpuUsage(cpu);
      const cost = {
        ms: Math.round(performance.now() - wall),
        nodeCpuMs: Math.round((used.user + used.system) / 1000),
        requests: [...counts.values()].reduce((sum, n) => sum + n, 0),
      };
      return { result, cost };
    }

    const cold = measure();
    const coldMethods = Object.fromEntries([...counts].sort((a, b) => b[1] - a[1]).slice(0, 12));
    const compare = reference(src, compiler.schema.schema);
    const fields = compare(cold.result.operations);
    const migration = values.scoped ? cold.result : compiler.check(files);
    assert.deepEqual(
      migration.diagnostics.filter((d) => d.code !== 'TACTIQL1372'),
      [],
    );
    assert.deepEqual(migration.manifest, cold.result.manifest);
    // Type-check the port and generated module only. The rest of the app still uses Apollo.
    const { program } = compiler as unknown as { program: Program };
    for (const file of [...files, compiler.config.output]) {
      assert.deepEqual(program.getSyntacticDiagnostics(file), []);
      assert.deepEqual(program.getSemanticDiagnostics(file), []);
    }
    const edit = measure(edited);
    assert.deepEqual(
      edit.result.diagnostics.filter((d) => d.code !== 'TACTIQL1372'),
      [],
    );
    compare(edit.result.operations, true);
    const undo = measure(original);
    assert.deepEqual(
      undo.result.diagnostics.filter((d) => d.code !== 'TACTIQL1372'),
      [],
    );
    compare(undo.result.operations);
    assert.deepEqual(undo.result.manifest, cold.result.manifest);

    // Reproduce every diagnostic outside the port with both new modules removed.
    // Keep them visible in the report. None may originate from the migration.
    const diagnostics = cold.result.diagnostics.filter((d) => !files.includes(d.file));
    if (diagnostics.length) {
      const affected = [...new Set(diagnostics.map((d) => d.file))];
      assert(!affected.some((file) => files.includes(file) || file === compiler.config.output));
      compiler.update({ overlay: Object.fromEntries(files.map((file) => [file, 'export {};'])) });
      const control = compiler.check(affected);
      assert.deepEqual(control.operations, []);
      assert.deepEqual(control.diagnostics, diagnostics);
    }
    console.log(
      JSON.stringify(
        {
          backend,
          modules,
          scope: values.scoped ? 'migration' : 'project',
          operations: cold.result.operations.length,
          fields,
          createMs,
          coldCheck: cold.cost,
          rssMB: Math.round(process.memoryUsage().rss / 1e6),
          checkerCpu: checkerCpu(compiler),
          methods: coldMethods,
          edit: edit.cost,
          undo: undo.cost,
          existingDiagnostics: diagnostics.map((d) => `${d.code} ${relative(root, d.file)}:${d.line}:${d.column}`),
        },
        null,
        2,
      ),
    );
  } finally {
    compiler.close();
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
