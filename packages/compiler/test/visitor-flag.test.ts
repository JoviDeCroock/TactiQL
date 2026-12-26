/**
 * TACTIQL1270 (a client flagged as the visitor's, made where no visitor is known) finds the
 * flag wherever the options are written: in the call, in a constant, a spread, under
 * `satisfies` or `as const`, in a helper that returns them, in either branch of `?:`. It
 * saw only the first (QA 7b2, finding 4): the options in a constant got TACTIQL1186, whose fix
 * (cache(() => connect(options))) left the server's own token flagged per request, with
 * nothing said. A visitor read through a helper of the project (as an auth library's auth()
 * reads the cookie) is a visitor. On a copy of the rsc fixture.
 */
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, type BackendName, type Diagnostic } from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'rsc');

const files: Record<string, string> = {
  // The mistake TACTIQL1270 is for: the server's own token, flagged, at the top of a module.
  'literal.ts': `import { connect } from '../../graphql';
export const api = connect({ url: 'http://localhost/graphql', fetchOptions: { headers: { authorization: \`Bearer \${process.env.SERVICE_TOKEN}\` } }, clientComponentsAsVisitor: true });
`,
  // The same mistake, the options in a constant of the module.
  'variable.ts': `import { connect } from '../../graphql';
const options = { url: 'http://localhost/graphql', fetchOptions: { headers: { authorization: \`Bearer \${process.env.SERVICE_TOKEN}\` } }, clientComponentsAsVisitor: true };
export const api = connect(options);
`,
  // What TACTIQL1186's fix makes of it.
  'variable-cache.ts': `import { cache } from 'react';
import { connect } from '../../graphql';
const options = { url: 'http://localhost/graphql', fetchOptions: { headers: { authorization: \`Bearer \${process.env.SERVICE_TOKEN}\` } }, clientComponentsAsVisitor: true };
export const getApi = cache(() => connect(options));
`,
  // The flag in a base object that is spread.
  'spread.ts': `import { cache } from 'react';
import { connect } from '../../graphql';
const visitor = { clientComponentsAsVisitor: true };
export const getApi = cache(() => connect({ url: 'http://localhost/graphql', fetchOptions: { headers: { authorization: \`Bearer \${process.env.SERVICE_TOKEN}\` } }, ...visitor }));
`,
  // The options checked against a type.
  'satisfies.ts': `import { cache } from 'react';
import { connect } from '../../graphql';
export const getApi = cache(() => connect({ url: 'http://localhost/graphql', fetchOptions: { headers: { authorization: \`Bearer \${process.env.SERVICE_TOKEN}\` } }, clientComponentsAsVisitor: true } satisfies { url: string }));
`,
  // No mistake: the visitor is read by a helper of the project (as an auth library's auth() is).
  'helper.ts': `import { cache } from 'react';
import { cookies } from 'next/headers';
import { connect } from '../../graphql';
async function getSession() {
  return { token: (await cookies()).get('session')?.value };
}
export const getApi = cache(async () => {
  const session = await getSession();
  return connect({ url: 'http://localhost/graphql', fetchOptions: { headers: { authorization: \`Bearer \${session.token}\` } }, clientComponentsAsVisitor: true });
});
`,
  // The recipe 'per-request', as written.
  'recipe.ts': `import { cache } from 'react';
import { cookies } from 'next/headers';
import { connect } from '../../graphql';
const url = 'http://localhost/graphql';
export const getApi = cache(async () => {
  const token = (await cookies()).get('session')?.value;
  return connect({
    url,
    fetchOptions: { headers: token ? { authorization: \`Bearer \${token}\` } : {} },
    clientComponentsAsVisitor: true,
  });
});
`,
  // as const, and a helper of the module that returns the options.
  'helper-options.ts': `import { cache } from 'react';
import { connect } from '../../graphql';
function serviceOptions() {
  return { url: 'http://localhost/graphql', fetchOptions: { headers: { authorization: 'Bearer service' } }, clientComponentsAsVisitor: true } as const;
}
export const getApi = cache(() => connect(serviceOptions()));
`,
  // Either branch of ?: may hold the flag.
  'conditional.ts': `import { connect } from '../../graphql';
const base = { url: 'http://localhost/graphql' };
export const api = connect(process.env.VISITOR ? { ...base, clientComponentsAsVisitor: true } : base);
`,
  // The flag set and then turned off by a later member: no flag, and TACTIQL1186 with its fix.
  'overridden.ts': `import { connect } from '../../graphql';
const visitor = { clientComponentsAsVisitor: true };
export const api = connect({ url: 'http://localhost/graphql', ...visitor, clientComponentsAsVisitor: false });
`,
  // Options out of sight (a parameter typed by the options type): TACTIQL1186 without its fix, which would flag a module-level token per request.
  'unseen.ts': `import { connect } from '../../graphql';
declare function load(): { url: string; fetchOptions?: RequestInit; clientComponentsAsVisitor?: boolean };
export const api = connect(load());
`,
  'page.tsx': `import { api as literal } from './literal';
import { getApi as helperOptions } from './helper-options';
import { api as conditional } from './conditional';
import { api as overridden } from './overridden';
import { api as unseen } from './unseen';
import { api as variable } from './variable';
import { getApi as variableCache } from './variable-cache';
import { getApi as spread } from './spread';
import { getApi as satisfied } from './satisfies';
import { getApi as helper } from './helper';
import { getApi as recipe } from './recipe';

export default async function Page() {
  const apis = [helperOptions(), conditional.client, overridden.client, unseen.client, literal.client, variable.client, variableCache(), spread(), satisfied(), await helper(), await recipe()];
  return <main>{apis.length}</main>;
}
`,
};

