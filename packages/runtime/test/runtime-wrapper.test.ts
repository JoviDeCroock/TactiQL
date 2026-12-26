/**
 * A `runtime` of the app's own that hands on TactiQL's (`export * from '@tactiql/runtime/react'`): compiled code installs
 * the features it uses, as it does with TactiQL's runtime named in the config.
 */
import { rmSync } from 'node:fs';
import { afterAll, expect, it, vi } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { build, scratch } from './compiled-project.ts';

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

it.each([false, true])(
  "sends a mutation (through a runtime of the app's own: %s)",
  async (own) => {
    vi.resetModules();
    const { exports } = await build(
      `runtime-wrapper-${own}`,
      'react',
      'type Query { message: String }\ntype Mutation { send: Boolean! }\n',
      {
        'custom.ts': "export * from '@tactiql/runtime/react';\n",
        'run.ts': `import { connect } from './graphql';
const answer = async () => new Response(JSON.stringify({ data: { send: true } }), { headers: { 'content-type': 'application/json' } });
const api = connect({ url: 'http://127.0.0.1:9/graphql', fetch: answer });
export const run = async () => await api.mutation.send();
`,
      },
      'run.ts',
      own ? { runtime: './custom' } : {},
    );
    await expect(exports.run()).resolves.toBe(true);
  },
  compileLimit(2),
);
