/** Feeds: startPages(), refetch(), and feeds whose first page comes with their parent. Run by `compiler.test.ts`. */
import { relative } from 'node:path';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { Compiler, resolveConfig, why } from '../../src/index.ts';
import { file, root, type Suite } from './suite.ts';

export function feeds(suite: Suite): void {
  let compiler: Compiler;
  let native: Compiler;
  beforeAll(() => {
    compiler = suite.compiler;
    native = suite.native;
  });
  const { backend, documents, body } = suite;

  it('compiles startPages() into a query run once per page, with variables computed from the page parameter', () => {
    const result = compiler.transform(file('pages/Feed.tsx'))!;
    expect(result.diagnostics).toEqual([]);
    expect(result.operations.map((operation) => operation.name)).toEqual([
      'Feed_feedPagesQuery',
      'Feed_Offsets_feedPagesQuery',
      'Feed_Board_openPagesQuery',
      'Feed_Board_donePagesQuery',
      'Feed_Discussed_feedPagesQuery',
    ]);
    // Cursors: what the second function reads from a page is selected on it.
    expect(result.operations[0]!.document).toMatchInlineSnapshot(`
      "query Feed_feedPagesQuery($after: String, $status: Status) {
        todoPages_4c2f651e: todoPages(after: $after, first: 10, status: $status) {
          __typename
          edges {
            __typename
            node {
              __typename
              ...TodoItem_todo
            }
          }
          pageInfo {
            __typename
            endCursor
            hasNextPage
          }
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
      "
    `);
    // Offsets; a guard on the page parameter; an object as the page parameter.
    expect(
      result.operations
        .slice(1, 4)
        .map((operation) => operation.document)
        .join('\n'),
    ).toMatchInlineSnapshot(`
      "query Feed_Offsets_feedPagesQuery($offset: Int) {
        todos_dcffc55c: todos(limit: 10, offset: $offset) {
          __typename
          text
        }
      }

      query Feed_Board_openPagesQuery($size: Int!, $after: String, $include: Boolean!) {
        todoPages_09cf8841: todoPages(after: $after, first: $size, status: OPEN) {
          __typename
          edges {
            __typename
            node {
              __typename
              text
            }
          }
          pageInfo {
            __typename
            endCursor
          }
        }
        viewer @include(if: $include) {
          __typename
          name
        }
      }

      query Feed_Board_donePagesQuery($first: Int!, $after: String) {
        todoPages_87023aef: todoPages(after: $after, first: $first, status: DONE) {
          __typename
          edges {
            __typename
            node {
              __typename
              done
            }
          }
          pageInfo {
            __typename
            endCursor
            hasNextPage
          }
        }
      }
      "
    `);
    // A fragment argument passed where the pages are rendered.
    expect(result.operations[4]!.document).toMatchInlineSnapshot(`
      "query Feed_Discussed_feedPagesQuery($offset: Int, $first: Int) {
        todos_92e396f8: todos(limit: 5, offset: $offset) {
          __typename
          ...Feed_Comments_todo_b8c3f149
        }
      }

      fragment Feed_Comments_todo_b8c3f149 on Todo {
        __typename
        comments_115ad97c: comments(first: $first) {
          __typename
          body
        }
      }
      "
    `);
  });

  it('passes startPages() a function from the page parameter to the variables and the parameter, defaulted', () => {
    const code = body('pages/Feed.tsx');
    const calls = code.split('\n').filter((line) => line.includes('startPages($tactiql'));
    expect(calls.join('\n')).toMatchInlineSnapshot(`
      "  const feed = startPages($tactiql_Feed_feedPagesQuery, ($tactiql_param: string | null = null) => [{ after: $tactiql_param, status: status }, $tactiql_param], (query, after: string | null = null) => query.todoPages_4c2f651e,
        const feed = startPages($tactiql_Feed_Offsets_feedPagesQuery, ($tactiql_param = 0) => [{ offset: $tactiql_param }, $tactiql_param], (query, offset = 0) => query.todos_dcffc55c,
        const open = startPages($tactiql_Feed_Board_openPagesQuery, ($tactiql_param: string | null = null) => [{ size: size, after: $tactiql_param, include: !!($tactiql_param === null) }, $tactiql_param], (query, after: string | null = null) => ({
        const done = startPages($tactiql_Feed_Board_donePagesQuery, ($tactiql_param: { after: string | null; first: number } = { after: null, first: size }) => { const { after: $tactiql_p_after, first: $tactiql_p_first } = $tactiql_param; return [{ first: $tactiql_p_first, after: $tactiql_p_after }, $tactiql_param]; }, (query, { after, first }: { after: string | null; first: number } = { after: null, first: size }) =>
        const feed = startPages($tactiql_Feed_Discussed_feedPagesQuery, ($tactiql_param = 0) => [{ offset: $tactiql_param, first: first }, $tactiql_param], (query, offset = 0) => query.todos_92e396f8,"
    `);
  });

  it('compiles a hook that returns a feed like one that returns its query data', () => {
    expect(documents('pages/useFeed.ts')).toMatchInlineSnapshot(`
      "query useFeed_useTodoFeedPagesQuery($first: Int, $offset: Int) {
        todos_7c929263: todos(limit: $first, offset: $offset) {
          __typename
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

      query useFeed_useViewerQuery {
        viewer {
          __typename
          name
        }
      }

      query useFeed_useTodoPages_feedPagesQuery($offset: Int) {
        todos_f62013be: todos(limit: 3, offset: $offset) {
          __typename
          text
        }
      }
      "
    `);
    expect(compiler.transform(file('pages/callers.tsx'))!.diagnostics).toEqual([]);
  });

  it('compiles refetch() and request policies without selecting anything more', () => {
    expect(documents('pages/callers.tsx')).toMatchInlineSnapshot(`
      "query pages_callers_RefreshableQuery {
        viewer {
          __typename
          name
        }
      }
      "
    `);
    expect(body('pages/callers.tsx')).toContain(
      "startQuery($tactiql_pages_callers_RefreshableQuery, undefined, { requestPolicy: 'network-only' })",
    );
    expect(body('pages/useFeed.ts')).toContain(
      "startQuery($tactiql_useFeed_useViewerQuery, undefined, { requestPolicy: 'cache-and-network' })",
    );
  });

  it('names the pages query in why', () => {
    const lines = readFileSync(file('pages/Feed.tsx'), 'utf8').split('\n');
    const line = lines.findIndex((text) => text.includes('edge.node.done')) + 1;
    const result = why(compiler, file('pages/Feed.tsx'), line, lines[line - 1]!.lastIndexOf('done') + 1)!;
    expect(result.read?.text).toBe('edge.node.done');
    expect(result.operations.map((inclusion) => [inclusion.operation.name, inclusion.path.join('.')])).toEqual([
      ['Feed_Board_donePagesQuery', 'todoPages_87023aef.edges.node.done'],
    ]);
  });

  it("says a nested feed's source that may be missing is to be narrowed in a component, which compiles (TACTIQL1235)", () => {
    const { diagnostics } = compiler.transform(file('pages/nullableSource.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '7:5 TACTIQL1235',
      '16:5 TACTIQL1235',
    ]);
    expect(diagnostics[0]!.message).toBe(
      '"viewer" may be null (its type is User | null), and startPages() reads the list\'s first page from it and later pages by its key: ' +
        'while it is missing there is no list. Start the feed in a component rendered once it is there, {viewer && <Feed user={viewer} />}, ' +
        'calling startPages(user, (user, after = null) => ...) in Feed with the prop typed User.',
    );
    // What it says to write.
    const fixed = compiler.transform(file('pages/nullableSourceFixed.tsx'))!;
    expect(fixed.diagnostics).toEqual([]);
    expect(fixed.operations.map((operation) => operation.name).sort()).toEqual([
      'nullableSourceFixed_Feed_feedPagesQuery',
      'nullableSourceFixed_MaybeViewerQuery',
    ]);
  });

  it('reports what startPages() and refetch() cannot compile', () => {
    const { diagnostics } = compiler.transform(file('pages/pagesErrors.tsx'))!;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`).sort())
      .toMatchInlineSnapshot(`
      [
        "15:22 TACTIQL1061",
        "28:14 TACTIQL1062",
        "39:5 TACTIQL1063",
        "48:5 TACTIQL1064",
        "57:13 TACTIQL1065",
        "68:28 TACTIQL1004",
        "77:41 TACTIQL1066",
        "7:16 TACTIQL1060",
        "83:86 TACTIQL1066",
        "92:11 TACTIQL1001",
      ]
    `);
    const message = (code: string) => diagnostics.find((diagnostic) => diagnostic.code === code)!.message;
    expect(message('TACTIQL1004')).toMatchInlineSnapshot(
      `""limit" must be known when a page is requested, before the page function runs: use the page parameter ("offset"), values declared before startPages(), and property reads and the language's conversions of them (Number(x), text.trim()), without calling other functions or declaring variables in the page function."`,
    );
    expect(message('TACTIQL1066')).toMatchInlineSnapshot(
      `"refetch() takes what startQuery() or startPages() returned (or a hook returned of it), so that it knows which query to run again, and "todos as never" is something else: data read from a query, or data a component received. Pass the query itself; a child component that needs to refresh its parent's query takes an onRefresh prop: <TodoList todos={todos} onRefresh={() => refetch(query)} />."`,
    );
    // Pages kept in state point to startPages().
    expect(message('TACTIQL1001')).toContain('Pages appended to state one after another are what startPages() is for');
    expect(message('TACTIQL1001')).toContain('which is not data of a query the compiler follows here');
    // A feed passed whole to a component compiles: the child's reads are a fragment of the pages' query.
    expect(diagnostics.filter((diagnostic) => diagnostic.line >= 99)).toEqual([]);
  });

  describe('feeds whose first page comes with their parent', () => {
    it('selects page one in the parent, specialized per spread, and later pages through node(id:)', () => {
      expect(documents('pages/nested.tsx')).toMatchInlineSnapshot(`
        "query pages_nested_UserTodos_feedPagesQuery($id: ID!, $first: Int!, $after: String) {
          node_ddac779b: node(id: $id) {
            __typename
            ... on User {
              __typename
              id
              todoPages_6ff4bf27: todoPages(after: $after, first: $first) {
                __typename
                edges {
                  __typename
                  cursor
                  node {
                    __typename
                    ...TodoItem_todo
                  }
                }
                pageInfo {
                  __typename
                  endCursor
                  hasNextPage
                }
              }
            }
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

        query pages_nested_ProfileQuery {
          viewer {
            __typename
            ...pages_nested_UserTodos_user_15c6be2b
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

        fragment pages_nested_UserTodos_user_15c6be2b on User {
          __typename
          id
          todoPages_6ff4bf27: todoPages(after: null, first: 5) {
            __typename
            edges {
              __typename
              cursor
              node {
                __typename
                ...TodoItem_todo
              }
            }
            pageInfo {
              __typename
              endCursor
              hasNextPage
            }
          }
        }

        query pages_nested_AuthorsQuery {
          todos_63f06fd0: todos(limit: 3) {
            __typename
            author {
              __typename
              ...pages_nested_UserTodos_user_8976684a
            }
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

        fragment pages_nested_UserTodos_user_8976684a on User {
          __typename
          id
          todoPages_6ff4bf27: todoPages(after: null, first: 20) {
            __typename
            edges {
              __typename
              cursor
              node {
                __typename
                ...TodoItem_todo
              }
            }
            pageInfo {
              __typename
              endCursor
              hasNextPage
            }
          }
        }

        query pages_nested_useUserTodosPagesQuery($id: ID!, $after: String) {
          node_ddac779b: node(id: $id) {
            __typename
            ... on User {
              __typename
              id
              todoPages_de729563: todoPages(after: $after, first: 3, status: OPEN) {
                __typename
                edges {
                  __typename
                  node {
                    __typename
                    text
                  }
                }
                pageInfo {
                  __typename
                  endCursor
                }
              }
            }
          }
        }

        query pages_nested_RootTodosQuery {
          todoPages_2e050dfb: todoPages(after: null, first: 10) {
            __typename
            edges {
              __typename
              node {
                __typename
                done
              }
            }
            pageInfo {
              __typename
              endCursor
              hasNextPage
            }
          }
          viewer {
            __typename
            name
          }
        }

        query pages_nested_RootTodos_feedPagesQuery($after: String) {
          todoPages_2e050dfb: todoPages(after: $after, first: 10) {
            __typename
            edges {
              __typename
              node {
                __typename
                done
              }
            }
            pageInfo {
              __typename
              endCursor
              hasNextPage
            }
          }
        }

        query pages_nested_BoardTodos_feedPagesQuery($name: String!, $after: String) {
          board_023fdf6d: board(name: $name) {
            __typename
            todoPages_2e050dfb: todoPages(after: $after, first: 10) {
              __typename
              edges {
                __typename
                node {
                  __typename
                  text
                }
              }
              pageInfo {
                __typename
                endCursor
              }
            }
          }
        }

        query pages_nested_BoardsQuery {
          boards {
            __typename
            name
            ...pages_nested_BoardTodos_board
          }
        }

        fragment pages_nested_BoardTodos_board on Board {
          __typename
          name
          todoPages_2e050dfb: todoPages(after: null, first: 10) {
            __typename
            edges {
              __typename
              node {
                __typename
                text
              }
            }
            pageInfo {
              __typename
              endCursor
            }
          }
        }

        query pages_nested_MineQuery {
          viewer {
            __typename
            ...pages_nested_OpenTodos_user
          }
        }

        fragment pages_nested_OpenTodos_user on User {
          __typename
          todoPages_de729563: todoPages(after: null, first: 3, status: OPEN) {
            __typename
            edges {
              __typename
              node {
                __typename
                text
              }
            }
          }
          ...pages_nested_useUserTodos_user
        }

        fragment pages_nested_useUserTodos_user on User {
          __typename
          id
          todoPages_de729563: todoPages(after: null, first: 3, status: OPEN) {
            __typename
            pageInfo {
              __typename
              endCursor
            }
          }
        }
        "
      `);
    });

    it('passes the source and the page variables to startPages()', () => {
      const calls = body('pages/nested.tsx')
        .split('\n')
        .filter((line) => line.includes('startPages($tactiql'));
      expect(calls.join('\n')).toMatchInlineSnapshot(`
        "  const feed = startPages($tactiql_pages_nested_UserTodos_feedPagesQuery, ($tactiql_param: string | null = null) => [{ id: user.id, first: first, after: $tactiql_param }, $tactiql_param], user,
          return startPages($tactiql_pages_nested_useUserTodosPagesQuery, ($tactiql_param: string | null = null) => [{ id: user.id, after: $tactiql_param }, $tactiql_param], user,
          const feed = startPages($tactiql_pages_nested_RootTodos_feedPagesQuery, ($tactiql_param: string | null = null) => [{ after: $tactiql_param }, $tactiql_param], query,
          const feed = startPages($tactiql_pages_nested_BoardTodos_feedPagesQuery, ($tactiql_param: string | null = null) => [{ name: board.name, after: $tactiql_param }, $tactiql_param], board,"
      `);
    });

    it('tells the runtime how to find the entity in a later page', () => {
      const { code } = compiler.transform(file('pages/nested.tsx'))!;
      const feeds = [...code!.matchAll(/"name":"(pages_nested_\w+PagesQuery)".*?"feed":(\{[^}]*\})/g)].map(
        ([, name, feed]) => `${name} ${feed}`,
      );
      expect(feeds).toMatchInlineSnapshot(`
        [
          "pages_nested_UserTodos_feedPagesQuery {"path":["node_ddac779b"],"keys":["id"],"type":"User","via":"node"}",
          "pages_nested_useUserTodosPagesQuery {"path":["node_ddac779b"],"keys":["id"],"type":"User","via":"node"}",
          "pages_nested_RootTodos_feedPagesQuery {"path":[],"keys":[],"type":"Query","via":"root"}",
          "pages_nested_BoardTodos_feedPagesQuery {"path":["board_023fdf6d"],"keys":[],"type":"Board","via":"refetchFrom"}",
        ]
      `);
    });

    it('tells the runtime where the lists of keyed objects are in the pages, outside lists', () => {
      const lists = (path: string) => {
        const { code } = compiler.transform(file(path))!;
        return [...code!.matchAll(/"name":"(\w+PagesQuery)"[^;]*?"lists":(\[\[.*?\]\])/g)].map(
          ([, name, found]) => `${name} ${found}`,
        );
      };
      expect([...lists('pages/nested.tsx'), ...lists('pages/Feed.tsx')]).toMatchInlineSnapshot(`
        [
          "pages_nested_UserTodos_feedPagesQuery [["node_ddac779b","todoPages_6ff4bf27","edges"]]",
          "pages_nested_useUserTodosPagesQuery [["node_ddac779b","todoPages_de729563","edges"]]",
          "pages_nested_RootTodos_feedPagesQuery [["todoPages_2e050dfb","edges"]]",
          "pages_nested_BoardTodos_feedPagesQuery [["board_023fdf6d","todoPages_2e050dfb","edges"]]",
          "Feed_feedPagesQuery [["todoPages_4c2f651e","edges"]]",
          "Feed_Offsets_feedPagesQuery [["todos_dcffc55c"]]",
          "Feed_Board_openPagesQuery [["todoPages_09cf8841","edges"]]",
          "Feed_Board_donePagesQuery [["todoPages_87023aef","edges"]]",
          "Feed_Discussed_feedPagesQuery [["todos_92e396f8"]]",
        ]
      `);
    });

    it('tells the runtime what a feed is paged by: the arguments down to its list, never stable after a mutation', () => {
      const { code } = compiler.transform(file('pages/Feed.tsx'))!;
      const pagedBy = [...code!.matchAll(/"name":"(\w+PagesQuery)"[^;]*?"pagedBy":(\[.*?\])/g)].map(
        ([, name, found]) => `${name} ${found}`,
      );
      expect(pagedBy).toMatchInlineSnapshot(`
        [
          "Feed_feedPagesQuery ["after","first","status"]",
          "Feed_Offsets_feedPagesQuery ["limit","offset"]",
          "Feed_Board_openPagesQuery ["after","first","status"]",
          "Feed_Board_donePagesQuery ["after","first","status"]",
          "Feed_Discussed_feedPagesQuery ["limit","offset"]",
        ]
      `);
    });

    it('tells the runtime the key fields of the objects in the pages, which a feed shows once each', () => {
      const { code } = compiler.transform(file('pages/nested.tsx'))!;
      const keys = [...code!.matchAll(/"name":"(pages_nested_\w+PagesQuery)".*?"keys":(\{[^}]*\})/g)].map(
        ([, name, keys]) => `${name} ${keys}`,
      );
      expect(keys).toMatchInlineSnapshot(`
        [
          "pages_nested_UserTodos_feedPagesQuery {"Comment":["id"],"Todo":["id"],"User":["id"]}",
          "pages_nested_useUserTodosPagesQuery {"Comment":["id"],"Todo":["id"],"User":["id"]}",
          "pages_nested_RootTodos_feedPagesQuery {"Todo":["id"]}",
          "pages_nested_BoardTodos_feedPagesQuery {"Todo":["id"]}",
        ]
      `);
    });

    it('notes both places for tactiql print, without changing the document sent', () => {
      const operations = compiler.transform(file('pages/nested.tsx'))!.operations;
      const notes = operations.flatMap((operation) =>
        (operation.annotated ?? '')
          .split('\n')
          .filter((line) => line.includes('#'))
          .map((line) => `${operation.name}: ${line.trim()}`),
      );
      expect(notes).toMatchInlineSnapshot(`
        [
          "pages_nested_UserTodos_feedPagesQuery: node_ddac779b: node(id: $id) {  # how pages_nested_UserTodos_feedPagesQuery finds its entity",
          "pages_nested_UserTodos_feedPagesQuery: id  # how pages_nested_UserTodos_feedPagesQuery finds its entity",
          "pages_nested_ProfileQuery: todoPages_6ff4bf27: todoPages(after: null, first: 5) {  # first page of pages_nested_UserTodos_feedPagesQuery",
          "pages_nested_AuthorsQuery: todoPages_6ff4bf27: todoPages(after: null, first: 20) {  # first page of pages_nested_UserTodos_feedPagesQuery",
          "pages_nested_useUserTodosPagesQuery: node_ddac779b: node(id: $id) {  # how pages_nested_useUserTodosPagesQuery finds its entity",
          "pages_nested_useUserTodosPagesQuery: id  # how pages_nested_useUserTodosPagesQuery finds its entity",
          "pages_nested_RootTodosQuery: todoPages_2e050dfb: todoPages(after: null, first: 10) {  # first page of pages_nested_RootTodos_feedPagesQuery",
          "pages_nested_BoardsQuery: todoPages_2e050dfb: todoPages(after: null, first: 10) {  # first page of pages_nested_BoardTodos_feedPagesQuery",
          "pages_nested_MineQuery: todoPages_de729563: todoPages(after: null, first: 3, status: OPEN) {  # first page of pages_nested_useUserTodosPagesQuery",
        ]
      `);
      for (const operation of operations)
        expect(operation.annotated?.replace(/ {2}# .*$/gm, '') ?? operation.document).toBe(operation.document);
      expect(
        operations.flatMap((operation) =>
          operation.feed ? [`${operation.name} ${JSON.stringify(operation.feed)}`] : [],
        ),
      ).toMatchInlineSnapshot(`
        [
          "pages_nested_UserTodos_feedPagesQuery {"type":"User","via":"node","parent":"pages_nested_UserTodos_user"}",
          "pages_nested_useUserTodosPagesQuery {"type":"User","via":"node","parent":"pages_nested_useUserTodos_user"}",
          "pages_nested_RootTodos_feedPagesQuery {"type":"Query","via":"root","parent":"pages_nested_RootTodosQuery"}",
          "pages_nested_BoardTodos_feedPagesQuery {"type":"Board","via":"refetchFrom","parent":"pages_nested_BoardTodos_board"}",
        ]
      `);
    });

    it('shows page one and later pages in why', () => {
      const lines = readFileSync(file('pages/nested.tsx'), 'utf8').split('\n');
      const line = lines.findIndex((text) => text.includes('user.todoPages({ first, after })')) + 1;
      const result = why(compiler, file('pages/nested.tsx'), line, lines[line - 1]!.indexOf('user.todoPages') + 1)!;
      expect(result.operations.map((inclusion) => [inclusion.operation.name, inclusion.path.join('.')]))
        .toMatchInlineSnapshot(`
        [
          [
            "pages_nested_UserTodos_feedPagesQuery",
            "node_ddac779b.todoPages_6ff4bf27",
          ],
          [
            "pages_nested_ProfileQuery",
            "viewer.todoPages_6ff4bf27",
          ],
          [
            "pages_nested_AuthorsQuery",
            "todos_63f06fd0.author.todoPages_6ff4bf27",
          ],
        ]
      `);
    });

    it('reports what a nested feed cannot compile', () => {
      const { diagnostics } = compiler.transform(file('pages/nestedErrors.tsx'))!;
      // One diagnostic for each mistake: no TACTIQL1001 for reads of a source that is not traced.
      expect(
        diagnostics
          .map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message}`)
          .sort(),
      ).toMatchInlineSnapshot(`
        [
          "17:18 TACTIQL1166 refetchFrom must return the Board the list belongs to, read from the query it is given, and returns User. Read it by a root field: refetchFrom: (query) => query.board({ ... }).",
          "25:107 TACTIQL1167 "status" is not something the parent can supply, and the first page of this list is part of the parent's query: values the page function captures are what a fragment argument may be, props of Filtered, literals, or values every query computes for itself. A list filtered by local state is its own query: startPages((query, after = null) => …).",
          "31:63 TACTIQL1168 The page parameter "after" needs a literal default: the first page is part of the parent's query with the page parameter at its default, which is written into that document, and "start()" is not a literal. Write (user, after: string | null = null) => ... for a cursor, = 0 for an offset.",
          "37:27 TACTIQL1169 "current" is not schema data Picked received, so startPages() cannot read its first page from the query it comes from. Pass a parameter or prop typed with a schema type (issue: Issue), data from startQuery() in Picked, or the query root; for a list of its own, leave it out: startPages((query, after = null) => query.field({ ..., after }), next).",
          "43:116 TACTIQL1170 The page function reads "viewer", data from outside its first parameter ("user"): page one is read where the function reads user, and later pages from user read again, so "viewer" is in neither. Here it is where the list starts (after ?? viewer.name), and page one is part of the parent's query, which cannot start at a value of its own response: start the list as a query of its own, startPages((query, after = null) => ...), with the value as a prop.",
        ]
      `);
    });

    it('reads later pages of a feed without a key lookup by the path each parent took', () => {
      const result = compiler.transform(file('derived/derived.tsx'))!;
      expect(result.diagnostics).toEqual([]);
      // The feed's own pages operation is never sent: each parent's route has one.
      expect(result.operations.map((operation) => operation.name).sort()).toEqual([
        'derived_AfterBoardQuery',
        'derived_AfterBoard_DerivedTodos_feedPagesQuery',
        'derived_NamedBoardQuery',
        'derived_NamedBoard_DerivedTodos_feedPagesQuery',
        'derived_PinnedBoardQuery',
        'derived_PinnedBoard_DerivedTodos_feedPagesQuery',
        'derived_TwoBoardsQuery',
        'derived_TwoBoards_1_DerivedTodos_feedPagesQuery',
        'derived_TwoBoards_2_DerivedTodos_feedPagesQuery',
        'derived_ViewerBoardQuery',
        'derived_ViewerBoard_DerivedTodos_feedPagesQuery',
      ]);
      const operation = (name: string) => result.operations.find((candidate) => candidate.name === name)!;
      expect(operation('derived_NamedBoard_DerivedTodos_feedPagesQuery').document).toMatchInlineSnapshot(`
        "query derived_NamedBoard_DerivedTodos_feedPagesQuery($after: String, $name: String!) {
          board_023fdf6d: board(name: $name) {
            __typename
            todoPages_2e050dfb: todoPages(after: $after, first: 10) {
              __typename
              edges {
                __typename
                node {
                  __typename
                  text
                }
              }
              pageInfo {
                __typename
                endCursor
              }
            }
          }
        }
        "
      `);
      expect(operation('derived_NamedBoard_DerivedTodos_feedPagesQuery').feed).toEqual({
        type: 'Board',
        via: 'path',
        parent: 'derived_NamedBoardQuery',
        path: 'board(name: $name)',
      });
      // A parent's variable named like one of the feed's is renamed, and bound to the parent's.
      const after = operation('derived_AfterBoard_DerivedTodos_feedPagesQuery');
      expect(after.variables.map((variable) => `${variable.name}: ${variable.type}`)).toEqual([
        'after: String',
        'after_: String!',
      ]);
      expect(after.document).toContain('board_0c9b8413: board(name: $after_)');
      // Nullable steps, and a type condition on the last one.
      expect(operation('derived_ViewerBoard_DerivedTodos_feedPagesQuery').document).toContain(
        'viewer {\n    __typename\n    board {\n      __typename\n      todoPages_2e050dfb',
      );
      expect(operation('derived_PinnedBoard_DerivedTodos_feedPagesQuery').document).toContain(
        'pinned {\n    __typename\n    ... on Board {\n      __typename\n      todoPages_2e050dfb',
      );
      expect(operation('derived_PinnedBoard_DerivedTodos_feedPagesQuery').feed?.path).toBe('pinned on Board');
      // Two occurrences in one query: a route each.
      expect(operation('derived_TwoBoards_1_DerivedTodos_feedPagesQuery').document).toContain('board(name: "a")');
      expect(operation('derived_TwoBoards_2_DerivedTodos_feedPagesQuery').document).toContain('board(name: "b")');
      // The parent's artifact carries its routes: the path, the pages operation and the variables it binds.
      const artifact = (name: string) =>
        JSON.parse(new RegExp(`const \\$tactiql_${name} = (\\{.*?\\});(?:const|import| )`).exec(result.code!)![1]!);
      const named = artifact('derived_NamedBoardQuery');
      expect(named.routes).toHaveLength(1);
      expect(named.routes[0]).toMatchObject({
        feed: 'derived_DerivedTodos_feedPagesQuery',
        path: ['board_023fdf6d'],
        bind: { name: 'name' },
      });
      expect(named.routes[0].pages).toMatchObject({
        name: 'derived_NamedBoard_DerivedTodos_feedPagesQuery',
        id: operation('derived_NamedBoard_DerivedTodos_feedPagesQuery').id,
        feed: { path: ['board_023fdf6d'], keys: [], type: 'Board', via: 'path' },
        lists: [['board_023fdf6d', 'todoPages_2e050dfb', 'edges']],
      });
      expect(artifact('derived_AfterBoardQuery').routes[0].bind).toEqual({ after_: 'after' });
      expect(artifact('derived_TwoBoardsQuery').routes.map((route: { path: string[] }) => route.path)).toEqual([
        ['board_3f5b4dae'],
        ['board_16cde7cd'],
      ]);
      expect(artifact('derived_DerivedTodos_feedPagesQuery')).toEqual({
        kind: 'query',
        name: 'derived_DerivedTodos_feedPagesQuery',
        feed: { path: [], keys: [], type: 'Board', via: 'path' },
      });
      // The manifest has the routes' pages operations, and not the feed's own.
      const { manifest, operations, unsent } = compiler.check([file('derived/derived.tsx')]);
      expect(operation('derived_NamedBoard_DerivedTodos_feedPagesQuery').id in manifest).toBe(true);
      expect(operations.map((candidate) => candidate.name)).not.toContain('derived_DerivedTodos_feedPagesQuery');
      expect(
        unsent.find((candidate) => candidate.name === 'derived_DerivedTodos_feedPagesQuery')?.sentBy.sort(),
      ).toEqual([
        'derived_AfterBoard_DerivedTodos_feedPagesQuery',
        'derived_NamedBoard_DerivedTodos_feedPagesQuery',
        'derived_PinnedBoard_DerivedTodos_feedPagesQuery',
        'derived_TwoBoards_1_DerivedTodos_feedPagesQuery',
        'derived_TwoBoards_2_DerivedTodos_feedPagesQuery',
        'derived_ViewerBoard_DerivedTodos_feedPagesQuery',
      ]);
    });

    it('reads later pages by the path in native fragment-arguments mode too', () => {
      const result = native.transform(file('derived/derived.tsx'))!;
      expect(result.diagnostics).toEqual([]);
      const pages = result.operations.find(
        (operation) => operation.name === 'derived_NamedBoard_DerivedTodos_feedPagesQuery',
      )!;
      // The route's pages operation spreads no fragment: what the client sends is what is persisted.
      expect(pages.persistedDocument.trim()).toBe(pages.sent.trim());
      expect(pages.document).toBe(
        compiler.transform(file('derived/derived.tsx'))!.operations.find((operation) => operation.name === pages.name)!
          .document,
      );
    });

    it('reports a path the compiler cannot replay at the feed, naming the hop', () => {
      const { diagnostics } = compiler.transform(file('derived/derivedErrors.tsx'))!;
      expect(
        diagnostics
          .map(
            (diagnostic) =>
              `${relative(root, diagnostic.file)}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message}`,
          )
          .sort(),
      ).toMatchInlineSnapshot(`
        [
          "src/derived/derived.tsx:5:16 TACTIQL1165 Later pages of this list are read from Board again, and derivedErrors_ListedBoardsQuery reaches it by a path the compiler cannot replay: boards is a list, so the path does not say which item the entity is. Board does not implement Node with a node(id:) query field, and the config names no field for it. Add one to tactiql.config.ts, refetch: { Board: 'board' } (a Query field that returns Board and takes its key fields as arguments), or give the call one, { refetchFrom: (query) => query.board({ name: board.name }) }.",
          "src/derived/derived.tsx:5:16 TACTIQL1165 Later pages of this list are read from Board again, and derivedErrors_MaybeBoardQuery reaches it by a path the compiler cannot replay: the Board at board(name: $name) is read under @include or @skip, so the request may not have read it. Board does not implement Node with a node(id:) query field, and the config names no field for it. Add one to tactiql.config.ts, refetch: { Board: 'board' } (a Query field that returns Board and takes its key fields as arguments), or give the call one, { refetchFrom: (query) => query.board({ name: board.name }) }.",
          "src/derived/derived.tsx:5:16 TACTIQL1165 Later pages of this list are read from Board again, and derivedErrors_NodeBoardQuery reaches it by a path the compiler cannot replay: node.board is read under a type condition (... on User) before the entity. Board does not implement Node with a node(id:) query field, and the config names no field for it. Add one to tactiql.config.ts, refetch: { Board: 'board' } (a Query field that returns Board and takes its key fields as arguments), or give the call one, { refetchFrom: (query) => query.board({ name: board.name }) }.",
        ]
      `);
      // The parent's query is named where it is.
      expect(
        diagnostics[0]!.related?.map((related) => `${relative(root, related.file)}:${related.line} ${related.message}`),
      ).toMatchInlineSnapshot(`
        [
          "src/derived/derivedErrors.tsx:6 derivedErrors_ListedBoardsQuery reaches the Board by boards",
        ]
      `);
    });

    it('compiles insert: { into: feed } of a nested feed as of any feed', () => {
      const { code, diagnostics } = compiler.transform(file('pages/nestedInsert.tsx'))!;
      expect(diagnostics).toEqual([]);
      expect(code).toContain('insert: { into: { feed: feed, type: "Todo", edge: "TodoEdge" }');
    });

    it('compiles remove: { from: feed, value } of a nested and a root feed as insert.into is, and a const that holds a list read from query data', () => {
      const { code, diagnostics, operations } = compiler.transform(file('executors/removeFrom.tsx'))!;
      expect(diagnostics).toEqual([]);
      // A const that holds a root list read from query data is followed to its read, as insert.into's is.
      const local = compiler.transform(file('executors/removeFromErrors.tsx'))!;
      expect(local.diagnostics).toEqual([]);
      expect(local.code).toMatch(
        /remove: \{ from: \{ parent: null, key: "todos_\w+", type: "Todo", args: \{"limit":10\} \}, value: todos\[index\]! \}/,
      );
      expect(code!.match(/remove: \{ from: \{ feed: feed, type: "Todo", edge: "TodoEdge" \}/g)).toHaveLength(2);
      // The key fields of what is removed are selected where it is read.
      for (const name of ['removeFrom_UserTodosRemove_feedPagesQuery', 'removeFrom_RootTodosRemove_feedPagesQuery']) {
        const document = operations.find((operation) => operation.name === name)?.document ?? '';
        expect(document).toMatch(/node \{[^}]*\bid\b/);
      }
    });

    it("reads a type again through the config's refetch field", async () => {
      const configured = await Compiler.create(
        resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false, refetch: { Board: 'board' } }),
      );
      try {
        const result = configured.transform(file('pages/nestedErrors.tsx'))!;
        expect(result.diagnostics.filter((diagnostic) => diagnostic.line === 9)).toEqual([]);
        const pages = result.operations.find((operation) => operation.name === 'nestedErrors_NoPath_feedPagesQuery')!;
        expect(pages.document).toMatchInlineSnapshot(`
          "query nestedErrors_NoPath_feedPagesQuery($name: String!, $after: String) {
            board_023fdf6d: board(name: $name) {
              __typename
              name
              todoPages_2e050dfb: todoPages(after: $after, first: 10) {
                __typename
                pageInfo {
                  __typename
                  endCursor
                }
              }
            }
          }
          "
        `);
        expect(pages.feed).toEqual({ type: 'Board', via: 'config:board', parent: 'nestedErrors_NoPath_board' });
      } finally {
        configured.close();
      }
    });

    it('rejects a config refetch field that does not fit the schema', async () => {
      await expect(
        Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, refetch: { Board: 'boards' } })),
      ).rejects.toThrowErrorMatchingInlineSnapshot(
        `[Error: tactiql: TACTIQL1171 the config's refetch does not fit the schema. refetch: { Board: 'boards' }: Query.boards returns a list, [Board!]!, not one Board. Each entry names a Query field that returns the type and takes its key fields as arguments.]`,
      );
    });
  });
}