describe.each<BackendName>(['typescript', 'tsrs'])('on %s', (backend) => {
  const root = join(here, '.scratch', `visitor-flag-${backend}-${process.pid}`);
  let diagnostics: Diagnostic[] = [];
  let compiler: Compiler;
  beforeAll(async () => {
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root, { recursive: true });
    cpSync(fixture, root, { recursive: true, filter: (source) => !source.includes(`${fixture}/.next`) });
    mkdirSync(join(root, 'src', 'app', 'qa'), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, 'src', 'app', 'qa', name), text);
    compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false, serverComponents: true }),
    );
    diagnostics = compiler.check().diagnostics.filter((diagnostic) => diagnostic.file.includes('/app/qa/'));
  });
  afterAll(() => {
    compiler?.close();
    rmSync(root, { recursive: true, force: true });
  });

  const of = (name: string) =>
    diagnostics.filter((diagnostic) => diagnostic.file.endsWith(`/qa/${name}`)).map((diagnostic) => diagnostic.code);

  describe('TACTIQL1270 finds the flag where the options are written', () => {
    it('the options written in the call: reported; the recipe as written: clean', () => {
      expect(of('literal.ts')).toEqual(['TACTIQL1270']);
      expect(of('recipe.ts')).toEqual([]);
    });
    it('the options in a constant of the module, at the top level', () => {
      expect(of('variable.ts')).toEqual(['TACTIQL1270']);
    });
    it("the same after TACTIQL1186's fix (cache(() => connect(options)))", () => {
      expect(of('variable-cache.ts')).toEqual(['TACTIQL1270']);
    });
    it('the flag in an object that is spread into the options', () => {
      expect(of('spread.ts')).toEqual(['TACTIQL1270']);
    });
    it('the options checked with satisfies', () => {
      expect(of('satisfies.ts')).toEqual(['TACTIQL1270']);
    });
    it('no mistake: the visitor read through a helper of the project', () => {
      expect(of('helper.ts')).toEqual([]);
    });
    it('as const, in a helper of the module that returns the options', () => {
      expect(of('helper-options.ts')).toEqual(['TACTIQL1270']);
    });
    it('in either branch of ?:', () => {
      expect(of('conditional.ts')).toEqual(['TACTIQL1270']);
    });
    it('turned off by a later member: no flag, TACTIQL1186 with its fix', () => {
      expect(of('overridden.ts')).toEqual(['TACTIQL1186']);
      expect(diagnostics.find((diagnostic) => diagnostic.file.endsWith('/qa/overridden.ts'))!.fix).toBeDefined();
    });
    it('options out of sight whose type allows the flag: TACTIQL1186 without the fix that would flag a module-level token per request', () => {
      expect(of('unseen.ts')).toEqual(['TACTIQL1186']);
      expect(diagnostics.find((diagnostic) => diagnostic.file.endsWith('/qa/unseen.ts'))!.fix).toBeUndefined();
    });
  });
});
