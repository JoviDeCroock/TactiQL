/**
 * Values written whole in an optimistic value (GitHub's reactions): a list of objects without
 * key fields under an object with them (`reactionGroups`), and a field with arguments
 * (`reactors(first: 0)`). Checked against what the project's queries read there, per type the
 * holder can be (TACTIQL1370): a missing field, one value for a field read with several sets of
 * arguments (the message names each read). Query data that does not select a field is the
 * 'data' recipe's, in recipes.test.ts. An object read with arguments (a connection) is patched
 * per set of them instead: what it does not write stays. With
 * `refetch: false`, a read with a variable argument keeps the written value (TACTIQL1371). A
 * component serving two types writes `__typename: subject.__typename`; a `string` is TACTIQL1072.
 * Each case sets the project's files (one compiler per backend, checked again incrementally): a
 * read anywhere in it changes what a value needs.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName } from '../src/checker/backend.ts';
import { Compiler, resolveConfig, type Diagnostic } from '../src/index.ts';

/**
 * The runtime's sources by `paths`, as a monorepo app compiles it: the runtime as edited, not as last built. They are
 * its published files, the package's code and not the project's (`isOwnPackagePath`), so a check analyses none of them.
 */
const runtime = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'runtime', 'src');

const SDL = `
interface Reactable { id: ID! reactionGroups: [ReactionGroup!] }
enum ReactionContent { THUMBS_UP HEART }
type ReactionGroup { content: ReactionContent! viewerHasReacted: Boolean! reactors(first: Int): ReactorConnection! }
type ReactorConnection { totalCount: Int! }
type Issue implements Reactable { id: ID! title: String! reactionGroups: [ReactionGroup!] comments: [IssueComment!]! timeline(first: Int): TimelineConnection! }
type TimelineConnection { totalCount: Int! nodes: [IssueComment!]! }
type IssueComment implements Reactable { id: ID! body: String! reactionGroups: [ReactionGroup!] }
input ReactionInput { subjectId: ID! content: ReactionContent! }
type ReactionPayload { subject: Reactable }
type Query { issue(id: ID!): Issue }
type Mutation { addReaction(input: ReactionInput!): ReactionPayload }
`;

const JSX = `declare namespace JSX {
  interface IntrinsicElements { [name: string]: any }
  interface Element {}
  interface ElementChildrenAttribute { children: {} }
}
`;

/** The page: the issue's bar and each comment's. */
const page = `import { startQuery } from './graphql';
import { Bar } from './Bar';

export function Page({ id, size }: { id: string; size: number }) {
  const issue = startQuery().issue({ id });
  if (!issue) return null;
  void size;
  return <div><Bar subject={issue} size={size} />{issue.comments.map((comment) => <Bar key={comment.id} subject={comment} size={size} />)}</div>;
}
`;

/**
 * The bar: reads each group's content, whether the viewer reacted and `reactors(first: 0)`, plus
 * `also`; its toggle writes `groups` as the subject's reactionGroups, with `typename` and `options`.
 */
const bar = ({
  groups,
  also = '',
  typename = 'subject.__typename',
  options = '',
}: {
  groups: string;
  also?: string;
  typename?: string;
  options?: string;
}) => `import { startMutation, type Reactable, type ReactionContent } from './graphql';

export function Bar({ subject, size }: { subject: Reactable; size: number }) {
  const mutation = startMutation();
  const groups = subject.reactionGroups ?? [];
  const toggle = (content: ReactionContent) =>
    mutation.addReaction({ input: { subjectId: subject.id, content } }, {
      optimistic: { subject: { __typename: ${typename}, id: subject.id, reactionGroups: ${groups} } }${options},
    });
  void size;
  return <p>{groups.map((g) => <button key={g.content} onClick={() => toggle(g.content)}>{g.content} {g.reactors({ first: 0 }).totalCount}{g.viewerHasReacted ? '*' : ''}{${also || "''"}}</button>)}</p>;
}
`;

const complete =
  'groups.map((g) => ({ content: g.content, viewerHasReacted: true, reactors: { totalCount: g.reactors({ first: 0 }).totalCount + 1 } }))';

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/**
 * One compiler per backend, created in the describe's hook (its limit is the cold compile's, about a second alone), on a project whose files
 * each case sets: `check` writes the files a case has, removes the others, and checks again incrementally.
 */
