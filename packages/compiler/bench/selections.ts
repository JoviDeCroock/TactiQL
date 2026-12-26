/** Compare the actual query texts once each. Run after pnpm build, from the repository root. */
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Compiler, loadConfig, sentOperations } from '../src/index.ts';
import { asSent } from '../src/link/link-functions.ts';

let before = 0,
  after = 0,
  queries = 0,
  shorter = 0;
for (const app of readdirSync('examples').filter((name) =>
  existsSync(resolve('examples', name, 'tactiql.config.ts')),
)) {
  const compiler = await Compiler.create({ ...(await loadConfig(resolve('examples', app))), optimizeQueries: true });
  try {
    const checked = compiler.check();
    assert.deepEqual(
      checked.diagnostics.filter((d) => d.severity === 'error'),
      [],
    );
    for (const op of sentOperations(checked.operations)) {
      if (op.test || op.kind !== 'query') continue;
      assert.equal(checked.manifest[op.id], op.sent);
      const original = Buffer.byteLength(asSent(op.document));
      const sent = Buffer.byteLength(op.sent);
      queries++;
      before += original;
      after += sent;
      if (op.optimized) {
        assert(sent < original);
        shorter++;
        console.log(app, op.name, original, '->', sent);
      }
    }
  } finally {
    compiler.close();
  }
}
console.log({ queries, shorter, before, after });
