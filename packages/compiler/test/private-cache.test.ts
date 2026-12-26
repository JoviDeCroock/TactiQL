/**
 * TACTIQL1271, a dev server's note: a 'use cache: private' function that runs a definition and
 * keeps its entry for a stale under 30 s, which Next.js leaves out of every prefetch (a runtime
 * prefetch of <Link prefetch> included: MIN_PREFETCHABLE_STALE). The stale is read where it is
 * written (a number in cacheLife(), a profile of Next.js or of next.config, the default profile
 * without a call); anything else says nothing. On a copy of the rsc fixture.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import {
  BuildSession,
  Compiler,
  nextOptionsOf,
  nextRoutes,
  resolveConfig,
  type BackendName,
  type Diagnostic,
} from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'rsc');

const fetches = (body: string, imports = "import { cacheLife } from 'next/cache';") => `${imports}
import { getApi } from '../../api';
import { todoById } from '../../queries';

export async function Member({ id }: { id: string }) {
  'use cache: private';
${body}
  const todo = await getApi().fetch(todoById, id);
  return <p>{todo?.id}</p>;
}
`;

const files: Record<string, string> = {
  'short.tsx': fetches('  cacheLife({ stale: 10 });'),
  'enough.tsx': fetches('  cacheLife({ stale: 30 });'),
  'seconds.tsx': fetches("  cacheLife('seconds');"),
  // A profile of next.config (cacheLife: { realtime: { stale: 5, ... } }).
  'custom.tsx': fetches("  cacheLife('realtime');"),
  // No cacheLife(): the default profile, experimental.staleTimes.static (300 s).
  'default.tsx': fetches(''),
  'aliased.tsx': fetches('  life({ stale: 0 });', "import { unstable_cacheLife as life } from 'next/cache';"),
  'ignored.tsx': fetches('  // tactiql-ignore TACTIQL1271\n  cacheLife({ stale: 10 });'),
  // A value the compiler cannot read: nothing said.
  'unread.tsx': fetches('  cacheLife({ stale: Number(process.env.STALE) });'),
  // A value that is not written in the call: nothing is known of it.
  'shorthand.tsx': fetches('  const stale = 300;\n  cacheLife({ stale });'),
  'spread.tsx': fetches('  cacheLife({ stale: 10, ...{ stale: 300 } });'),
  'after-spread.tsx': fetches('  cacheLife({ ...{ stale: 300 }, stale: 10 });'),
  'preload.tsx': `import { cacheLife } from 'next/cache';
import { getApi } from '../../api';
import { todoById } from '../../queries';

export async function Preloaded({ id }: { id: string }) {
  'use cache: private';
  cacheLife({ stale: 5 });
  void getApi().preload(todoById, id);
  return null;
}
`,
  // No definition run in it: not tactiql's to say.
  'nothing.tsx': `import { cacheLife } from 'next/cache';

export async function Clock() {
  'use cache: private';
  cacheLife({ stale: 1 });
  return <p>{Date.now()}</p>;
}
`,
  // A public cache: other rules (a visitor's data is not in one).
  'public.tsx': fetches('  cacheLife({ stale: 10 });').replace("'use cache: private'", "'use cache'"),
  // A function of its own with its own directive is another entry: the outer one's stale is its own.
  'nested.tsx': `import { cacheLife } from 'next/cache';
import { getApi } from '../../api';
import { todoById } from '../../queries';

export async function Outer({ id }: { id: string }) {
  'use cache: private';
  cacheLife({ stale: 60 });
  async function inner() {
    'use cache: private';
    cacheLife({ stale: 1 });
    return Date.now();
  }
  const todo = await getApi().fetch(todoById, id);
  return <p>{todo?.id}{await inner()}</p>;
}
`,
  'page.tsx': `import { Member as A } from './short';
import { Member as B } from './enough';
import { Member as C } from './seconds';
import { Member as D } from './custom';
import { Member as E } from './default';
import { Member as F } from './aliased';
import { Member as G } from './ignored';
import { Member as H } from './unread';
import { Preloaded } from './preload';
import { Clock } from './nothing';
import { Member as I } from './public';
import { Outer } from './nested';

export default async function Page() {
  return <main><A id="1" /><B id="1" /><C id="1" /><D id="1" /><E id="1" /><F id="1" /><G id="1" /><H id="1" /><Preloaded id="1" /><Clock /><I id="1" /><Outer id="1" /></main>;
}
`,
};

const nextCache = `declare module 'next/cache' {
  export function cacheLife(profile: string | { stale?: number; revalidate?: number; expire?: number }): void;
  export { cacheLife as unstable_cacheLife };
}
`;

describe('nextOptionsOf reads the stale of cacheLife profiles and staleTimes.static', () => {
  it("as next.config sets them; the routes resolve every profile, Next.js's too", () => {
    const options = nextOptionsOf({
      cacheLife: { realtime: { stale: 5, revalidate: 1 }, loose: { revalidate: 10 } },
      experimental: { staleTimes: { static: 20 } },
    });
    expect(options).toEqual({ cacheLife: { realtime: 5 }, staticStale: 20 });
    expect(nextRoutes('/project', options).staleOf).toMatchObject({
      default: 20,
      seconds: 30,
      minutes: 300,
      realtime: 5,
    });
    expect(nextRoutes('/project').staleOf['default']).toBe(300);
    // Nothing set: nothing handed over (Turbopack takes the options as JSON).
    expect(nextOptionsOf({})).toEqual({});
  });
});

describe.each<BackendName>(['typescript', 'tsrs'])('TACTIQL1271 on %s', (backend) => {
  const root = join(here, '.scratch', `private-cache-${backend}-${process.pid}`);
  let compiler: Compiler;
  const notes = (name: string): Diagnostic[] => compiler.cacheLifeNotes(join(root, 'src', 'app', 'qa', name));
  beforeAll(async () => {
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root, { recursive: true });
    cpSync(fixture, root, { recursive: true, filter: (source) => !source.includes(`${fixture}/.next`) });
    mkdirSync(join(root, 'src', 'app', 'qa'), { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, 'src', 'app', 'qa', name), text);
    writeFileSync(join(root, 'src', 'next-cache.d.ts'), nextCache);
    compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false, serverComponents: true }, root, {
        cacheLife: { realtime: 5 },
      }),
    );
  }, compileLimit(1));
  afterAll(() => {
    compiler?.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('notes a stale under 30 s, with the number, the fetch and the fix, at the cacheLife() call', () => {
    const [note, ...rest] = notes('short.tsx');
    expect(rest).toEqual([]);
    expect(note).toMatchObject({ code: 'TACTIQL1271', severity: 'note', line: 7 });
    expect(note!.message).toContain('stale after 10 s (cacheLife({ stale: 10 }))');
    expect(note!.message).toContain('getApi().fetch(...) at line 8');
    expect(note!.message).toContain('cacheLife({ stale: 30 })');
    expect(notes('aliased.tsx').map((each) => each.code)).toEqual(['TACTIQL1271']);
    expect(notes('after-spread.tsx').map((each) => each.code)).toEqual(['TACTIQL1271']);
    expect(notes('preload.tsx').map((each) => each.code)).toEqual(['TACTIQL1271']);
  });

  it("reads a profile by its name: Next.js's (seconds is 30 s) and next.config's", () => {
    expect(notes('seconds.tsx')).toEqual([]);
    const [custom] = notes('custom.tsx');
    expect(custom!.message).toContain("stale after 5 s (cacheLife('realtime'))");
  });

  it('says nothing of 30 s or more, the default profile, a value it cannot read, a cache that runs no definition, a public cache, or one ignored', () => {
    for (const name of [
      'enough.tsx',
      'default.tsx',
      'unread.tsx',
      'shorthand.tsx',
      'spread.tsx',
      'nothing.tsx',
      'public.tsx',
      'ignored.tsx',
    ])
      expect(notes(name), name).toEqual([]);
  });

  it("an inner function's own directive is its own entry: the outer one's stale is its own", () => {
    expect(notes('nested.tsx')).toEqual([]);
  });

  it(
    'a dev server says it once per place, and a build never',
    async () => {
      const file = join(root, 'src', 'app', 'qa', 'short.tsx');
      const code = readFileSync(file, 'utf8');
      const config = { schema: 'schema.graphql', backend, keyFields: false as const, serverComponents: true };
      const serve = new BuildSession({ config, next: { cacheLife: { realtime: 5 } } });
      await serve.start(root, { serve: true, production: false });
      const build = new BuildSession({ config });
      await build.start(root, { serve: false, production: true });
      try {
        expect(serve.transform(file, code)!.notes.map((each) => each.code)).toEqual(['TACTIQL1271']);
        expect(serve.transform(file, code)!.notes).toEqual([]);
        expect(build.transform(file, code)!.notes).toEqual([]);
      } finally {
        serve.close();
        build.close();
      }
    },
    compileLimit(1),
  );
});
