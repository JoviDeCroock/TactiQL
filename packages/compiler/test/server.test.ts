/**
 * React Server Components (`serverComponents: true`, the Next.js app router): what server
 * components read of the data they await, and pass on as props across the `'use client'`
 * boundary, is selected in the definition's operation; hooks in server modules are errors.
 * The fixture is an app directory: `app/todos/page.tsx` is a route nothing imports.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rsc');
const file = (name: string) => join(root, 'src', name);

describe.each<BackendName>(['typescript', 'tsrs'])('server components on %s', (backend) => {
  let compiler: Compiler;
  let plain: Compiler;

  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false, serverComponents: true }),
    );
    plain = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }));
  });
  afterAll(() => {
    compiler.close();
    plain.close();
  });

  const documentOf = (name: string) =>
    compiler.check().operations.find((operation) => operation.name === name)!.document;

  it('selects what server and client components read of awaited data, across the use client boundary', () => {
    // page.tsx awaits `todoById` and passes it to TodoCard (a server component), which passes it
    // to Status ('use client'); an async child under Suspense awaits it again and reads `tags`.
    expect(documentOf('queries_todoByIdQuery')).toMatchInlineSnapshot(`
      "query queries_todoByIdQuery($id: ID!) {
        todo_ddac779b: todo(id: $id) {
          __typename
          tags
          ...TodoCard_todo
        }
      }

      fragment Badge_todo on Todo {
        __typename
        text
      }

      fragment Status_todo on Todo {
        __typename
        author {
          __typename
          name
        }
        done
      }

      fragment TodoCard_todo on Todo {
        __typename
        text
        ...Badge_todo
        ...Status_todo
      }
      "
    `);
    // Promise.all of two fetches, with the argument read from the awaited params.
    expect(documentOf('queries_viewerQuery')).toMatchInlineSnapshot(`
      "query queries_viewerQuery {
        viewer {
          __typename
          name
        }
      }
      "
    `);
    // A client component's startQuery(definition, arg): what it reads is in the definition.
    expect(documentOf('queries_commentsOfQuery')).toContain(
      'comments_6b375b7f: comments(first: 5) {\n      __typename\n      body\n      id',
    );
  });

  it('passes a site keys of its own across the use client boundary, as a plain object', () => {
    // A server component renders one client component twice on one user with two sizes.
    expect(documentOf('avatars_page_profileQuery')).toMatch(
      /avatar_8958ccf1: avatar\(size: 24\)[\s\S]*(avatar_[0-9a-f]{8}): avatar\(size: 96\)/,
    );
    const own = /(avatar_[0-9a-f]{8}): avatar\(size: 96\)/.exec(documentOf('avatars_page_profileQuery'))![1];
    const page = compiler.transform(file('app/avatars/page.tsx'))!;
    expect(page.diagnostics).toEqual([]);
    expect(page.code).toContain(
      `<Avatar user={me} size={24} /><Avatar user={me} size={96} $tactiql={{"avatar_8958ccf1":"${own}"}} />`,
    );
    // The client component takes the prop next to the snapshot it is handed, and reads its key through it.
    const avatar = compiler.transform(file('app/avatars/Avatar.tsx'), undefined, { verify: true })!;
    expect(avatar.diagnostics).toEqual([]);
    expect(avatar.code).toContain('export function Avatar({ user, size, $tactiql: $tactiqlKeys }');
    expect(avatar.code).toContain('user = $tactiqlSnapshot(user, "Avatar_user");');
    expect(avatar.code).toContain('$tactiqlKeys?.avatar_8958ccf1 ?? "avatar_8958ccf1"');
  });

  it('follows a promise a server component started and did not await: use(promise), await, .then()', () => {
    expect(documentOf('queries_promisedQuery')).toMatchInlineSnapshot(`
      "query queries_promisedQuery {
        todo_8e6319af: todo(id: "streamed") {
          __typename
          author {
            __typename
            ...Lost_Mapped_author
          }
          ...Reader_todo
          ...promise_page_Later_todo
          ...promise_page_Then_todo
        }
      }

      fragment Lost_Mapped_author on User {
        __typename
        name
      }

      fragment Reader_todo on Todo {
        __typename
        author {
          __typename
          name
        }
        text
      }

      fragment promise_page_Later_todo on Todo {
        __typename
        tags
      }

      fragment promise_page_Then_todo on Todo {
        __typename
        done
      }
      "
    `);
    // A promise kept where the compiler cannot follow it: the error says use() waits for it.
    const lost = compiler.check().diagnostics.filter((diagnostic) => diagnostic.file.includes('/app/promise/'));
    expect(lost.map((diagnostic) => `${diagnostic.code} ${diagnostic.line}:${diagnostic.column}`)).toEqual([
      'TACTIQL1001 10:14',
      'TACTIQL1001 9:21',
    ]);
    expect(lost[0]!.message).toContain(
      'use() waits for the promise "waiting.get(id)!", and the compiler cannot follow where it is made',
    );
  });

  it('names the fragments of Next.js route files by their path: two page.tsx with a Page that fetches one definition', () => {
    // Before, both were page_Page_todoById: two fragments of one name in one query (TACTIQL2001).
    const diagnostics = compiler.check().diagnostics;
    expect(
      diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL2001' || diagnostic.file.includes('/app/routes/')),
    ).toEqual([]);
  });

  it("reports a client flagged as the visitor's (clientComponentsAsVisitor) made where no visitor is known, and no TACTIQL1186 for shared: true", () => {
    const found = compiler.check().diagnostics.filter((diagnostic) => diagnostic.file.includes('/app/visitor/'));
    const [top, service] = [...found].sort((a, b) => a.line - b.line);
    expect(top!.message).toContain('made once, when the server loads this module, for every request');
    expect(service!.message).toContain(
      'the function that makes it neither reads cookies() or headers() nor takes a request',
    );
    expect(service!.message).toContain("An api with the server's own token never has the flag.");
    // Without serverComponents, nothing (as TACTIQL1185 and 1186).
    expect(plain.check().diagnostics.filter((diagnostic) => diagnostic.file.includes('/app/visitor/'))).toEqual([]);
  });

  it('reports a hook in a server module, and a client made at the top of one', () => {
    const { diagnostics } = compiler.check();
    const found = diagnostics.map(
      (diagnostic) =>
        `${diagnostic.code} ${diagnostic.file.slice(root.length + 5)}:${diagnostic.line}:${diagnostic.column} ${diagnostic.severity}`,
    );
    expect(found.sort()).toEqual([
      'TACTIQL1001 app/promise/Lost.tsx:10:14 error',
      'TACTIQL1001 app/promise/Lost.tsx:9:21 error',
      'TACTIQL1185 app/bad/LiveTitle.tsx:6:15 error',
      'TACTIQL1185 app/island/Shared.tsx:6:14 error',
      'TACTIQL1185 app/mixed/Shared.tsx:14:14 error',
      'TACTIQL1185 app/mixed/Shared.tsx:19:14 error',
      'TACTIQL1186 app/bad/page.tsx:7:20 warning',
      'TACTIQL1186 app/session/page.tsx:13:20 warning',
      'TACTIQL1270 app/visitor/api.ts:15:3 warning',
      'TACTIQL1270 app/visitor/api.ts:8:25 warning',
    ]);
    // use() of a promise kept where it cannot be followed: the recipe is what its sentence says, start the promise where it is
    // followed and pass it as a prop (was the recipe of the reason it quotes, local-list).
    expect(
      diagnostics.find((diagnostic) => diagnostic.file.endsWith('promise/Lost.tsx') && diagnostic.line === 10)!.recipe,
    ).toBe('pass-as-parameter');
    // connect(signal) is a browser session's: what a server does instead.
    const session = diagnostics.find((diagnostic) => diagnostic.file.endsWith('session/page.tsx'))!;
    expect(session.message).toContain('connect(signal) is for a browser session');
    expect(session.message).toContain('cache(() => connect({ ... }))');
    expect(session.message).toContain('<Hydrate>');
    expect(diagnostics.find((diagnostic) => diagnostic.file.endsWith('bad/page.tsx'))!.message).not.toContain(
      'connect(signal)',
    );
    const hook = diagnostics.find((diagnostic) => diagnostic.file.endsWith('LiveTitle.tsx'))!;
    expect(hook.message).toBe(
      'startQuery() is a hook, and LiveTitle runs on the server: it is rendered at src/app/bad/page.tsx:10:17, by the page ' +
        "src/app/bad/page.tsx, a server component, with no 'use client' module on the way. Server components have no hooks. In a server component, await the data and pass it on " +
        "as props: await api.fetch(definition, arg), with an api of React's cache(() => connect({ url })); for live data, put 'use client' " +
        'at the top of the module that calls startQuery() and render it from the server component.',
    );
    expect(hook.related?.[0]).toMatchObject({
      file: file('app/bad/page.tsx'),
      line: 10,
      message: 'rendered here, in a server component',
    });
    // Reported by the function the server runs, not by the module: the server calls label(),
    // renders Deep (through section()) and Passed (views[view], of a constant object), never ClientPanel.
    const [deep, passed] = diagnostics
      .filter((diagnostic) => diagnostic.file.endsWith('mixed/Shared.tsx'))
      .sort((a, b) => a.line - b.line);
    expect(deep!.message).toContain(
      'and Deep runs on the server: it is rendered at src/app/mixed/section.tsx:5:16, in section, which runs for the page src/app/mixed/page.tsx, a server component',
    );
    expect(passed!.message).toContain(
      'and Passed runs on the server: it is rendered at src/app/mixed/page.tsx:9:66, by the page src/app/mixed/page.tsx',
    );
    // Shared.tsx imports it under another name; Island and Inner are client components; the test file is no route.
    expect(compiler.transform(file('app/island/Inner.tsx'))!.diagnostics).toEqual([]);
    expect(compiler.transform(file('app/island/Island.test.tsx'))!.diagnostics).toEqual([]);
    // Without the option, nothing is a server module: only the promise it cannot follow is reported.
    expect(
      plain.check().diagnostics.map((diagnostic) => `${diagnostic.code} ${diagnostic.file.slice(root.length + 5)}`),
    ).toEqual(['TACTIQL1001 app/promise/Lost.tsx', 'TACTIQL1001 app/promise/Lost.tsx']);
  });

  it('wraps snapshot props again where a client component receives them, in development builds only', () => {
    const verified = compiler.transform(file('app/todos/Status.tsx'), undefined, { verify: true })!.code!;
    expect(verified.split('\n').slice(0, 6).join('\n')).toMatchInlineSnapshot(`
      "'use client'; import { guardSnapshot as $tactiqlSnapshot } from "@tactiql/runtime";
      import type { Todo } from '../../graphql';
      import { useState } from '../../react';

      /** A client component handed a snapshot: its reads are selected in the server's operation. */
      export function Status({ todo }: { todo: Todo }) { todo = $tactiqlSnapshot(todo, "Status_todo");"
    `);
    expect(compiler.transform(file('app/todos/Status.tsx'))!.code).toBeUndefined();
    // `export default Badge;` exports it as much.
    expect(compiler.transform(file('app/todos/Badge.tsx'), undefined, { verify: true })!.code).toContain(
      'todo = $tactiqlSnapshot(todo, "Badge_todo");',
    );
    // A server component's props stay as they are: the guard's proxy is what it receives.
    expect(compiler.transform(file('app/todos/TodoCard.tsx'), undefined, { verify: true })!.code).toBeUndefined();
    expect(plain.transform(file('app/todos/Status.tsx'), undefined, { verify: true })!.code).toBeUndefined();
  });
});
