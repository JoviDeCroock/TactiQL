/**
 * What grows with the schema instead of with what the app reads, held down on a schema of GitHub's
 * size and shape (`big-schema.ts`): the work of a compiler start and a check (schema builds and
 * generations of the module, counted), and the bytes of the document and artifact of four small
 * operations at its abstract positions, and of a route's pages and a part's retry.
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, staleGeneratedFiles, type ResolvedConfig } from '../src/index.ts';
import { codegenModules, codegenWork } from '../src/schema/generated-record.ts';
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

// An interface below each of the union's 40 types, in a list: a shape per member of each.
export function timelineActors(number: number) {
  return startQuery().issue({ number })?.timelineItems({ first: 20 }).nodes?.map((item) => item?.actor?.login);
}
`;

// A feed of the union on an object without a key, whose later pages are a route of the query that
// shows it; and the union in a deferred part, whose retry asks the part again.
const ROUTES = `import { Later, startPages, startQuery, type Board, type Issue } from './graphql';

export function BoardItems({ board }: { board: Board }) {
  const feed = startPages(board, (board, after: string | null = null) => board.items({ first: 20, after }), (page) => page.pageInfo.endCursor);
  return <ul>{feed.pages.flatMap((page) => page.nodes ?? []).map((item) => <li>{item?.__typename}</li>)}</ul>;
}

export function BoardPage({ name }: { name: string }) {
  const board = startQuery().board({ name });
  return board && <BoardItems board={board} />;
}

function Timeline({ issue }: { issue: Issue }) {
  return <ul>{issue.timelineItems({ first: 20 }).nodes?.map((item) => <li>{item?.__typename}</li>)}</ul>;
}

export function IssuePage({ number }: { number: number }) {
  const issue = startQuery().issue({ number });
  return issue && <article><h1>{issue.title}</h1><Later pending="…" fallback={(error, retry) => <button onClick={retry}>again</button>}><Timeline issue={issue} /></Later></article>;
}
`;

let root: string;
let config: ResolvedConfig;
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-big-schema-')));
  // Where a start keeps its record of what it generated (node_modules/.cache/tactiql).
  mkdirSync(join(root, 'node_modules'));
  // The runtime, which a feed's pages read their types from.
  mkdirSync(join(root, 'node_modules', '@tactiql'));
  symlinkSync(join(import.meta.dirname, '..', '..', 'runtime'), join(root, 'node_modules', '@tactiql', 'runtime'));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'schema.graphql'), schema.sdl);
  writeFileSync(
    join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'es2023',
        module: 'esnext',
        moduleResolution: 'bundler',
        jsx: 'preserve',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: [],
      },
      include: ['src'],
    }),
  );
  writeFileSync(join(root, 'src', 'shapes.ts'), SHAPES);
  writeFileSync(join(root, 'src', 'routes.tsx'), ROUTES);
  config = resolveConfig({ root, schema: 'schema.graphql', backend: 'typescript' });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The work counted while `run` runs. */
async function counted<T>(
  run: () => T | Promise<T>,
): Promise<{ result: T; schemaBuilds: number; generations: number }> {
  const before = { ...codegenWork };
  const result = await run();
  return {
    result,
    schemaBuilds: codegenWork.schemaBuilds - before.schemaBuilds,
    generations: codegenWork.generations - before.generations,
  };
}