async function open(backend: BackendName) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-optimistic-reactions-')));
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
        paths: { '@tactiql/runtime': [join(runtime, 'index.ts')], '@tactiql/runtime/*': [join(runtime, '*.ts')] },
      },
      include: ['src'],
    }),
  );
  const at = (name: string) => join(root, 'src', name);
  const present = new Map<string, string>([
    ['react.d.ts', JSX],
    ['Page.tsx', page],
  ]);
  for (const [name, text] of present) writeFileSync(at(name), text);
  const config = resolveConfig({ root, schema: 'schema.graphql', backend, keys: { ReactionGroup: null } });
  const compiler = await Compiler.create(config);
  compiler.writeSchemaModule();
  compiler.update({ created: [config.output] });
  compiler.check();
  const check = (files: Record<string, string>): { diagnostics: Diagnostic[]; documents: string[] } => {
    const wanted = new Map<string, string>([['react.d.ts', JSX], ['Page.tsx', page], ...Object.entries(files)]);
    const changed: string[] = [];
    const created: string[] = [];
    const deleted: string[] = [];
    for (const name of [...present.keys()]) {
      if (wanted.has(name)) continue;
      rmSync(at(name));
      present.delete(name);
      deleted.push(at(name));
    }
    for (const [name, text] of wanted) {
      if (present.get(name) === text) continue;
      (present.has(name) ? changed : created).push(at(name));
      writeFileSync(at(name), text);
      present.set(name, text);
    }
    compiler.update({ changed, created, deleted });
    const result = compiler.check();
    return { diagnostics: result.diagnostics, documents: result.operations.map((operation) => operation.document) };
  };
  return { check, close: () => compiler.close() };
}

const show = (diagnostics: readonly Diagnostic[]) =>
  diagnostics.map((diagnostic) => `${diagnostic.code}[${diagnostic.recipe ?? ''}] ${diagnostic.message}`);

