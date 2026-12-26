/**
 * Queries as signals: `export const todo = api.live(todoQuery, selected)`. What every module
 * reads from `todo` (its data signal, in components, hooks, effects, computed signals, props)
 * is in the definition's operation, like what `startQuery(todoQuery, id)` readers read.
 * The fixture has `signals: true`, so its generated module's api has `live`.
 */
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema, executeSync, parse } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { guardData, verifyArguments } from '../../runtime/src/guard.ts';
import { mock } from '../../runtime/src/testing.ts';
import {
  Compiler,
  fixturesOf,
  resolveConfig,
  SchemaModel,
  generateSchemaModule,
  why,
  type BackendName,
  type Diagnostic,
} from '../src/index.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, 'fixtures', 'live');
const file = (name: string) => join(root, 'src', name);

describe.each<BackendName>(['typescript', 'tsrs'])('live queries on %s', (backend) => {
  let compiler: Compiler;

  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false, signals: true }),
    );
  });
  afterAll(() => compiler.close());

  const operation = (name: string) =>
    compiler.transform(file('queries.ts'))!.operations.find((candidate) => candidate.name === name)!;

  it("merges what every reader of a live query reads into its definition's operation, across modules", () => {
    const result = compiler.transform(file('queries.ts'))!;
    expect(result.diagnostics).toEqual([]);
    expect(result.operations.map((each) => each.document).join('\n')).toMatchInlineSnapshot(`
      "query queries_todoQueryQuery($id: ID!) {
        todo_ddac779b: todo(id: $id) {
          __typename
          author {
            __typename
            avatar_683b5e30: avatar(size: 64)
            ...Detail_Author_user
          }
          comments_d9e13e3d: comments(first: 10) {
            __typename
          }
          comments_f42f3e5c: comments(first: 2) {
            __typename
            body
          }
          id
          note
          note_a6c47aec: note(locale: "en")
          ...Detail_Comments_data
          ...soundness_describeTodo_value
        }
      }

      fragment Detail_Author_user on User {
        __typename
        name
      }

      fragment Detail_Comments_data on Todo {
        __typename
        comments_253c1bf9: comments(first: 3) {
          __typename
          body
        }
      }

      fragment soundness_describeTodo_value on Todo {
        __typename
        done
        tags
        text
      }

      query queries_listQueryQuery($limit: Int) {
        todos_10fafee0: todos(limit: $limit) {
          __typename
          text
        }
      }

      query queries_viewerQueryQuery {
        viewer {
          __typename
          avatar_8c8cda03: avatar(size: 6)
          name
        }
      }
      "
    `);
    // Each reader, by function and name: a hook, a component (through destructuring and a
    // const of the data), an effect, computed signals (useComputed's is named for its const), a re-export, a namespace import.
    expect(
      operation('queries_todoQueryQuery')
        .fragments.map((fragment) => fragment.name)
        .sort(),
    ).toEqual([
      'Detail_Author_user',
      'Detail_Comments_data',
      'Detail_todo',
      'Detail_useDone_todo',
      'Header_current',
      'derived_shown_todo',
      'flows_Flows_shown',
      'flows_Flows_todo',
      'flows_count_todo',
      'liveErrors_todo',
      'namespaced_todo',
      'queries_author_todo',
      'queries_title_todo',
      'soundness_authorName_todo',
      'soundness_bodies_todo',
      'soundness_describeTodo_value',
      'soundness_described_todo',
      'soundness_text_todo',
    ]);
  });

  it('compiles the readers, rewriting their reads like those of query data', () => {
    for (const name of ['Detail.tsx', 'Header.tsx', 'flows.tsx', 'derived.ts', 'reexport.ts']) {
      expect(compiler.transform(file(name))?.diagnostics ?? [], name).toEqual([]);
    }
    const detail = compiler.transform(file('Detail.tsx'))!.code!;
    // A signal of the data as a prop, and an effect at module level.
    expect(detail).toContain('data.value?.comments_253c1bf9.map((comment) => <li>{comment.body}</li>)');
    expect(detail).toContain('console.log(todo.data.value?.note);');
    // `peek()` reads the data too.
    expect(detail).toContain('viewer.data.peek()?.name');
    const flows = compiler.transform(file('flows.tsx'))!.code!;
    // A const of the data signal, useComputed in a component, a computed of another module.
    expect(flows).toContain('data.value?.author?.avatar_683b5e30');
    expect(flows).toContain('useComputed(() => todo.data.value?.comments_d9e13e3d.length ?? 0)');
    expect(flows).toContain('shown.value?.note_a6c47aec');
  });

  it('disposes the module-level live queries of a module a hot update replaces, in a dev server with hot updates only', () => {
    const hot = compiler.transform(file('queries.ts'), undefined, { hot: true })!.code!;
    expect(hot.trimEnd().split('\n').at(-1)).toBe(
      'if (import.meta.hot) { import.meta.hot.data.tactiqlLive?.forEach((live) => live.dispose()); import.meta.hot.data.tactiqlLive = [todo, list, viewer]; import.meta.hot.prune((data) => data.tactiqlLive?.forEach((live) => live.dispose())); }',
    );
    expect(compiler.transform(file('queries.ts'))!.code).not.toContain('import.meta.hot');
    // A module without live queries is left as it was.
    expect(compiler.transform(file('Detail.tsx'), undefined, { hot: true })!.code).not.toContain('import.meta.hot');
  });

  it('recompiles the module of a live query when a module reads it, through a computed of another module too', () => {
    // Among everything the module's output depends on (see `Compiler.dependencyOf`): the readers.
    expect(compiler.transform(file('queries.ts'))!.dependencies).toEqual(
      expect.arrayContaining(
        ['Detail.tsx', 'Header.tsx', 'derived.ts', 'flows.tsx', 'liveErrors.tsx', 'namespaced.ts', 'soundness.ts'].map(
          file,
        ),
      ),
    );
    expect(compiler.dependentsOf(file('Detail.tsx'))).toEqual([file('queries.ts')]);
    expect(compiler.dependentsOf(file('flows.tsx'))).toEqual([file('derived.ts'), file('queries.ts')]);
    const later = file('later.tsx');
    const original = readFileSync(later, 'utf8');
    expect(compiler.dependentsOf(later)).toEqual([]);
    try {
      compiler.update({
        overlay: {
          [later]:
            "import { todo } from './queries';\nexport function Later() {\n  return todo.data.value?.author?.avatar({ size: 8 });\n}\n",
        },
      });
      expect(compiler.dependentsOf(later)).toEqual([file('queries.ts')]);
      expect(operation('queries_todoQueryQuery').document).toContain('avatar(size: 8)');
    } finally {
      compiler.update({ overlay: { [later]: original } });
    }
    expect(operation('queries_todoQueryQuery').document).not.toContain('avatar(size: 8)');
  });

  it('connect(signal): its live queries are read like any other, TACTIQL1145 holds, and a signal read once is TACTIQL1245', () => {
    const result = compiler.transform(file('session.tsx'))!;
    const at = (diagnostic: Diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`;
    expect(result.diagnostics.map(at)).toEqual(['18:17 TACTIQL1145', '23:29 TACTIQL1245', '24:31 TACTIQL1245']);
    // What the component reads of the live query is fetched.
    expect(result.operations.find((operation) => operation.name === 'session_sessionQueryQuery')?.document).toContain(
      'text',
    );
    const once = result.diagnostics.find((diagnostic) => diagnostic.line === 23)!;
    expect(once.message).toContain('"session.value" reads the signal once, when the module loads');
    expect(once.message).toContain('connect(session)');
    expect(once.fix?.edits).toEqual([expect.objectContaining({ text: 'session' })]);
    expect(result.diagnostics.find((diagnostic) => diagnostic.line === 24)!.fix?.edits).toEqual([
      expect.objectContaining({ text: 'session' }),
    ]);
  });

  it('reports live queries out of a module-level const, arguments that are not signals, and handoffs it cannot follow', () => {
    const { diagnostics } = compiler.transform(file('liveErrors.tsx'))!;
    const at = (diagnostic: Diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`;
    expect(diagnostics.map(at)).toEqual([
      // Made in a component: its readers cannot be found by a name.
      '13:17 TACTIQL1145',
      // The signal read once, and a function.
      '16:42 TACTIQL1146',
      '17:44 TACTIQL1146',
      // The signal read once inside an expression, an object, a call; another live query's data read once.
      '38:47 TACTIQL1146',
      '39:47 TACTIQL1146',
      '40:47 TACTIQL1146',
      '41:47 TACTIQL1146',
      '42:46 TACTIQL1146',
      // Put in an object, given to a function out of sight, read under a key, kept in a let.
      '20:25 TACTIQL1148',
      '21:10 TACTIQL1148',
      '22:24 TACTIQL1148',
      '23:12 TACTIQL1148',
      // A plain object in a signal, given to a component that reads a field with arguments.
      '29:38 TACTIQL1110',
      // A field argument computed from the live query's own data.
      '33:48 TACTIQL1149',
      // A value of the reader's own passed on as a field argument to a function; the live query's own data.
      '50:39 TACTIQL1012',
      '55:39 TACTIQL1149',
      '60:35 TACTIQL1149',
    ]);
    const message = (line: number) => diagnostics.find((diagnostic) => diagnostic.line === line)!.message;
    expect(message(13)).toContain('Bind api.live() to a module-level const');
    expect(message(16)).toContain('"selected.value" reads the signal once, when the module loads');
    expect(message(17)).toContain('"() => selected.value" is a function');
    expect(message(20)).toContain('"todo" is put in an object or a list');
    expect(message(21)).toContain('"todo.data" is passed to register(), which is not a function of the project');
    expect(message(22)).toContain('"todo[key]" reads it under a key the compiler cannot tell');
    expect(message(23)).toContain('"changing" is a variable that can be changed');
    expect(message(33)).toContain(
      '"derived.data.value?.tags.length" is read from derived, and liveErrors_errorQueryQuery, which derived runs, would need it to start: a query cannot depend on its own result',
    );
    expect(message(33)).toContain('api.live(secondQuery, computed(() => derived.data.value?.tags.length))');
    expect(message(41)).toBe(
      '"{ id: selected.value }" reads selected.value once, when the module loads, so the query would never follow it. Compute the argument in a ' +
        'signal: api.live(objectQuery, computed(() => ({ id: selected.value }))), and the query runs again when it changes.',
    );
    expect(message(40)).toContain('reads selected.peek() once');
    expect(message(42)).toContain('reads derived.data.value once');
    expect(message(50)).toBe(
      '"count" of liveErrors_firstComments_todo is a field argument, so its value must be known when the query starts, but "extra" is not known ' +
        'where derived runs, outside any render: it computes the arguments its readers pass from literals and module-level signals and values ' +
        'only. Pass one of those: keep the value in a module-level signal, which derived then follows.',
    );
    expect(message(55)).toContain(
      '"derived.data.value?.tags.length ?? 0" is read from derived, and liveErrors_errorQueryQuery, which derived runs, would need it to start',
    );
    // Through a local of the reader: the definition to make is at module level, where the local is not.
    expect(message(60)).toContain('"shown?.tags.length ?? 0" is read from derived');
    expect(message(60)).toContain(
      'export const second = api.live(secondQuery, computed(() => (derived.data.value)?.tags.length ?? 0)).',
    );
    // The module imports computed: the fix wraps the argument in it.
    const objected = diagnostics.find((diagnostic) => diagnostic.line === 41)!;
    expect(objected.fix?.edits.map((edit) => edit.text)).toEqual(['computed(() => ({ id: selected.value }))']);
    // Each suggests what to hand on instead.
    expect(message(20)).toContain('computed(() => ({ text: todo.data.value?.text }))');
    // Through a namespace import too.
    expect(compiler.transform(file('namespaced.ts'))!.diagnostics.map(at)).toEqual(['12:24 TACTIQL1148']);
  });

  it('fetches every field its readers read: compiled readers run on what the document fetched, with the development guard on', () => {
    const schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));
    const author = { id: 'u1', name: 'Ada', avatar: ({ size }: { size: number }) => `avatar-${size}`, todos: [] };
    const rootValue = {
      todo: ({ id }: { id: string }) => ({
        id,
        text: `todo ${id}`,
        done: true,
        tags: ['a', 'b'],
        note: ({ locale }: { locale?: string }) => `note ${locale ?? ''}`,
        author,
        comments: ({ first }: { first?: number }) =>
          Array.from({ length: first ?? 1 }, (_, index) => ({ id: `c${index}`, body: `comment ${index}`, author })),
      }),
    };
    /** What the definition's operation fetches, as the runtime gives it to `todo.data`. */
    const fetched = (document: string) => {
      const result = executeSync({ schema, document: parse(document), rootValue, variableValues: { id: '1' } });
      expect(result.errors).toBeUndefined();
      const data = guardData(
        JSON.parse(JSON.stringify(result.data)),
        { kind: 'query', name: 'todo', id: 'todo', document },
        { id: '1' },
      ) as Record<string, unknown>;
      return Object.values(data)[0];
    };
    /** Runs the compiled module with `todo` holding `data`, and computed() as a getter. */
    const run = (data: unknown) => {
      const { code, diagnostics } = compiler.transform(file('soundness.ts'))!;
      expect(diagnostics).toEqual([]);
      const source = stripTypeScriptTypes(
        code!.replace(/import[^;]*;/g, '').replace(/\bexport\s+(?=function|const)/g, ''),
      );
      const todo = { data: { value: data, peek: () => data } };
      const computed = <T>(fn: () => T) => ({
        get value() {
          return fn();
        },
      });
      return new Function('todo', 'computed', `${source}\nreturn { text, authorName, commentBodies, described };`)(
        todo,
        computed,
      ) as Record<string, () => unknown>;
    };
    const readers = run(fetched(operation('queries_todoQueryQuery').document));
    expect(readers.text!()).toBe('todo 1');
    expect(readers.authorName!()).toBe('Ada');
    expect(readers.commentBodies!()).toEqual(['comment 0', 'comment 1']);
    expect(readers.described!()).toBe('todo 1 (done, 2 tags)');
    // A document that leaves out what the readers read: the guard throws at the read.
    const without = run(fetched('query Without($id: ID!) { todo_ddac779b: todo(id: $id) { __typename id text } }'));
    expect(without.text!()).toBe('todo 1');
    expect(() => without.authorName!()).toThrow(/author/);
  });

  it("runs a reader of a live query's data signal on a fixture of mock() in a signal, as a test does", () => {
    const { code, diagnostics } = compiler.transform(file('testing.ts'), undefined, { verify: true })!;
    expect(diagnostics).toEqual([]);
    // The compiled read of the response key (with the development check of its arguments), answered from the fixture's field.
    expect(code).toContain('"comments_253c1bf9"');
    const source = stripTypeScriptTypes(
      code!.replace(/import[^;]*;/g, '').replace(/\bexport\s+(?=function|const)/g, ''),
    );
    const signal = <T>(value: T) => ({ value, peek: () => value });
    const run = new Function('signal', 'mock', '$tactiqlVerify', `${source}\nreturn rendered();`);
    expect(run(signal, mock, verifyArguments)).toBe('Write tests: 3 comments');
  });

  it('prints the fixture of a component that takes the signal of its data in a signal', () => {
    // Detail.tsx's, and liveErrors.tsx's, which counts the comments.
    expect(fixturesOf(compiler, 'Comments').map((fixture) => fixture.code)).toEqual([
      "signal(mock<Todo>({ comments: [{ body: 'body' }] }))",
      'signal(mock<Todo>({ comments: [{}] }))',
    ]);
    expect(fixturesOf(compiler, 'Author').map((fixture) => fixture.code)).toEqual(["mock<User>({ name: 'name' })"]);
  });

  it("why: a read of a live query's data lands in the definition's operation", () => {
    const source = readFileSync(file('Header.tsx'), 'utf8').split('\n');
    const line = source.findIndex((text) => text.includes('current.data.value?.id')) + 1;
    const result = why(compiler, file('Header.tsx'), line, source[line - 1]!.indexOf('?.id') + 3)!;
    expect(result.read).toMatchObject({ field: 'id', text: 'current.data.value?.id' });
    expect(result.operations.map((each) => each.operation.name)).toEqual(['queries_todoQueryQuery']);
    expect(
      compiler
        .analyze(file('Header.tsx'))!
        .ownerOf(compiler.analyze(file('Header.tsx'))!.fragments.get('Header_current')!),
    ).toMatchObject({
      function: 'Header',
      readsFrom: 'todoQuery',
      definition: true,
      live: 'todo',
    });
    const detail = compiler.analyze(file('Detail.tsx'))!;
    expect(detail.ownerOf(detail.fragments.get('Detail_List_list')!)).toMatchObject({ function: 'List', live: 'list' });
  });
});

