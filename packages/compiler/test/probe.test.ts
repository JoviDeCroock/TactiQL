import { join } from 'node:path';
import { it } from 'vitest';
import { Compiler, resolveConfig } from '../src/index.ts';
it('probe', async () => {
  const root = join(import.meta.dirname, 'fixtures', process.env.PROBE ?? 'live-vars');
  const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend: (process.env.BACKEND ?? 'typescript') as never, keyFields: false, signals: true }));
  const check = compiler.check();
  for (const d of check.diagnostics) console.log(`${d.file.slice(root.length)}:${d.line}:${d.column} ${d.code} ${d.message}`);
  const file = join(root, 'src', process.env.FILE ?? 'queries.ts');
  const out = compiler.transform(file, undefined, { verify: false })!;
  for (const o of out.operations) console.log(o.document);
  if (process.env.CODE) console.log(out.code);
  compiler.close();
});