describe('a schema of GitHub’s size', () => {
  it('has GitHub’s number of types', () => {
    expect(schema.types).toBeGreaterThan(1500);
  });

  it('generates the module again after a change to any module that writes it, whatever folder that is in', () => {
    // A start compares the text of these modules with its last one's: one that is missing here would leave an old file on disk.
    const src = join(import.meta.dirname, '..', 'src');
    const modules = [...codegenModules().keys()].map((file) => relative(src, file).replaceAll('\\', '/'));
    expect(modules[0]).toBe('schema/codegen.ts');
    expect(modules).toEqual(
      expect.arrayContaining([
        'schema/companions.ts',
        'schema/directives.ts',
        'analysis/optimistic.ts',
        'diagnostics/registry-1000.ts',
        'shared/nearest-names.ts',
        'shared/source-text.ts',
      ]),
    );
  });

  it(
    'a start builds the schema once and generates the module only when what it is made from, or the file, changed; a check does neither',
    async () => {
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

      // A module edited by hand is generated again at the next start, and `tactiql codegen --check` always compares in full.
      const written = readFileSync(config.output, 'utf8');
      appendFileSync(config.output, '\nexport const edited = 1;\n');
      expect(staleGeneratedFiles(config)).toEqual([config.output]);
      const edited = await counted(() => Compiler.create(config));
      expect([edited.schemaBuilds, edited.generations]).toEqual([1, 1]);
      expect(readFileSync(config.output, 'utf8')).toBe(written);
      edited.result.close();

      // Another schema is another module. Writing its record drops the record of a module that is gone.
      const records = join(root, 'node_modules', '.cache', 'tactiql');
      writeFileSync(
        join(records, 'gone.json'),
        JSON.stringify({ inputs: 'x', files: { [join(root, 'gone', 'graphql.ts')]: 'x' } }),
      );
      appendFileSync(join(root, 'schema.graphql'), '\ntype Extra {\n  name: String\n}\n');
      const changed = await counted(() => Compiler.create(config));
      expect([changed.schemaBuilds, changed.generations]).toEqual([1, 1]);
      expect(readFileSync(config.output, 'utf8')).toContain('export type Extra = {');
      expect(readdirSync(records)).toHaveLength(1);
      expect(existsSync(join(records, 'gone.json'))).toBe(false);
      changed.result.close();
      writeFileSync(join(root, 'schema.graphql'), schema.sdl);
    },
    compileLimit(8),
  );

  it(
    "the document and artifact of an operation at an abstract position, and the module's lists of types, stay within their budget",
    async () => {
      const compiler = await Compiler.create(config);
      try {
        const declared = declarationsIn(compiler.transform(join(root, 'src', 'shapes.ts'))!.code ?? '');
        const artifacts = measured(declared);
        expect(Object.keys(artifacts).sort()).toEqual(
          [
            `shapes_act_${schema.mutation}Mutation`,
            'shapes_nodeTitleQuery',
            'shapes_timelineActorsQuery',
            'shapes_timelineQuery',
          ].sort(),
        );
        // Bytes today, a ceiling: they may only go down.
        const over = Object.entries(BUDGET).flatMap(([name, budget]) => {
          const measured =
            artifacts[name === 'mutation' ? `shapes_act_${schema.mutation}Mutation` : `shapes_${name}Query`]!;
          return (['artifact', 'document'] as const)
            .filter((part) => measured[part] > budget[part])
            .map((part) => `${name} ${part}: ${measured[part]} B, budget ${budget[part]} B`);
        });
        const lists = declared.get('$tactiqlTypes')?.length ?? 0;
        if (lists > LISTS_BUDGET) over.push(`lists: ${lists} B, budget ${LISTS_BUDGET} B`);

        // A route's pages and a part's retry are in the artifact of the query that holds them.
        const routes = declarationsIn(compiler.transform(join(root, 'src', 'routes.tsx'))!.code ?? '');
        const held = measured(routes);
        expect(Object.keys(held).sort()).toEqual([
          'routes_BoardItems_feedPagesQuery',
          'routes_BoardPageQuery',
          'routes_IssuePageQuery',
        ]);
        for (const [name, budget] of Object.entries(ROUTES_BUDGET)) {
          const bytes =
            name === 'lists' ? (routes.get('$tactiqlTypes')?.length ?? 0) : held[`routes_${name}Query`]!.artifact;
          if (bytes > budget) over.push(`${name}: ${bytes} B, budget ${budget} B`);
        }
        expect(over).toEqual([]);
      } finally {
        compiler.close();
      }
    },
    compileLimit(8),
  );
});

/**
 * Each artifact's bytes: its declaration, compact or not, with what it holds (a route's pages,
 * written compact inside it, `"pages":$tactiqlArtifact(...)`, is counted where it is written);
 * and its document's, the first object's own `document` (none for a feed whose pages are routes).
 */
function measured(declared: Map<string, string>): Record<string, { artifact: number; document: number }> {
  return Object.fromEntries(
    [...declared]
      .filter(([name]) => name.startsWith('$tactiql_'))
      .map(([name, text]) => {
        const object = text.slice(text.indexOf('{'));
        const document = topLevel(object.slice(0, closing(object) + 1), 'document');
        return [
          name.slice('$tactiql_'.length),
          { artifact: text.length, document: typeof document === 'string' ? document.length : 0 },
        ];
      }),
  );
}