/**
 * A live query, its data signal or a projection of them kept in a module-level `const`
 * and read in other modules: the readers of the alias are found as the live query's own,
 * and what they read is fetched.
 */
describe.each<BackendName>(['typescript', 'tsrs'])('aliases of live queries across modules on %s', (backend) => {
  const root = join(here, 'fixtures', 'live-aliases');
  const source = (name: string) => join(root, 'src', name);
  let compiler: Compiler;

  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root, schema: '../live/schema.graphql', backend, keyFields: false, signals: true }),
    );
  });
  afterAll(() => compiler.close());

  const document = (name: string) =>
    compiler.transform(source('queries.ts'))!.operations.find((operation) => operation.name === name)!.document;

  it('reports a live query, or its data signal, kept in a class field where it is kept, once, and not the reads through the field', () => {
    expect(
      compiler
        .check()
        .diagnostics.map(
          (diagnostic) =>
            `${relative(root, diagnostic.file)}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`,
        ),
    ).toEqual(['src/classField.ts:5:10 TACTIQL1148', 'src/classField.ts:13:10 TACTIQL1148']);
  });

  it('fetches what is read through an alias, a destructured signal, a namespace re-export, a provided context and a computed projection', () => {
    expect(document('queries_todoQueryQuery')).toMatchInlineSnapshot(`
      "query queries_todoQueryQuery($id: ID!) {
        todo_ddac779b: todo(id: $id) {
          __typename
          author {
            __typename
            id
            name
          }
          comments_8cdfba64: comments(first: 4) {
            __typename
          }
          done
          note
          tags
          text
        }
      }
      "
    `);
    expect(document('queries_listQueryQuery')).toMatchInlineSnapshot(`
      "query queries_listQueryQuery($limit: Int) {
        todos_10fafee0: todos(limit: $limit) {
          __typename
          author {
            __typename
            name
          }
          id
          tags
        }
      }
      "
    `);
  });
});

