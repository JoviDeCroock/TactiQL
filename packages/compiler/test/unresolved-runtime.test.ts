/**
 * The generated schema module types what startQuery() and the other entries return with
 * types it imports from @tactiql/runtime. Where those imports do not resolve (the package is
 * not installed where the module can find it), what the entries return is any and the compiler cannot follow the reads of it: a feed's
 * items, say, would be missing from the query. That is an error (TACTIQL1353), in each module
 * that imports an entry, and nothing where the runtime resolves.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BackendName } from '../src/checker/backend.ts';
import { BuildSession, Compiler, resolveConfig, type Diagnostic, type LinkedOperation } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const SDL = `
type Query { team: Team! }
type Team { id: ID! members(skip: Int): MemberPage! todos(skip: Int): TodoPage! }
type MemberPage { items: [User!]! total: Int! }
type User { id: ID! name: String! }
type TodoPage { nodes: [Todo!]! total: Int! }
type Todo { id: ID! text: String! done: Boolean! }
`;

const FILES: Record<string, string> = {
  'react.d.ts': `declare namespace JSX {
  interface IntrinsicElements { [name: string]: any }
  interface Element {}
  interface ElementChildrenAttribute { children: {} }
}
`,
  'Members.tsx': `import { startPages, startQuery } from './graphql';

export function Members() {
  const query = startQuery();
  const feed = startPages(query.team, (team, skip = 0) => team.members({ skip }), (page, skip) => (skip + 5 < page.total ? skip + 5 : undefined));
  return <ul>{feed.pages.flatMap((page) => page.items).map((user) => <li key={user.id}>{user.name}</li>)}</ul>;
}
`,
  // Four feeds in a .ts module, outside the JSX: with the runtime missing, their rows (page.nodes,
  // todo.text) would be selected in neither the pages operation nor the query.
  'Feeds.ts': `import { startPages, startQuery } from './graphql';

export function useOpenTexts() {
  const feed = startPages(startQuery().team, (team, skip = 0) => team.todos({ skip }), (page, skip) => (skip + 5 < page.total ? skip + 5 : undefined));
  return feed.pages.flatMap((page) => page.nodes).filter((todo) => !todo.done).map((todo) => todo.text);
}

export function useAllTexts() {
  const feed = startPages(startQuery().team, (team, skip = 0) => team.todos({ skip }), (page, skip) => (skip + 10 < page.total ? skip + 10 : undefined));
  return feed.pages.flatMap((page) => page.nodes.map((todo) => todo.text));
}

export function useTodoIds() {
  const feed = startPages(startQuery().team, (team, skip = 0) => team.todos({ skip }), (page, skip) => (skip + 20 < page.total ? skip + 20 : undefined));
  return feed.pages.flatMap((page) => page.nodes).map((todo) => \`\${todo.id}: \${todo.text}\`);
}

export function useMemberNames() {
  const feed = startPages(startQuery().team, (team, skip = 0) => team.members({ skip }), (page, skip) => (skip + 5 < page.total ? skip + 5 : undefined));
  return feed.pages.flatMap((page) => page.items).map((user) => user.name);
}
`,
  // Types alone: no entry, nothing to say.
  'Row.tsx': `import type { User } from './graphql';

export function Row({ user }: { user: User }) {
  return <li>{user.name}</li>;
}
`,
};

/** How the project finds @tactiql/runtime: declared (the stub the other compiler tests use), or not at all. */
type Runtime = 'declared' | 'missing';

