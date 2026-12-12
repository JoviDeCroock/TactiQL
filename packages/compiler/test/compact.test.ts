/**
 * Compact artifacts give the runtime what the artifact had: every artifact of the big schema's
 * shapes and of every example, written compact at a threshold of 0 (every field that can be) and
 * expanded by the runtime's getters, equals the artifact written as it is. The artifact as it is
 * is the oracle.
 */
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { compactArtifact as expanding } from '../../runtime/src/compact.ts';
import { compactArtifact, TypeLists } from '../src/compact.ts';
import { Compiler, loadConfig, resolveConfig, type ResolvedConfig } from '../src/index.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { bigSchema } from './big-schema.ts';

const examples = join(import.meta.dirname, '..', '..', '..', 'examples');
const FIELDS = ['typenames', 'reads', 'entities', 'keys', 'nullable', 'open'];

/** Each artifact of a project's compiled modules, written as it is. */
async function artifactsOf(config: ResolvedConfig): Promise<Record<string, unknown>[]> {
  const before = process.env.TACTIQL_COMPACT_THRESHOLD;
  process.env.TACTIQL_COMPACT_THRESHOLD = '1e15';
  const compiler = await Compiler.create(config);
  try {
    return compiler.projectFiles()
      .filter((file) => /\.[cm]?tsx?$/.test(file) && !file.includes('/node_modules/'))
      .flatMap((file) => artifactsIn(compiler.transform(file)?.code ?? '').map(([, text]) => JSON.parse(text) as Record<string, unknown>));
  } finally {
    compiler.close();
    if (before === undefined) delete process.env.TACTIQL_COMPACT_THRESHOLD;
    else process.env.TACTIQL_COMPACT_THRESHOLD = before;
  }
}

/** The artifacts, every field compact that can be, expanded by the runtime: each equals its artifact. */
function roundTrip(artifacts: readonly Record<string, unknown>[]): { compacted: number; fields: number } {
  const lists = new TypeLists();
  let compacted = 0;
  let fields = 0;
  for (const artifact of artifacts) {
    const present = FIELDS.filter((name) => artifact[name] !== undefined);
    const compact = compactArtifact(artifact, lists, 0);
    if (!present.length) {
      expect(compact).toBeUndefined();
      continue;
    }
    // Every field there is written compact: none falls back for not expanding to what it was.
    expect(Object.keys(compact ?? {}).sort(), String(artifact.name)).toEqual([...present].sort());
    // An object of members in a `nullable` entry (`{ '|User': shape, ... }`) is written by group, at any depth.
    if (compact?.nullable) expect(JSON.stringify(compact.nullable), `${String(artifact.name)}.nullable`).not.toMatch(/"\|\w/);
    const rest = Object.fromEntries(Object.entries(artifact).filter(([name]) => !present.includes(name)));
    const read = expanding(JSON.parse(JSON.stringify(rest)) as Record<string, unknown>, JSON.parse(JSON.stringify(compact)), lists.lists);
    for (const name of Object.keys(artifact)) {
      if (name === 'nullable') expect(sorted(read[name]), `${String(artifact.name)}.${name}`).toEqual(sorted(artifact[name]));
      else expect(JSON.stringify(read[name]), `${String(artifact.name)}.${name}`).toBe(JSON.stringify(artifact[name]));
    }
    // A field is expanded once: the same object at every read.
    for (const name of present) expect(read[name]).toBe(read[name]);
    compacted++;
    fields += present.length;
  }
  return { compacted, fields };
}

/** `nullable` is read by key, never in order. */
function sorted(value: unknown): unknown {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([key, each]) => [key, sorted(each)]))
    : value;
}

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));

describe('compact artifacts expand to the artifacts they replace', () => {
  it('on a schema of GitHub’s size', async () => {
    const schema = bigSchema();
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-compact-')));
    roots.push(root);
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'schema.graphql'), schema.sdl);
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { target: 'es2023', module: 'esnext', moduleResolution: 'bundler', strict: true, noEmit: true, skipLibCheck: true, types: [] },
      include: ['src'],
    }));
    writeFileSync(join(root, 'src', 'shapes.ts'), `import { startMutation, startQuery } from './graphql';
export function nodeTitle(id: string) {
  const node = startQuery().node({ id });
  return node?.__typename === 'Issue' ? node.title : node?.id;
}
export function timeline(number: number) {
  return startQuery().issue({ number })?.timelineItems({ first: 20 }).nodes?.map((item) => item?.__typename);
}
export function act() {
  const mutation = startMutation();
  return async (subjectId: string) => (await mutation.${schema.mutation}({ input: { subjectId, body: 'b' } }))?.subject?.id;
}
export function timelineActors(number: number) {
  return startQuery().issue({ number })?.timelineItems({ first: 20 }).nodes?.map((item) => item?.actor?.login);
}
`);
    const artifacts = await artifactsOf(resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' }));
    const { compacted } = roundTrip(artifacts);
    expect(compacted).toBe(4);
  }, compileLimit(8));

  it.each(readdirSync(examples).filter((name) => readdirSync(join(examples, name)).includes('tactiql.config.ts')))('in the %s example', async (name) => {
    const artifacts = await artifactsOf({ ...(await loadConfig(join(examples, name))), backend: 'typescript' });
    expect(artifacts.length).toBeGreaterThan(0);
    roundTrip(artifacts);
  }, compileLimit(12));
});

describe('an object of members in a nullable entry', () => {
  const shape = { __typename: 0, id: 0, login: 0 };
  const members = Object.fromEntries(['Bot', 'Mannequin', 'Organization', 'User'].map((type) => [`|${type}`, shape]));

  it('is written once per group of members, below a member and in an entry of no type', () => {
    const artifact = {
      name: 'Q',
      nullable: {
        'issue.nodes|Closed': { __typename: 0, actor: members, id: 0 },
        'issue.nodes|Closed.actor': members,
        'issue.nodes|Labeled': { __typename: 0, actor: { ...members, '|User': { ...shape, name: 0 } }, id: 0 },
        'issue.comments.nodes': { author: members, body: 0 },
      },
    };
    const lists = new TypeLists();
    const compact = compactArtifact(artifact, lists, 0)!;
    expect(JSON.stringify(compact.nullable)).not.toContain('"|Bot"');
    const read = expanding<Record<string, unknown>>({ name: 'Q' }, JSON.parse(JSON.stringify(compact)), lists.lists);
    expect(sorted(read.nullable)).toEqual(sorted(artifact.nullable));
  });

  it('is told from an object the artifact holds with the key `|` alone: that field is written as it is', () => {
    expect(compactArtifact({ name: 'Q', nullable: { a: { '|': [[['X'], 0]] }, 'b|T': { x: 0 } } }, new TypeLists(), 0)).toBeUndefined();
  });
});

/** Each artifact compiled code holds, by operation name, as its JSON text. */
function artifactsIn(code: string): [string, string][] {
  return [...code.matchAll(/const \$tactiql_(\w+) = \{/g)].map((match) => {
    let depth = 0;
    let quoted = false;
    let end = match.index + match[0].length - 1;
    for (; end < code.length; end++) {
      const char = code[end];
      if (quoted) {
        if (char === '\\') end++;
        else if (char === '"') quoted = false;
      } else if (char === '"') quoted = true;
      else if (char === '{' || char === '[') depth++;
      else if ((char === '}' || char === ']') && --depth === 0) break;
    }
    return [match[1]!, code.slice(match.index + match[0].length - 1, end + 1)];
  });
}