/**
 * A live query has no render to compute its variables in: they are computed where it runs,
 * and it follows the signals they read (see the runtime's live tests). Its own signals are
 * never variables of its own operation: a condition on them selects the field, an argument
 * computed from them is TACTIQL1149 (in liveErrors.tsx above).
 */
describe.each<BackendName>(['typescript', 'tsrs'])('variables of live queries on %s', (backend) => {
  const vars = join(here, 'fixtures', 'live-vars');
  const source = (name: string) => join(vars, 'src', name);
  let compiler: Compiler;

  beforeAll(async () => {
    compiler = await Compiler.create(
      resolveConfig({ root: vars, schema: '../live/schema.graphql', backend, keyFields: false, signals: true }),
    );
  });
  afterAll(() => compiler.close());

  const transformed = () => compiler.transform(source('queries.ts'))!;
  const document = (name: string) => transformed().operations.find((operation) => operation.name === name)!.document;

  it('compiles every case without a diagnostic', () => {
    expect(compiler.check().diagnostics).toEqual([]);
  });

  it('keeps a condition on another signal as a variable the live query computes, in a function, two functions down, on peek() and a computed', () => {
    expect(document('queries_includeQueryQuery')).toMatchInlineSnapshot(`
      "query queries_includeQueryQuery($id: ID!, $details: Boolean!, $not_details: Boolean!, $more: Boolean!) {
        todo_ddac779b: todo(id: $id) {
          __typename
          ...include_Tags_todo
          ...include_nested_todo
          ...include_row_todo
        }
      }

      fragment include_Tags_todo on Todo {
        __typename
        done @include(if: $details)
        id
      }

      fragment include_nested_todo on Todo {
        __typename
        author {
          __typename
          ...include_who_user
        }
        id @include(if: $not_details)
        note @include(if: $more)
        tags @include(if: $details)
      }

      fragment include_row_todo on Todo {
        __typename
        author @include(if: $details) {
          __typename
          name
        }
        text
      }

      fragment include_who_user on User {
        __typename
        avatar_25c64879: avatar(size: 8) @include(if: $details)
        id @include(if: $not_details)
      }
      "
    `);
    // Computed where the definition runs: read as `.value` (peek() too), so the live query follows each.
    expect(transformed().code).toContain(
      'details: !!(details.value), not_details: !(details.value), more: !!(more.value) }',
    );
  });

  it("selects a field under a condition on the live query's own loading, error or data unconditionally", () => {
    expect(document('queries_loadingQueryQuery')).toMatchInlineSnapshot(`
      "query queries_loadingQueryQuery($id: ID!) {
        todo_ddac779b: todo(id: $id) {
          __typename
          ...loading_Tags_todo
          ...loading_row_todo
        }
      }

      fragment loading_Tags_todo on Todo {
        __typename
        tags
      }

      fragment loading_row_todo on Todo {
        __typename
        id
        text
      }
      "
    `);
    expect(document('queries_dataGuardQueryQuery')).toMatchInlineSnapshot(`
      "query queries_dataGuardQueryQuery($id: ID!) {
        todo_ddac779b: todo(id: $id) {
          __typename
          done
          ...dataGuard_row_todo
        }
      }

      fragment dataGuard_row_todo on Todo {
        __typename
        tags
      }
      "
    `);
  });

  it('computes a field argument from a module-level signal or object where the definition runs', () => {
    expect(document('queries_argumentQueryQuery')).toMatchInlineSnapshot(`
      "query queries_argumentQueryQuery($id: ID!, $locale: String, $count: Int, $size: Int) {
        todo_ddac779b: todo(id: $id) {
          __typename
          note_859e0430: note(locale: $locale)
          ...argument_firstOf_todo_e92b2410
          ...argument_first_todo
        }
      }

      fragment argument_firstOf_todo_e92b2410 on Todo {
        __typename
        comments_7460385b: comments(first: $count) {
          __typename
        }
      }

      fragment argument_first_todo on Todo {
        __typename
        comments_3e73b751: comments(first: $size) {
          __typename
        }
      }
      "
    `);
    // Passed on to a function as its parameter (firstOf), computed where the definition runs too.
    expect(transformed().code).toContain('locale: config.locale, count: size.value + 1, size: size.value }');
  });

  it("widens a condition on a reader component's own props or state", () => {
    expect(document('queries_propsQueryQuery')).toMatchInlineSnapshot(`
      "query queries_propsQueryQuery($id: ID!) {
        todo_ddac779b: todo(id: $id) {
          __typename
          note
          ...props_Tags_todo_f21e3326
        }
      }

      fragment props_Tags_todo_f21e3326 on Todo {
        __typename
        tags
      }
      "
    `);
  });
});