describe.each<BackendName>(['typescript', 'tsrs'])(
  'a generated module whose runtime does not resolve, on %s',
  (backend) => {
    const roots: string[] = [];
    const compilers: Compiler[] = [];
    const results = new Map<Runtime, { diagnostics: Diagnostic[]; operations: readonly LinkedOperation[] }>();
    beforeAll(async () => {
      for (const kind of ['declared', 'missing'] as const) {
        const root = realpathSync(mkdtempSync(join(tmpdir(), `tactiql-unresolved-${kind}-`)));
        roots.push(root);
        mkdirSync(join(root, 'src'));
        writeFileSync(join(root, 'schema.graphql'), SDL);
        writeFileSync(
          join(root, 'tsconfig.json'),
          JSON.stringify({
            compilerOptions: {
              target: 'es2023',
              module: 'esnext',
              jsx: 'preserve',
              moduleResolution: 'bundler',
              strict: true,
              noEmit: true,
              skipLibCheck: true,
              types: [],
            },
            include: ['src'],
          }),
        );
        if (kind === 'declared') copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
        for (const [name, text] of Object.entries(FILES)) writeFileSync(join(root, 'src', name), text);
        const config = resolveConfig({ root, schema: 'schema.graphql', backend });
        const compiler = await Compiler.create(config);
        compilers.push(compiler);
        const result = compiler.check();
        results.set(kind, { diagnostics: result.diagnostics, operations: result.operations });
      }
    });
    afterAll(() => {
      for (const compiler of compilers) compiler.close();
      for (const root of roots) rmSync(root, { recursive: true, force: true });
    });

    const errors = (kind: Runtime) =>
      results
        .get(kind)!
        .diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1353')
        .map(
          (diagnostic) =>
            `${diagnostic.file.split('/').pop()}:${diagnostic.line}:${diagnostic.column} ${diagnostic.message}`,
        );

    it('says nothing where the runtime resolves, and the feed selects what its items read', () => {
      expect(errors('declared')).toEqual([]);
      expect(
        results.get('declared')!.operations.find((operation) => operation.name === 'MembersQuery')!.document,
      ).toMatch(/items \{[^}]*\bname\b/);
    });

    it('selects each row a feed in a .ts module reads, where the runtime resolves', () => {
      const feeds = results.get('declared')!.operations.filter((operation) => operation.file.endsWith('Feeds.ts'));
      const todos = feeds.filter((operation) => /\btodos\b/.test(operation.document));
      expect(todos.length).toBeGreaterThanOrEqual(3);
      for (const operation of todos) expect(operation.document).toMatch(/nodes \{[^}]*\btext\b/);
      expect(
        feeds.filter((operation) => /\bmembers\b/.test(operation.document)).map((operation) => operation.document),
      ).toEqual(expect.arrayContaining([expect.stringMatching(/items \{[^}]*\bname\b/)]));
    });

    it('is an error at the .ts module of four feeds whose runtime does not resolve, as their rows cannot be followed there', () => {
      const missing = results.get('missing')!;
      expect(
        missing.diagnostics
          .filter((diagnostic) => diagnostic.code === 'TACTIQL1353' && diagnostic.file.endsWith('Feeds.ts'))
          .map((diagnostic) => diagnostic.severity),
      ).toEqual(['error']);
      // The documents the compiler would write there lack the rows: the error is what says so.
      const short = missing.operations.filter(
        (operation) =>
          operation.file.endsWith('Feeds.ts') &&
          /\btodos\b/.test(operation.document) &&
          !/nodes \{[^}]*\btext\b/.test(operation.document),
      );
      if (short.length > 0) expect(errors('missing').some((error) => error.startsWith('Feeds.ts:'))).toBe(true);
    });

    it('names the runtime import that does not resolve, at each import of an entry', () => {
      expect([...errors('missing')].sort()).toEqual([
        expect.stringMatching(
          /^Feeds\.ts:1:40 \w+\(\) comes from "\.\/graphql", the generated schema module, which imports its types from "@tactiql\/runtime\/react", and that does not resolve from there: .* Install @tactiql\/runtime where the generated module can resolve it/,
        ),
        expect.stringMatching(
          /^Members\.tsx:1:40 startQuery\(\) comes from "\.\/graphql", the generated schema module, which imports its types from "@tactiql\/runtime\/react", and that does not resolve from there: .* Install @tactiql\/runtime where the generated module can resolve it/,
        ),
      ]);
    });

    it("comes and goes in a dev session as the generated module's runtime import does", async () => {
      const root = roots[0]!;
      const members = join(root, 'src', 'Members.tsx');
      const session = new BuildSession({ config: { root, schema: 'schema.graphql', backend } });
      try {
        await session.start(root, { serve: true, production: false });
        const output = session.compiler!.config.output;
        const text = readFileSync(output, 'utf8');
        const codes = () =>
          (session.transform(members, readFileSync(members, 'utf8'))?.diagnostics ?? []).map(
            (diagnostic) => diagnostic.code,
          );
        expect(codes()).toEqual([]);
        // The generated module is in each importing module's closure: an edit of it compiles them again.
        writeFileSync(
          output,
          text.replace(/^(import type \{[^}]*\} from )"@tactiql\/runtime\/react";/m, '$1"@tactiql/runtime/gone";'),
        );
        expect(session.changed([{ file: output, event: 'update' }])).toContain(members);
        expect(codes()).toEqual(['TACTIQL1353']);
        writeFileSync(output, text);
        expect(session.changed([{ file: output, event: 'update' }])).toContain(members);
        expect(codes()).toEqual([]);
      } finally {
        session.close();
      }
    });
  },
);