/**
 * The value of a key of the object `text` holds, read without parsing the object: a value can be
 * code, not JSON (a compact artifact inside it is a call), so each other value is skipped whole.
 */
function topLevel(text: string, key: string): unknown {
  let at = 1;
  while (at < text.length - 1) {
    if (text[at] === ',') at++;
    const name = closingString(text, at);
    const own = JSON.parse(text.slice(at, name + 1)) as string;
    const start = name + 2;
    // A string, a number or literal, or an object, list or call (to its closing parenthesis).
    let end: number;
    if (text[start] === '"') end = closingString(text, start);
    else {
      const open = text.slice(start).search(/[{[(,}]/);
      end =
        open < 0 || ',}'.includes(text[start + open]!)
          ? start + Math.max(open, 0) - 1
          : start + open + closing(text.slice(start + open));
    }
    if (own === key) return JSON.parse(text.slice(start, end + 1));
    at = end + 1;
  }
  return undefined;
}

/** The closing quote of the JSON string that starts at `start`. */
function closingString(text: string, start: number): number {
  for (let end = start + 1; end < text.length; end++) {
    if (text[end] === '\\') end++;
    else if (text[end] === '"') return end;
  }
  return text.length - 1;
}

/** The end of the object, array or call that starts `text`: the index of its closing character. */
function closing(text: string): number {
  let depth = 0;
  let quoted = false;
  for (let end = 0; end < text.length; end++) {
    const char = text[end]!;
    if (quoted) {
      if (char === '\\') end++;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if ('{[('.includes(char)) depth++;
    else if ('}])'.includes(char) && --depth === 0) return end;
  }
  return text.length - 1;
}

/** Each declaration compiled code adds (artifacts, compact or not, and the module's lists of types), by name, as its text. */
function declarationsIn(code: string): Map<string, string> {
  return new Map(
    [...code.matchAll(/const (\$tactiql\w*) = /g)].map((match) => {
      const start = match.index + match[0].length;
      const value = code.slice(start);
      // A compact artifact is a call: its value ends where the call's parentheses close.
      const open = value.search(/[{[(]/);
      return [match[1]!, code.slice(match.index, start + open + closing(value.slice(open)) + 1)] as const;
    }),
  );
}

/**
 * Bytes as compiled today, as ceilings. The Node position read by `__typename` selects
 * `__typename id` once for every Node type (its document wrote them again for each of the 300
 * types: 19,618 B, 154 B now; the artifact 21,127 B, 449 B). The union selects
 * the key of every member it can be, `... on Node { __typename id }`, once for all 40. The
 * artifacts are compact: each entry once for the types that share it, the names of the types in
 * the module's lists, and in `nullable` each shape of an interface's members once for the members
 * that share it (`timelineActors`: 26,047 B as it is, 732 B by type, 346 B with the members'
 * shapes grouped too). Its document selects `actor` in each of the 40 types: no interface they
 * share has the field. An `open` link names the response key it is at, where the run time looks
 * for it null: `issue_372d95d0` once on the root (15 B in each artifact under `issue`), `actor`
 * once for the 40 types that hold it (240 B when each wrote it). The mutation selects what the other queries read on the types it returns,
 * `actor { login }` included.
 */
const BUDGET: Record<'nodeTitle' | 'timeline' | 'timelineActors' | 'mutation', { artifact: number; document: number }> =
  {
    nodeTitle: { artifact: 449, document: 154 },
    timeline: { artifact: 777, document: 299 },
    timelineActors: { artifact: 11576, document: 9582 },
    mutation: { artifact: 1602, document: 1019 },
  };

/** The module's lists of types (`$tactiqlTypes`), which its compact artifacts point at. */
const LISTS_BUDGET = 8447;

/**
 * The artifacts that hold a route's pages and a part's retry, and their module's lists. The
 * route's pages artifact names the union's 40 types in `typenames`, `open`, `nullable` and
 * `keys`, and is written compact on its own, inside the artifact that holds it (7,961 B when it
 * was written as it is). A part's retry holds its operation's name, id and document, and no field by type.
 * The issue's `open` link names its key on the root, as in `timeline`.
 */
const ROUTES_BUDGET: Record<'BoardPage' | 'IssuePage' | 'lists', number> = {
  BoardPage: 2006,
  IssuePage: 1709,
  lists: 928,
};
