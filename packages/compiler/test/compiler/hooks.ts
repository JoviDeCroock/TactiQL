/** A hook's own query, and what its callers read of it. Run by `compiler.test.ts`. */
import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { type Compiler } from '../../src/index.ts';
import { file, root, type Suite } from './suite.ts';

export function hooks(suite: Suite): void {
  let compiler: Compiler;
  let native: Compiler;
  beforeAll(() => {
    compiler = suite.compiler;
    native = suite.native;
  });
  const { documents } = suite;

  it("adds what callers read of a hook's own query data to that query, through consumer fragments", () => {
    expect(documents('hooks/useTodos.ts')).toMatchInlineSnapshot(`
      "query useTodosQuery($limit: Int) {
        todos_10fafee0: todos(limit: $limit) {
          __typename
          comments {
            __typename
          }
          ...TodoItem_todo
        }
      }

      fragment TodoItem_Author_user on User {
        __typename
        name
      }

      fragment TodoItem_todo on Todo {
        __typename
        author {
          __typename
          ...TodoItem_Author_user
        }
        done
        text
      }

      query useTodos_useViewerQuery {
        viewer {
          __typename
          id
        }
      }

      query useTodos_useDashboardQuery {
        todos_63f06fd0: todos(limit: 3) {
          __typename
          id
        }
        viewer {
          __typename
          name
        }
      }
      "
    `);
    const { dependencies } = compiler.transform(file('hooks/useTodos.ts'))!;
    expect(dependencies.map((dependency) => dependency.slice(root.length))).toEqual(
      expect.arrayContaining(['/src/TodoItem.tsx', '/src/hooks/callers.tsx', '/src/hooks/hookErrors.tsx']),
    );
    expect(compiler.dependentsOf(file('hooks/callers.tsx'))).toEqual([file('hooks/useTodos.ts')]);
    expect(compiler.transform(file('hooks/callers.tsx'))!.diagnostics).toEqual([]);
  });

  it("adds what callers read to a hook's query through a const, a property of a const object and a conditional", () => {
    expect(compiler.transform(file('hooks/aliases.tsx'))!.diagnostics).toEqual([]);
    const { diagnostics } = compiler.transform(file('hooks/changingHooks.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      // A `let`, a property the module assigns, and a hook passed as a prop are not followed.
      '12:11 TACTIQL1001',
      '12:29 TACTIQL1001',
      '17:10 TACTIQL1001',
    ]);
    expect(diagnostics[2]!.message).toContain(
      'Call it where the function is named (for a hook, in the component that passes it)',
    );
    const hook = compiler.transform(file('hooks/aliasHooks.ts'))!;
    const consumers = Object.fromEntries(
      hook.operations.map((operation) => [operation.name, operation.fragments.map((fragment) => fragment.name)]),
    );
    expect(consumers).toEqual({
      aliasHooks_useProfileQuery: ['aliases_Aliased_useData', 'aliases_Either_useData', 'aliases_Property_useProfile'],
      aliasHooks_useListQuery: ['aliases_Local_load', 'aliases_Renamed_todos'],
      aliasHooks_useMeQuery: ['aliases_Either_useMe', 'aliases_Namespace_useMe'],
    });
    expect(documents('hooks/aliasHooks.ts')).toMatchInlineSnapshot(`
      "query aliasHooks_useProfileQuery {
        viewer {
          __typename
          avatar_b2d56369: avatar(size: 2)
          id
          name
        }
      }

      query aliasHooks_useListQuery($limit: Int) {
        todos_10fafee0: todos(limit: $limit) {
          __typename
          done
          text
        }
      }

      query aliasHooks_useMeQuery {
        viewer {
          __typename
          avatar_b2d56369: avatar(size: 2)
          name
        }
      }
      "
    `);
  });

  it("adds what callers read to a hook's query however its call is written, and rejects calls its module cannot find", () => {
    const { diagnostics } = compiler.transform(file('hooks/calleeSyntax.ts'))!;
    // A key only the checker knows, and a destructured binding: the hook's module finds its
    // callers by syntax, so these are errors, never a query without the field.
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '40:10 TACTIQL1001',
      '47:10 TACTIQL1001',
    ]);
    const documents = Object.fromEntries(
      compiler
        .transform(file('hooks/calleeHooks.ts'))!
        .operations.map((operation) => [operation.name, operation.document]),
    );
    for (const syntax of ['Direct', 'Dotted', 'Bracket', 'TemplateKey', 'Aliased', 'Held', 'HeldBracket']) {
      expect([syntax, /\btext\b/.test(documents[`calleeHooks_use${syntax}Query`]!)]).toEqual([syntax, true]);
    }
  });

  it('reports hook data read through indirect calls, and dynamic arguments in consumer fragments', () => {
    const { diagnostics } = compiler.transform(file('hooks/hookErrors.tsx'))!;
    expect(
      diagnostics.map(
        (diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}: ${diagnostic.message}`,
      ),
    ).toMatchInlineSnapshot(`
        [
          "8:11 TACTIQL1001: Cannot tell where "todos[0]" comes from: "load" may run "useTodos" (or any function of its type), which returns data of its own query, and only calls the compiler can follow to it get their reads added to that query: call it by name (useTodos(...)), through a const, a property of a const object, or a conditional. Schema data has to be read from startQuery() or from a parameter of the function it is used in, so the compiler knows which query to add the fields to.",
          "8:56 TACTIQL1005: "props.first" is not a constant, and "useTodos" starts the query this data comes from before it is known. Move the argument into "useTodos" (read the field there, with the value passed to it as a parameter) and return the result. A value every query can compute for itself is fine here: a module-level const, a module-level signal's value, useContext() of a module-level context.",
        ]
      `);
    // (A function run through a `let`: call it by its name. Was the fallback, "Receive the data as a parameter".)
    expect(diagnostics.find((diagnostic) => diagnostic.code === 'TACTIQL1001')!.recipe).toBe('call-it-by-name');
  });

  it('recompiles a hook when a module starts calling it', () => {
    const later = file('hooks/later.tsx');
    const original = readFileSync(later, 'utf8');
    expect(compiler.dependentsOf(later)).toEqual([]);
    expect(compiler.transform(file('hooks/useTodos.ts'))!.dependencies).not.toContain(later);
    try {
      compiler.update({
        overlay: {
          [later]:
            "import { useViewer } from './useTodos';\nexport function Later() {\n  return useViewer()?.name;\n}\n",
        },
      });
      // What a watcher asks when the caller changes: the hook's module has to be recompiled.
      expect(compiler.dependentsOf(later)).toEqual([file('hooks/useTodos.ts')]);
      const hook = compiler.transform(file('hooks/useTodos.ts'))!;
      expect(hook.dependencies).toContain(later);
      // What the new caller reads is merged into the hook's selection.
      const viewer = hook.operations.find((operation) => operation.name === 'useTodos_useViewerQuery')!;
      expect(viewer.document).toContain('viewer {\n    __typename\n    id\n    name\n  }');
      expect(viewer.fragments.map((fragment) => fragment.name)).toContain('hooks_later_Later_useViewer');
    } finally {
      compiler.update({ overlay: { [later]: original } });
    }
    expect(compiler.transform(file('hooks/useTodos.ts'))!.dependencies).not.toContain(later);
  });

  it('leaves a hook document and its id unchanged when a new caller reads fields already selected', () => {
    const later = file('hooks/later.tsx');
    const original = readFileSync(later, 'utf8');
    const viewerOf = () =>
      compiler
        .transform(file('hooks/useTodos.ts'))!
        .operations.find((operation) => operation.name === 'useTodos_useViewerQuery')!;
    const before = viewerOf();
    try {
      compiler.update({
        overlay: {
          [later]: "import { useViewer } from './useTodos';\nexport function Later() {\n  return useViewer()?.id;\n}\n",
        },
      });
      const after = viewerOf();
      expect(after.fragments.map((fragment) => fragment.name)).toContain('hooks_later_Later_useViewer');
      expect(after.document).toBe(before.document);
      expect(after.persistedDocument).toBe(before.persistedDocument);
      expect(after.id).toBe(before.id);
    } finally {
      compiler.update({ overlay: { [later]: original } });
    }
  });

  it('leaves a hook document unchanged when a new caller reads what a fragment spread in it selects, in both fragment modes', () => {
    const later = file('hooks/later.tsx');
    const original = readFileSync(later, 'utf8');
    const hook = file('hooks/fragmentHook.ts');
    // Reads the fragment `readTodo` already selects (whatever the syntax), then reads it does not.
    const covered = ['.text', "['text']", '.author?.name', '.comments({ first: 2 })[0]?.body'];
    const added = ['.done', '.comments({ first: 3 })[0]?.body', '.author?.id'];
    for (const instance of [compiler, native]) {
      const [before] = instance.transform(hook)!.operations;
      expect(before!.document).toContain('...fragmentHook_readTodo_todo');
      try {
        for (const read of [...covered, ...added]) {
          instance.update({
            overlay: {
              [later]: `import { useFragmentTodo } from './fragmentHook';\nexport function Later() {\n  return useFragmentTodo()${read};\n}\n`,
            },
          });
          const { operations, diagnostics } = instance.transform(hook)!;
          expect(diagnostics).toEqual([]);
          const [after] = operations;
          expect(after!.fragments.map((fragment) => fragment.name)).toContain('hooks_later_Later_useFragmentTodo');
          const same =
            after!.document === before!.document &&
            after!.persistedDocument === before!.persistedDocument &&
            after!.id === before!.id;
          expect([read, same]).toEqual([read, covered.includes(read)]);
        }
      } finally {
        instance.update({ overlay: { [later]: original } });
      }
    }
  });
}
