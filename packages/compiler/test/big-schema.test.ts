/**
 * What grows with the schema instead of with what the app reads, held down on a schema of GitHub's
 * size and shape (`big-schema.ts`): the work of a compiler start and a check (schema builds and
 * generations of the module, counted), and the bytes of the document and artifact of three small
 * operations at its abstract positions.
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, staleGeneratedFiles, type ResolvedConfig } from '../src/index.ts';
import { codegenWork } from '../src/generated-record.ts';
import { compileLimit } from '../../../vitest.shared.ts';
import { bigSchema } from './big-schema.ts';

const schema = bigSchema();

const SHAPES = `import { startMutation, startQuery } from './graphql';

// A Node position, read by __typename.
export function nodeTitle(id: string) {
  const node = startQuery().node({ id });
  return node?.__typename === 'Issue' ? node.title : node?.id;
}

// A union of 40 Node types, read by __typename.
export function timeline(number: number) {
  return startQuery().issue({ number })?.timelineItems({ first: 20 }).nodes?.map((item) => item?.__typename);
}

// A mutation whose payload returns the Node it acted on.
export function act() {
  const mutation = startMutation();
  return async (subjectId: string) => (await mutation.${schema.mutation}({ input: { subjectId, body: 'b' } }))?.subject?.id;
}
`;

let root: string;
let config: ResolvedConfig;
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'nogql-big-schema-')));
  // Where a start keeps its record of what it generated (node_modules/.cache/nogql).
  mkdirSync(join(root, 'node_modules'));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'schema.graphql'), schema.sdl);
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { target: 'es2023', module: 'esnext', moduleResolution: 'bundler', strict: true, noEmit: true, skipLibCheck: true, types: [] },
    include: ['src'],
  }));
  writeFileSync(join(root, 'src', 'shapes.ts'), SHAPES);
  config = resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The work counted while `run` runs. */
async function counted<T>(run: () => T | Promise<T>): Promise<{ result: T; schemaBuilds: number; generations: number }> {
  const before = { ...codegenWork };
  const result = await run();
  return { result, schemaBuilds: codegenWork.schemaBuilds - before.schemaBuilds, generations: codegenWork.generations - before.generations };
}

describe('a schema of GitHub’s size', () => {
  it('has GitHub’s number of types', () => {
    expect(schema.types).toBeGreaterThan(1500);
  });

  it('a start builds the schema once and generates the module only when what it is made from, or the file, changed; a check does neither', async () => {
    const first = await counted(() => Compiler.create(config));
    expect([first.schemaBuilds, first.generations]).toEqual([1, 1]);
    const checked = await counted(() => first.result.check());
    expect([checked.schemaBuilds, checked.generations]).toEqual([0, 0]);
    expect(checked.result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')).toEqual([]);
    first.result.close();

    // The same schema, options and codegen, and the file as it was written: nothing to generate.
    const again = await counted(() => Compiler.create(config));
    expect([again.schemaBuilds, again.generations]).toEqual([1, 0]);
    again.result.close();

    // A module edited by hand is generated again at the next start, and `nogql codegen --check` always compares in full.
    const written = readFileSync(config.output, 'utf8');
    appendFileSync(config.output, '\nexport const edited = 1;\n');
    expect(staleGeneratedFiles(config)).toEqual([config.output]);
    const edited = await counted(() => Compiler.create(config));
    expect([edited.schemaBuilds, edited.generations]).toEqual([1, 1]);
    expect(readFileSync(config.output, 'utf8')).toBe(written);
    edited.result.close();

    // Another schema is another module. Writing its record drops the record of a module that is gone.
    const records = join(root, 'node_modules', '.cache', 'nogql');
    writeFileSync(join(records, 'gone.json'), JSON.stringify({ inputs: 'x', files: { [join(root, 'gone', 'graphql.ts')]: 'x' } }));
    appendFileSync(join(root, 'schema.graphql'), '\ntype Extra {\n  name: String\n}\n');
    const changed = await counted(() => Compiler.create(config));
    expect([changed.schemaBuilds, changed.generations]).toEqual([1, 1]);
    expect(readFileSync(config.output, 'utf8')).toContain('export interface Extra');
    expect(readdirSync(records)).toHaveLength(1);
    expect(existsSync(join(records, 'gone.json'))).toBe(false);
    changed.result.close();
    writeFileSync(join(root, 'schema.graphql'), schema.sdl);
  }, compileLimit(8));

  it('the document and artifact of an operation at an abstract position stay within their budget', async () => {
    const compiler = await Compiler.create(config);
    try {
      const code = compiler.transform(join(root, 'src', 'shapes.ts'))!.code;
      const artifacts = Object.fromEntries(artifactsIn(code).map(([name, text]) => [name, { artifact: text.length, document: (JSON.parse(text) as { document: string }).document.length }]));
      // Bytes today, a ceiling: they may only go down.
      expect(Object.keys(artifacts).sort()).toEqual([`shapes_act_${schema.mutation}Mutation`, 'shapes_nodeTitleQuery', 'shapes_timelineQuery'].sort());
      const over = Object.entries(BUDGET).flatMap(([name, budget]) => {
        const measured = artifacts[name === 'mutation' ? `shapes_act_${schema.mutation}Mutation` : `shapes_${name}Query`]!;
        return (['artifact', 'document'] as const).filter((part) => measured[part] > budget[part]).map((part) => `${name} ${part}: ${measured[part]} B, budget ${budget[part]} B`);
      });
      expect(over).toEqual([]);
    } finally {
      compiler.close();
    }
  }, compileLimit(8));
});

/** Each artifact compiled code holds, by operation name, as its JSON text. */
function artifactsIn(code: string): [string, string][] {
  return [...code.matchAll(/const \$nogql_(\w+) = \{/g)].map((match) => {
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

/**
 * Bytes as compiled today, as ceilings. The Node position's document repeats `__typename id` for
 * each of the 300 Node types, and the artifacts list every possible type in `typenames`, `entities`,
 * `reads`, `open` and `nullable`: these budgets come down as that is written once. The union selects
 * the key of every member it can be, `... on Node { __typename id }`, once for all 40.
 */
const BUDGET: Record<'nodeTitle' | 'timeline' | 'mutation', { artifact: number; document: number }> = {
  nodeTitle: { artifact: 34643, document: 19618 },
  timeline: { artifact: 5919, document: 299 },
  mutation: { artifact: 23374, document: 615 },
};