describe.each<BackendName>(['typescript', 'tsrs'])('values written whole in an optimistic value, on %s', (backend) => {
  let project: Awaited<ReturnType<typeof open>>;
  beforeAll(async () => {
    project = await open(backend);
  }, compileLimit(1));
  afterAll(() => project.close());
  const check = (_backend: BackendName, files: Record<string, string>) => project.check(files);
  it(
    'takes a complete list for both types the subject can be, and selects reactors(first: 0) as the queries read it',
    async () => {
      const { diagnostics, documents } = await check(backend, { 'Bar.tsx': bar({ groups: complete }) });
      expect(show(diagnostics)).toEqual([]);
      const mutation = documents.find((document) => document.startsWith('mutation'))!;
      expect(mutation).toMatch(
        /reactionGroups \{\s+__typename\s+content\s+reactors_468f3050: reactors\(first: 0\) \{\s+__typename\s+totalCount\s+\}\s+viewerHasReacted/,
      );
    },
    compileLimit(1),
  );

  it(
    'names a field a query reads that an object of the value lacks, and the component that reads it',
    async () => {
      const groups = 'groups.map((g) => ({ content: g.content, reactors: { totalCount: 1 } }))';
      const { diagnostics } = await check(backend, { 'Bar.tsx': bar({ groups }) });
      const found = diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1370');
      expect(found.map((diagnostic) => diagnostic.recipe)).toContain('fill');
      expect(show(found).join('\n')).toMatch(/viewerHasReacted/);
      expect(show(found).join('\n')).toMatch(/Bar/);
    },
    compileLimit(1),
  );

  it(
    'needs nothing for a type no query reads the list on',
    async () => {
      // Only the comment's bar reads viewerHasReacted: a value written for an Issue need not have it.
      const issueBar = `import { startMutation, type Issue } from './graphql';
export function IssueBar({ issue }: { issue: Issue }) {
  const mutation = startMutation();
  const groups = issue.reactionGroups ?? [];
  const toggle = () => mutation.addReaction({ input: { subjectId: issue.id, content: 'HEART' } }, {
    optimistic: { subject: { __typename: 'Issue', id: issue.id, reactionGroups: groups.map((g) => ({ content: g.content })) } },
  });
  return <p onClick={toggle}>{groups.map((g) => g.content).join(' ')}</p>;
}
`;
      const commentBar = `import type { IssueComment } from './graphql';
export function CommentBar({ comment }: { comment: IssueComment }) {
  return <p>{(comment.reactionGroups ?? []).map((g) => \`\${g.content}\${g.viewerHasReacted ? '*' : ''}\`).join(' ')}</p>;
}
`;
      const both = `import { startQuery } from './graphql';
import { IssueBar } from './IssueBar';
import { CommentBar } from './CommentBar';
export function Page({ id }: { id: string }) {
  const issue = startQuery().issue({ id });
  if (!issue) return null;
  return <div><IssueBar issue={issue} />{issue.comments.map((comment) => <CommentBar key={comment.id} comment={comment} />)}</div>;
}
`;
      const { diagnostics } = await check(backend, {
        'Page.tsx': both,
        'IssueBar.tsx': issueBar,
        'CommentBar.tsx': commentBar,
      });
      expect(show(diagnostics)).toEqual([]);
    },
    compileLimit(1),
  );

  it(
    'asks for a function of the arguments once the project reads the field with two sets, naming each read',
    async () => {
      const { diagnostics } = await check(backend, {
        'Bar.tsx': bar({ groups: complete, also: "' / ' + g.reactors({ first: 10 }).totalCount" }),
      });
      const found = diagnostics.filter(
        (diagnostic) => diagnostic.code === 'TACTIQL1370' && diagnostic.recipe === 'function',
      );
      expect(found.length, show(diagnostics).join('\n')).toBe(1);
      expect(found[0]!.message).toMatch(/2 sets of arguments: \(first: 0\) in .*; \(first: 10\) in /);
      expect(found[0]!.related?.map((related) => related.message)).toEqual([
        'reactors(first: 0) is read here',
        'reactors(first: 10) is read here',
      ]);
      // The function form, and the same value for every set.
      const each =
        'groups.map((g) => ({ content: g.content, viewerHasReacted: true, reactors: (args) => ({ totalCount: args.first === 0 ? 1 : 2 }) }))';
      expect(
        show(
          (
            await check(backend, {
              'Bar.tsx': bar({ groups: each, also: "' / ' + g.reactors({ first: 10 }).totalCount" }),
            })
          ).diagnostics,
        ),
      ).toEqual([]);
      const same =
        'groups.map((g) => ({ content: g.content, viewerHasReacted: true, reactors: () => ({ totalCount: 1 }) }))';
      expect(
        show(
          (
            await check(backend, {
              'Bar.tsx': bar({ groups: same, also: "' / ' + g.reactors({ first: 10 }).totalCount" }),
            })
          ).diagnostics,
        ),
      ).toEqual([]);
    },
    compileLimit(1),
  );

  it(
    'warns that a read with a variable argument keeps the written value with refetch: false, and says nothing without it',
    async () => {
      const same =
        'groups.map((g) => ({ content: g.content, viewerHasReacted: true, reactors: () => ({ totalCount: 1 }) }))';
      const also = "' / ' + g.reactors({ first: size }).totalCount";
      const kept = await check(backend, { 'Bar.tsx': bar({ groups: same, also, options: ', refetch: false' }) });
      expect(kept.diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.severity}`)).toEqual([
        'TACTIQL1371 warning',
      ]);
      expect(kept.diagnostics[0]!.message).toMatch(/reads reactors\(first: size\)/);
      expect(show((await check(backend, { 'Bar.tsx': bar({ groups: same, also }) })).diagnostics)).toEqual([]);
    },
    compileLimit(1),
  );

  it(
    'patches a connection read with arguments once per set where a query reads its nodes, and refuses its nodes written (TACTIQL1074)',
    async () => {
      const timeline = (written: string) => `import { startMutation, type Issue } from './graphql';
export function Timeline({ issue }: { issue: Issue }) {
  const mutation = startMutation();
  const clear = () => mutation.addReaction({ input: { subjectId: issue.id, content: 'HEART' } }, {
    optimistic: { subject: { __typename: 'Issue', id: issue.id, timeline: ${written} } },
  });
  return <p onClick={clear}>{issue.timeline({ first: 5 }).totalCount} {issue.timeline({ first: 5 }).nodes.map((comment) => comment.body).join(', ')}</p>;
}
`;
      const both = `import { startQuery } from './graphql';
import { Timeline } from './Timeline';
export function Page({ id }: { id: string }) {
  const issue = startQuery().issue({ id });
  return issue ? <Timeline issue={issue} /> : null;
}
`;
      // The count is patched under the response key the page reads it with; the nodes stay as the page has them.
      const counted = await check(backend, {
        'Page.tsx': both,
        'Timeline.tsx': timeline('{ totalCount: issue.timeline({ first: 5 }).totalCount + 1 }'),
      });
      expect(show(counted.diagnostics)).toEqual([]);
      const mutation = counted.documents.find((document) => document.startsWith('mutation'))!;
      expect(mutation).toMatch(/timeline_[0-9a-f]{8}: timeline\(first: 5\) \{\s+__typename\s+totalCount\s+\}/);
      expect(mutation).not.toMatch(/nodes/);
      const { diagnostics } = await check(backend, {
        'Page.tsx': both,
        'Timeline.tsx': timeline('{ totalCount: 0, nodes: [] }'),
      });
      expect(
        diagnostics.map((diagnostic) => `${diagnostic.code}[${diagnostic.recipe}]`),
        show(diagnostics).join('\n'),
      ).toEqual(['TACTIQL1074[field]']);
      expect(diagnostics[0]!.message).toMatch(
        /"nodes" of TimelineConnection .* returns IssueComment, which has key fields/,
      );
    },
    compileLimit(1),
  );

  it(
    'takes subject.__typename, and reports a __typename typed string',
    async () => {
      const { diagnostics } = await check(backend, {
        'Bar.tsx': bar({ groups: complete, typename: 'String(subject.__typename)' }),
      });
      expect(diagnostics.map((diagnostic) => `${diagnostic.code}[${diagnostic.recipe}]`)).toEqual([
        'TACTIQL1072[literal]',
      ]);
      expect(diagnostics[0]!.message).toMatch(/subject\.__typename/);
    },
    compileLimit(1),
  );
});