describe('the generated module and api.live', () => {
  const sdl = 'type Query { hello: String }';

  it('has live only with signals: true, taking connect from @tactiql/runtime/signals', () => {
    const plain = generateSchemaModule(SchemaModel.fromSDL(sdl), { runtime: '@tactiql/runtime/react' });
    expect(plain).not.toContain('signals');
    expect(plain).not.toContain('live<');
    const live = generateSchemaModule(SchemaModel.fromSDL(sdl), { runtime: '@tactiql/runtime/react', signals: true });
    expect(live).toContain('import { connect as $connect } from "@tactiql/runtime/signals";');
    expect(live).toContain(
      'live<R, P extends $Params>(definition: $QueryDefinition<R, P>, ...rest: $LiveRest<P>): $Live<R>;',
    );
    // A feed definition's pages as signals.
    expect(live).toContain(
      'live<R, P extends $Params>(definition: $PagesDefinition<R, P>, ...rest: $LiveRest<P>): $LiveFeed<R>;',
    );
    // The definitions stay the framework-free core's.
    expect(live).toContain(
      'import { defineQuery as $defineQuery, definePages as $definePages } from "@tactiql/runtime";',
    );
  });

  it.each<BackendName>(['typescript', 'tsrs'])(
    'api.live() without signals: true is an error that names the option (%s)',
    async (backend) => {
      const app = join(here, 'fixtures', 'app');
      const compiler = await Compiler.create(
        resolveConfig({ root: app, schema: 'schema.graphql', backend, keyFields: false }),
      );
      try {
        const { diagnostics } = compiler.transform(join(app, 'src', 'definitions', 'liveOption.ts'))!;
        expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['TACTIQL1147']);
        expect(diagnostics[0]!.message).toContain('api.live() needs signals: true in tactiql.config.ts');
      } finally {
        compiler.close();
      }
    },
  );
});
