/**
 * The codes from TACTIQL1040: what each means and the recipes that fix it.
 */
import type { CodeInfo } from './diagnostics.ts';
import { hops, page, ROW, withTodo } from './registry-setups.ts';

/**
 * The registry's entries for TACTIQL1040 to TACTIQL1099, in the registry's order (27 codes): what
 * each code means and how to fix it. `entries` in diagnostics.ts joins this file with the other
 * registry-*.ts files.
 */
export const registry1040 = {
  TACTIQL1040: {
    title: 'Component passes too many props on for the query to follow',
    rule: 'Pass a child\'s argument from the component that starts the query',
    explanation:
      'A prop that a child uses in a field argument is followed through every component that passes it on. A component ' +
      'that hands many different parts of its props to the components it renders multiplies the combinations, so past a ' +
      'limit they are no longer followed: conditions are then fetched regardless, but an argument value has to be known.',
    recipes: [
      {
        id: 'pass-from-start',
        title: 'Compute the value in the component that starts the query, and render the child that reads it from there',
        before: 'function Many({ todo, p }: Props) {\n  // ...32 other parts of p passed on\n  return <Comments todo={todo} first={p.first} />;\n}',
        after: 'export function Page(props: Props) {\n  const todo = startQuery().todo({ id: \'1\' });\n  return todo && <>{<Many todo={todo} p={props} />}<Comments todo={todo} first={props.first} /></>;\n}',
      },
    ],
  },
  TACTIQL1055: {
    title: 'Cannot see which function is passed for a callback that gets schema data',
    rule: 'Pass a function written here or declared in the project',
    explanation:
      'A function passed to a project component or function that calls it with schema data (`onSelect={(todo) => ...}`, ' +
      '`renderItem={renderRow}`) reads fields the query must fetch: the compiler finds those functions from where the ' +
      'callback is called, through every call of the component and every component that passes the callback on. A ' +
      'function picked at runtime (`props.handlers[kind]`), handed over in a spread the compiler cannot follow, passed to a ' +
      'component called through a variable or a wrapper written in the project, or passed on through too many components ' +
      'cannot be found that way, so what it reads would not be fetched. Nor can a function in the items of a list the code ' +
      'calls with schema data (`columns.map((column) => column.cell(todo))`) when the list is not a `const` holding a list ' +
      'written out that nothing adds to, or a list of another module handed to a table that calls its functions. A call with ' +
      'schema data of a function that may be one of several (`cells[key](todo)`) selects what each reads; one whose functions ' +
      'the compiler cannot follow (returned by a call, held in a `Map`, given to a callback by a function of the project) is ' +
      'this error, rather than a call of the first of them. A function of the project run through `.call()`, `.apply()` with ' +
      'a list written out, or `.bind()` whose result is only called is followed as the call it is; schema data handed as ' +
      '`this`, an `.apply()` list whose items cannot be seen, or what `.bind()` returns handed on is this error.',
    recipes: [
      {
        id: 'write-loader-in-place',
        when: 'A component lazy() or dynamic() makes is given schema data, and the compiler cannot read its loader',
        title: 'Write the loader with the path written out',
        before: "const path = '../soundness/pickedLazy';\nconst Widget = lazy(() => import(path).then((module) => ({ default: module.LazyWidget })));",
        after: "const Widget = lazy(() => import('../soundness/pickedLazy').then((module) => ({ default: module.LazyWidget })));",
        setup: "import { lazy } from 'react';\n{{recipe}}\nexport function List() {\n  return startQuery().todos({ limit: 2 }).map((todo) => <Widget key={todo.id} todo={todo} />);\n}",
        reads: ['Todo.done'],
      },
      {
        id: 'context-at-module-level',
        when: 'A provider a function of the project made with the context inside it is given schema data',
        title: 'Make the context with createContext() at the top level of the module, and read it with useContext()',
        before: "function createSafeContext<V>() {\n  const Context = createContext<V | null>(null);\n  const use = () => {\n    const value = useContext(Context);\n    if (value === null) throw new Error('no provider');\n    return value;\n  };\n  return [Context.Provider, use] as const;\n}\nconst [RowProvider, useRow] = createSafeContext<Todo>();\nfunction Owner() {\n  return <p>{useRow().text}</p>;\n}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <RowProvider value={todo}><Owner /></RowProvider>;\n}",
        after: "const RowContext = createContext<Todo | null>(null);\nfunction Owner() {\n  const row = useContext(RowContext);\n  return <p>{row?.text}</p>;\n}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <RowContext.Provider value={todo}><Owner /></RowContext.Provider>;\n}",
        setup: "import { createContext, useContext } from 'react';\n{{recipe}}",
        reads: ['Todo.text'],
      },
      {
        id: 'const-before-export',
        when: 'The functions are members of an object another module exports as default, written in the export',
        title: 'Declare the object in a const, and export that',
        before: 'export default { summary: (todo: Todo) => todo.text };',
        after: 'const formats = { summary: (todo: Todo) => todo.text };\nexport default formats;',
      },
      {
        id: 'drop-the-holder-type',
        when: 'A component is picked from a list or object written out whose const is typed (`ComponentType<P>[]`)',
        title: 'Drop the type of the list, so the components written in it are what it holds',
        before: 'const steps: ComponentType<{ todo: Todo }>[] = [TextStep];',
        after: 'const steps = [TextStep];',
        setup: "import type { ComponentType } from 'react';\nfunction TextStep({ todo }: { todo: Todo }) {\n  return <p>{todo.text}</p>;\n}\n{{recipe}}\n" +
          "export function Page({ i }: { i: number }) {\n  const todo = startQuery().todo({ id: '1' });\n  const Step = steps[i]!;\n  return todo && <Step todo={todo} />;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'pass-function-written',
        when: 'The function passed is picked at runtime, or returned by a call',
        title: 'Pass a function written here, which calls the one picked with what it needs',
        before: '<Row todo={todo} onSelect={handlers[kind]!} />',
        after: '<Row todo={todo} onSelect={(picked) => handlers[kind]!(picked.id)} />',
        setup: ROW + 'export function Page({ handlers, kind }: { handlers: Record<string, (id: string) => void>; kind: string }) {\n' +
          "  const todo = startQuery().todo({ id: '1' });\n  return todo && {{recipe}};\n}",
        reads: ['Todo.id'],
      },
      {
        id: 'pass-callback-explicitly',
        when: 'The callback is in an object spread into the props that the compiler cannot see into',
        title: 'Pass the callback explicitly after the spread',
        before: '<Row todo={todo} {...getHandlers()} />',
        after: '<Row todo={todo} {...getHandlers()} onSelect={(picked) => select(picked.id)} />',
        setup: ROW + 'declare function getHandlers(): { onSelect: (todo: Todo) => void };\ndeclare function select(id: string): void;\n' + withTodo(),
        reads: ['Todo.id'],
      },
      {
        id: 'render-component-name',
        when: 'The component that calls the callback is rendered through a variable or a wrapper',
        title: 'Render the component by its name',
        before: '<Alias todo={todo} onSelect={(picked) => select(picked.id)} />',
        after: '<Row todo={todo} onSelect={(picked) => select(picked.id)} />',
        setup: ROW + 'const Alias = Row;\ndeclare function select(id: string): void;\n' + withTodo(),
        reads: ['Todo.id'],
      },
      {
        id: 'call-function-list',
        when: 'The function called with the data is returned by a library call',
        title: 'Call the function where its list or object is, by its key',
        before: 'String(pickFrom(cells, key)(todo))',
        after: 'String(cells[key](todo))',
        setup: 'const cells = { text: (todo: Todo) => todo.text, done: (todo: Todo) => todo.done };\n' +
          'declare function pickFrom<T>(holder: Record<string, T>, key: string): T;\n' +
          "export function Page({ key }: { key: keyof typeof cells }) {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{{{recipe}}}</p>;\n}",
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'write-the-function',
        when: "The function is one a library makes from a path or a pattern (lodash's matches, property, matchesProperty)",
        title: 'Write the function here, reading the fields it needs by name',
        before: 'startQuery().todos({ limit: 10 }).filter(matches({ done: true }))',
        after: 'startQuery().todos({ limit: 10 }).filter((todo) => todo.done)',
        setup: "import { matches } from 'lodash';\nexport function Page() {\n  return <p>{{{recipe}}.length}</p>;\n}",
        reads: ['Todo.done'],
      },
      {
        id: 'keep-a-key',
        when: 'The function is kept in state, a ref or a Map that is changed or handed on',
        title: 'Keep a key, and pick the function from an object written out',
        before: 'const ref = useRef(renders.text);\n  useEffect(() => keep(ref), []);\n  return todo && <p>{ref.current(todo)}</p>;',
        after: "const kind = useRef<keyof typeof renders>('text');\n  useEffect(() => keep(kind), []);\n  return todo && <p>{renders[kind.current](todo)}</p>;",
        setup: 'const renders = { text: (todo: Todo) => todo.text, done: (todo: Todo) => String(todo.done) };\n' +
          'declare function keep(ref: { current: unknown }): void;\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  {{recipe}}\n}",
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'render-each-by-name',
        when: 'A JSX tag may be one of several components (picked at runtime, made by lazy() or another library function)',
        title: 'Render each component by its name where it is picked',
        before: 'const Widget = pick(widgets, kind);\nreturn <Widget todo={todo} />;',
        after: "return kind === 'done' ? <DoneWidget todo={todo} /> : <TextWidget todo={todo} />;",
        setup: 'function DoneWidget({ todo }: { todo: Todo }) {\n  return <p>{String(todo.done)}</p>;\n}\n' +
          'function TextWidget({ todo }: { todo: Todo }) {\n  return <p>{todo.text}</p>;\n}\n' +
          "const widgets = new Map([['done', DoneWidget], ['text', TextWidget]]);\ndeclare function pick<T>(from: Map<string, T>, key: string): T;\n" +
          "export function Page({ kind }: { kind: string }) {\n  const todo = startQuery().todo({ id: '1' });\n  if (!todo) return null;\n  {{recipe}}\n}",
        reads: ['Todo.done', 'Todo.text'],
      },
      {
        id: 'render-typed-component',
        when: 'A JSX tag is what a function typed any returns (an import that does not resolve, a module without types)',
        title: 'Render each component by its name, or give the function a type',
        before: 'const Widget = choose(flag ? TextWidget : DoneWidget);\nreturn <Widget todo={todo} />;',
        after: 'return flag ? <TextWidget todo={todo} /> : <DoneWidget todo={todo} />;',
        setup: 'function DoneWidget({ todo }: { todo: Todo }) {\n  return <p>{String(todo.done)}</p>;\n}\n' +
          'function TextWidget({ todo }: { todo: Todo }) {\n  return <p>{todo.text}</p>;\n}\n' +
          'const choose: any = (component: unknown) => component;\n' +
          "export function Page({ flag }: { flag: boolean }) {\n  const todo = startQuery().todo({ id: '1' });\n  if (!todo) return null;\n  {{recipe}}\n}",
        reads: ['Todo.done', 'Todo.text'],
      },
      {
        id: 'bind-in-function',
        when: 'Schema data is bound to a function with .bind(), and what it returns is handed on rather than called there',
        title: 'Call the function with the data in a function written there',
        before: 'const run = show.bind(null, todo);',
        after: 'const run = () => show(todo);',
        setup: 'function show(todo: Todo) {\n  return todo.text;\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  if (!todo) return null;\n  {{recipe}}\n  return <button onClick={run}>Show</button>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'call-directly',
        when: 'The function is called through .apply() with a list whose items the compiler cannot see',
        title: 'Call the function directly',
        before: 'cells.text.apply(undefined, [todo].slice(0, 1) as [Todo])',
        after: 'cells.text(todo)',
        setup: 'const cells = { text: (todo: Todo) => todo.text };\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{{{recipe}}}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'write-holder-out',
        when: 'The list or object holding the functions is added to or changed after it is declared',
        title: 'Write every function where the list or object is declared, and make another one to add more',
        before: 'const columns = [{ cell: (todo: Todo) => todo.text as unknown }];\ncolumns.push({ cell: (todo: Todo) => todo.done });',
        after: 'const base = [{ cell: (todo: Todo) => todo.text as unknown }];\nconst columns = [...base, { cell: (todo: Todo) => todo.done as unknown }];',
        setup: '{{recipe}}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{columns.map((column) => String(column.cell(todo)))}</p>;\n}",
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'declare-method-in-class',
        when: 'The method called is put on the value after it is made, by a prototype, a getter or a function written there that the compiler does not follow',
        title: 'Declare the method in a class and make an instance of it',
        before: 'const r = new Base();\nObject.setPrototypeOf(r, loadPrototype());',
        after: 'class Done extends Base {\n    override render(todo: Todo) {\n      return todo.done;\n    }\n  }\n  const r = new Done();',
        setup: 'class Base {\n  render(todo: Todo): unknown {\n    return todo.text;\n  }\n}\ndeclare function loadPrototype(): Base;\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  if (!todo) return null;\n  {{recipe}}\n  return <p>{String(r.render(todo))}</p>;\n}",
        reads: ['Todo.done'],
      },
      {
        id: 'const-written-list',
        when: 'The list holding the functions is not a const of the project with its items written out',
        title: 'Hold the functions in a const list written out, or pass one written here',
        before: '<Table todo={todo} columns={getColumns()} />',
        after: '<Table todo={todo} columns={[{ cell: (t) => t.text }]} />',
        setup: 'type Column = { cell: (todo: Todo) => unknown };\n' +
          'function Table({ todo, columns }: { todo: Todo; columns: readonly Column[] }) {\n' +
          '  return <tr>{columns.map((column) => <td>{String(column.cell(todo))}</td>)}</tr>;\n}\n' +
          'declare function getColumns(): Column[];\n' + withTodo(),
        reads: ['Todo.text'],
      },
      {
        id: 'pass-fewer-times',
        when: 'The callback is passed on through more than 8 components or functions before it is called',
        title: 'Pass the callback on fewer times: render the component that calls it nearer to where it is written',
        before: 'function Row4({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {\n  return <Row5 todo={todo} onSelect={onSelect} />;\n}',
        after: 'function Row4({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {\n  return <Row9 todo={todo} onSelect={onSelect} />;\n}',
        setup: hops + 'declare function select(id: string): void;\n' + withTodo().replace('{{recipe}}', '<Row0 todo={todo} onSelect={(picked) => select(picked.id)} />'),
        reads: ['Todo.id', 'Todo.text'],
      },
      {
        id: 'call-items-here',
        when: 'A list of another module is handed to a function out of sight that calls its functions with the data',
        title: 'Call the functions of its items here, where the data is, and hand on the results',
        before: 'renderTable(todos, columns)',
        after: 'renderRows(todos.map((todo) => columns.map((column) => column.cell(todo))))',
        setup: "import { columns } from './columns';\n" +
          'declare function renderTable<T>(rows: T[], columns: { title: string; cell: (row: T) => unknown }[]): string;\n' +
          'declare function renderRows(rows: unknown[][]): string;\n' +
          'export function Page() {\n  const todos = startQuery().todos({ limit: 2 });\n  return {{recipe}};\n}',
        reads: ['Todo.text', 'Todo.done'],
      },
    ],
  },
  TACTIQL1056: {
    title: 'A callback returns data it does not get through its parameters',
    rule: 'A callback returns data from its parameters',
    explanation:
      'When a component calls a callback and reads the result (`props.pick(todos).text`), those reads are added to what ' +
      'the component passed to the callback, which works when every function passed for it returns data it was called ' +
      'with (`(todos) => todos[0]`). A function that returns other data (from its own query, a variable around it, a ' +
      'function out of sight) returns something the component\'s reads cannot be added to.',
    recipes: [
      {
        id: 'return-from-parameters',
        when: 'A callback returns data it does not get through its parameters, and its result is read where it is called',
        title: 'Return data from what the callback is called with',
        before: "function Picker({ todos, pick }: { todos: Todo[]; pick: (all: Todo[]) => Todo | undefined }) {\n  return <b>{pick(todos)?.text}</b>;\n}\n" +
          'export function Page({ selected }: { selected: Todo }) {\n  const todos = startQuery().todos({ limit: 3 });\n  return <Picker todos={todos} pick={() => selected} />;\n}',
        after: "function Picker({ todos, pick }: { todos: Todo[]; pick: (all: Todo[]) => Todo | undefined }) {\n  return <b>{pick(todos)?.text}</b>;\n}\n" +
          'export function Page({ selectedId }: { selectedId: string }) {\n  const todos = startQuery().todos({ limit: 3 });\n  return <Picker todos={todos} pick={(all) => all.find((todo) => todo.id === selectedId)} />;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'read-in-callback',
        when: 'The callback has the data it means to return, and the caller only shows what it reads of it',
        title: 'Read the fields in the callback, and return what it reads',
        before: "function Picker({ todos, pick }: { todos: Todo[]; pick: (all: Todo[]) => Todo | undefined }) {\n  return <b>{pick(todos)?.text}</b>;\n}\n" +
          'function Page({ selected }: { selected: Todo }) {\n  const todos = startQuery().todos({ limit: 3 });\n  return <Picker todos={todos} pick={() => selected} />;\n}\n' +
          "export function Root() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Page selected={todo} />;\n}",
        after: "function Picker({ todos, pick }: { todos: Todo[]; pick: (all: Todo[]) => string | undefined }) {\n  return <b>{pick(todos)}</b>;\n}\n" +
          'function Page({ selected }: { selected: Todo }) {\n  const todos = startQuery().todos({ limit: 3 });\n  return <Picker todos={todos} pick={() => selected.text} />;\n}\n' +
          "export function Root() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Page selected={todo} />;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1060: {
    title: 'startPages() is not given two inline functions',
    topic: 'pagination',
    rule: 'Write both functions inline',
    explanation:
      'The compiler builds the query of a paginated list from the page function, and computes its variables per page from ' +
      'the page parameter, so it has to see the function itself. The second function says which page comes next; the runtime ' +
      'runs it on every page it loads.',
    recipes: [
      {
        id: 'write-both-inline',
        title: 'Write both functions inline',
        before: 'startPages((query, after: string | null = null) => query.todoPages({ first: 10, after }), next)',
        after: 'startPages(\n  (query, after: string | null = null) => query.todoPages({ first: 10, after }),\n' +
          '  (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),\n)',
        setup: 'declare const next: (page: { pageInfo: { endCursor: string | null } }) => string | null;\n' +
          'export function Feed() {\n  const feed = {{recipe}};\n  return <p>{feed.pages.length}</p>;\n}',
        reads: ['PageInfo.endCursor'],
      },
    ],
  },
  TACTIQL1061: {
    title: 'An operation is started inside a startPages() function',
    topic: 'pagination',
    rule: 'Start other operations in the component',
    explanation:
      'The functions of startPages() run once per page, while rendering. Every page is read from the one query the page ' +
      'function is given, so starting another query, a mutation or a subscription there would start one per page.',
    recipes: [
      {
        id: 'start-in-component',
        title: 'Start the other operation in the component, and read the page from the query the page function is given',
        before: 'const feed = startPages((query, after: string | null = null) => {\n  const viewer = startQuery().viewer;\n  return { list: query.todoPages({ first: 10, after }), name: viewer?.name };\n}, (page) => (page.list.pageInfo.hasNextPage ? page.list.pageInfo.endCursor : null));\nreturn <p>{feed.pages.length}</p>;',
        after: 'const viewer = startQuery().viewer;\nconst feed = startPages((query, after: string | null = null) => query.todoPages({ first: 10, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null));\nreturn <p>{viewer?.name}{feed.pages.length}</p>;',
        setup: 'export function Feed() {\n  {{recipe}}\n}',
        reads: ['User.name', 'PageInfo.endCursor'],
      },
    ],
  },
  TACTIQL1062: {
    title: 'The query root of a page is used other than to read from it',
    topic: 'pagination',
    rule: 'Read fields from a query root where it is given',
    explanation:
      'The page function is given the query root of one page. What it returns is the page, and the fields read from the root ' +
      'are what gets fetched; the root itself handed on or kept elsewhere would be the data of one page, read where the compiler ' +
      'does not follow it.',
    recipes: [
      {
        id: 'read-from-root',
        title: 'Read the fields in the page function, and return them',
        before: '(query, after: string | null = null) => ({ query, after })',
        after: '(query, after: string | null = null) => query.todoPages({ first: 10, after })',
        setup: 'export function Feed() {\n  const feed = startPages({{recipe}}, () => null);\n  return <p>{feed.pages.length}</p>;\n}',
        reads: ['Query.todoPages'],
      },
    ],
  },
  TACTIQL1063: {
    title: 'A startPages() function has a shape the runtime cannot call',
    topic: 'pagination',
    rule: 'Page functions are plain, synchronous, of at most two parameters',
    explanation:
      'The page function is called as (query, pageParameter) and the second function as (page, pageParameter), once per page, ' +
      'while rendering. Rest parameters, more parameters, async functions and generators do not fit that.',
    recipes: [
      {
        id: 'plain-function',
        title: 'Take the query and the page parameter, and return synchronously',
        before: 'async (query, after: string | null = null) => query.todoPages({ first: 10, after })',
        after: '(query, after: string | null = null) => query.todoPages({ first: 10, after })',
        setup: 'export function Feed() {\n  const feed = startPages({{recipe}}, () => null);\n  return <p>{feed.pages.length}</p>;\n}',
        reads: ['Query.todoPages'],
      },
    ],
  },
  TACTIQL1064: {
    title: 'The page function reads nothing from its query',
    topic: 'pagination',
    rule: 'Return from a page function what it reads',
    explanation:
      'Each page is one run of the query the page function reads from. A page function that returns nothing read from its ' +
      'query leaves nothing to fetch.',
    recipes: [
      {
        id: 'return-page-reads',
        title: 'Return what the page reads from the query',
        before: '(query, offset = 0) => offset',
        after: '(query, offset = 0) => query.todos({ limit: 10, offset })',
        setup: 'export function Feed() {\n  const feed = startPages({{recipe}}, () => null);\n  return <p>{feed.pages.length}</p>;\n}',
        reads: ['Query.todos'],
      },
    ],
  },
  TACTIQL1065: {
    title: 'The page parameter holds schema data',
    topic: 'pagination',
    rule: 'Make the page parameter a cursor, an offset or an id',
    explanation:
      'The page parameter becomes variables of the query that fetches each page, so it has to be something the server takes ' +
      'to find a page: a cursor, an offset or an id. Schema data cannot be sent as a variable.',
    recipes: [
      {
        id: 'pass-cursor',
        title: 'Pass the cursor or the id instead of the object',
        before: 'startPages((query, after: Todo | null = null) => query.todoPages({ first: 10, after: after?.id }), (page) => page.edges.at(-1)?.node)',
        after: 'startPages((query, after: string | null = null) => query.todoPages({ first: 10, after }), (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null))',
        setup: 'export function Feed() {\n  const feed = {{recipe}};\n  return <p>{feed.pages.length}</p>;\n}',
        reads: ['PageInfo.endCursor'],
      },
    ],
  },
  TACTIQL1066: {
    title: 'refetch(), errorsOf(), isStale() or isRefreshing() is not given what startQuery() or startPages() returned',
    topic: 'pagination',
    rule: 'Give the helpers what startQuery() or startPages() returned',
    explanation:
      'refetch() runs the query that returned its argument again, and errorsOf(), isStale() and isRefreshing() tell of that ' +
      'query. The runtime knows which one only for the value startQuery() or startPages() returned (or a hook returned of it). ' +
      'Data read from a query, or received by a component, cannot tell which query it came from.',
    recipes: [
      {
        id: 'refetch-query',
        title: 'Refetch the query where it starts, and pass a callback down to a child that refreshes it',
        before: 'const todo = startQuery().todo({ id: \'1\' });\nreturn <button onClick={() => todo && refetch(todo)}>{todo?.text}</button>;',
        after: 'const query = startQuery();\nconst todo = query.todo({ id: \'1\' });\nreturn <button onClick={() => refetch(query)}>{todo?.text}</button>;',
        setup: 'export function Page() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1070: {
    title: 'The optimistic value, remove or insert is not written where the compiler can read it',
    topic: 'mutations',
    rule: 'Write the value and options as literals in the call',
    explanation:
      'Every field written in an optimistic value is selected by the mutation, so the server answers with its own value for ' +
      'each of them, and the runtime finds each object written in it by its key fields. The compiler has to see the fields: ' +
      'a variable, a spread or a computed key hides them. A spread would also show everything else the object has. The same ' +
      'goes for the options around it, for `optimistic`, `remove` and `insert` alike (the compiler selects the key fields of ' +
      'the objects remove takes, and resolves the list insert names): options in a variable, a spread or a computed name ' +
      'whose type allows one of them could hide it, or replace the one written in the call after the compiler read it. One ' +
      'diagnostic names every option such a place may hold. A computed name the checker types as exactly one name ' +
      "(`const key = 'remove'`) is read as that name. Options whose type has none of them, like { context }, can be spread. " +
      'A value that depends on a condition is written as one: `c ? { ... } : { ... }`, `c ? { ... } : null` or `c && { ... }`, ' +
      'for the whole value, a nested object or an item of a list, each arm a literal the compiler checks alone.',
    recipes: [
      {
        id: 'literal',
        when: 'The optimistic value is a variable or an expression, not an object literal',
        title: "Write the value as a literal, or a condition between literals",
        before: "const patch = todo.done ? { id: todo.id, done: false } : { id: todo.id, done: true };\nmutation.toggleTodo({ id: todo.id }, { optimistic: patch })",
        after: "mutation.toggleTodo({ id: todo.id }, { optimistic: todo.done ? { id: todo.id, done: false } : { id: todo.id, done: true } })",
      },
      {
        id: 'nested-literal',
        when: 'A nested object of the value is a variable, not a literal',
        title: "Write a nested object as a literal, or null",
        before: "mutation.assignTodo({ id: todo.id, userId: user?.id }, { optimistic: { id: todo.id, author: user } })",
        after: "mutation.assignTodo({ id: todo.id, userId: user?.id }, { optimistic: { id: todo.id, author: user ? { id: user.id, name: user.name } : null } })",
      },
      {
        id: 'spread',
        when: 'The value spreads an object',
        title: "Write the fields that change, and the id",
        before: "mutation.toggleTodo({ id: todo.id }, { optimistic: { ...todo, done: !todo.done } })",
        after: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: !todo.done } })",
      },
      {
        id: 'variable',
        when: 'The value is held in a variable or a computed name',
        title: "Write the literal in the call instead of a variable",
        before: "const optimistic = { id: todo.id, done: true };\nmutation.toggleTodo({ id: todo.id }, { optimistic })",
        after: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: true } })",
      },
      {
        id: 'spread-options',
        when: 'The options spread an object whose type may hold optimistic, remove or insert',
        title: "Spread only options without an optimistic value",
        before: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: true }, ...options })",
        after: "mutation.toggleTodo({ id: todo.id }, { context: options.context, optimistic: { id: todo.id, done: true } })",
      },
      {
        id: 'options',
        when: 'The options are a variable or have a computed name',
        title: "Write the options in the call, with plain names",
        before: "const options = { remove: todo };\nmutation.deleteTodo({ id: todo.id }, options)",
        after: "mutation.deleteTodo({ id: todo.id }, { remove: todo })",
      },
    ],
  },
  TACTIQL1071: {
    title: 'An object in the optimistic value has no key fields',
    topic: 'mutations',
    rule: 'Write the key of the object that changes',
    explanation:
      'An optimistic value changes objects that are already on screen, found by their key fields (the keyFields config, `id` ' +
      'by default). An object of a type with key fields changes nothing without them. An object of a type without key ' +
      'fields, like a payload wrapper (`{ issue: Issue }`), is only the way to the keyed objects inside it: it can lead to ' +
      'them, but its own scalar fields are shown nowhere. An object that is being created has no id yet: show it in a list ' +
      'with `insert: { into, value }`.',
    recipes: [
      {
        id: 'key',
        when: 'The object changes one that exists: the mutation takes its key',
        title: "Write the id of the object that changes",
        before: "mutation.renameTodo({ id: todo.id, text }, { optimistic: { text } })",
        after: "mutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text } })",
      },
      {
        id: 'insert-created',
        when: 'The mutation creates the object, which has no id yet',
        title: "Insert an object that is being created",
        before: "mutation.addTodo({ text }, { optimistic: { text, done: false } })",
        after: "mutation.addTodo({ text }, { insert: { into: query.todos({ limit: 10 }), value: { id: temporaryId(), text, done: false, author: null, labels: [] } } })",
      },
      {
        id: 'payload',
        when: 'The object is of a type without key fields (a payload wrapper)',
        title: "Write a payload wrapper as the path to the object inside it",
        before: "mutation.updateIssue({ id, title }, { optimistic: { clientMutationId: '1', issue: { title } } })",
        after: "mutation.updateIssue({ id, title }, { optimistic: { issue: { id, title } } })",
      },
    ],
  },
  TACTIQL1072: {
    title: 'The optimistic value does not say which type its object is',
    topic: 'mutations',
    rule: 'Write the __typename as a literal the field can return',
    explanation:
      'When the mutation returns an interface or a union, the object could be any of its types, and two types can share an ' +
      'id. The runtime finds the objects to change by typename and key fields, so a value for an abstract type writes its ' +
      '`__typename`: a string literal of one of the possible types, or the `__typename` of query data (`subject.__typename`), ' +
      'whose type is the names it can be: the compiler selects the fields for each and checks the value for each. A value ' +
      'typed `string` does not tell it which. A mutation that returns a scalar names the type of each object it changes with a ' +
      'string literal.',
    recipes: [
      {
        id: 'missing',
        when: 'The value of an interface or union has no __typename',
        title: "Write the __typename",
        before: "mutation.pin({ id: item.id }, { optimistic: { id: item.id, pinned: true } })",
        after: "mutation.pin({ id: item.id }, { optimistic: { __typename: 'Todo', id: item.id, pinned: true } })",
      },
      {
        id: 'literal',
        when: 'The __typename is not a string literal',
        title: "Write the __typename as a string literal",
        before: "mutation.pin({ id: item.id }, { optimistic: { __typename: text, id: item.id, pinned: true } })",
        after: "mutation.pin({ id: item.id }, { optimistic: { __typename: 'Todo', id: item.id, pinned: true } })",
      },
      {
        id: 'wrong',
        when: 'The __typename names a type the field cannot return',
        title: "Write a type the field can return",
        before: "mutation.pin({ id: item.id }, { optimistic: { __typename: 'Label', id: item.id, pinned: true } })",
        after: "mutation.pin({ id: item.id }, { optimistic: { __typename: 'Todo', id: item.id, pinned: true } })",
      },
    ],
  },
  TACTIQL1073: {
    title: 'A field with arguments that returns objects with key fields, or one in a patch, is in the optimistic value',
    topic: 'mutations',
    rule: 'Leave the field out',
    explanation:
      'A field that takes arguments has a value per set of arguments. In an optimistic value, one that returns a scalar or an ' +
      'object without key fields can be written: `reactors: { totalCount: n }`, one value for every set of arguments, or ' +
      '`reactors: (args) => ({ totalCount: n })`, a value per set (TACTIQL1370 says which). One that returns objects with key ' +
      'fields returns other objects per set of arguments, which a value cannot pick; in a `patch`, none can be written. ' +
      'The field shows its new value when the mutation returns.',
    recipes: [
      {
        id: 'arguments',
        title: "Leave the field out",
        before: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: true, comments: [] } })",
        after: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: true } })",
      },
    ],
  },
  TACTIQL1074: {
    title: 'The optimistic value writes a list of objects',
    topic: 'mutations',
    rule: 'Leave the list out, or change the objects in it',
    explanation:
      'An optimistic value changes objects on screen, found by their key fields. A list of objects in it is taken when it is ' +
      'written from the list itself, keeping some of its objects or putting them in another order (`todo.labels.filter(...)`, ' +
      '`.slice(...)`, `.toSorted(...)`, `.toReversed()`, `[...todo.labels].sort(...)`): those are references to objects already ' +
      'on screen, and each query shows the list from its own objects, found by their key fields (a `null` item keeps its ' +
      'place). A list with an object that is not in it is an insert: `insert: { into, value }` names the list and writes the ' +
      'new object. A list a mutation returns refreshes when it does. A list of objects without key fields under an object ' +
      'with them (`reactionGroups`) is a value of that object: it is written whole, as a list literal (spreading lists, ' +
      '`...(c ? [] : [{ ... }])`) or `xs.map((x) => ({ ... }))`, and replaces the list each query shows, so the compiler has ' +
      'to see its items (TACTIQL1370 checks them). ' +
      "A list of scalars, like tags: ['urgent'], is a plain value: it can be written, and replaces the list whole.",
    recipes: [
      {
        id: 'result',
        when: 'The mutation returns a list',
        title: "Leave the value out: the list refreshes when the mutation returns",
        before: "mutation.addTodos({ texts: [text] }, { optimistic: [{ id: temporaryId(), text }] })",
        after: "mutation.addTodos({ texts: [text] })",
      },
      {
        id: 'from-the-list',
        when: 'The list is written with objects that are not its own (copies of them, or new ones)',
        title: "Remove or reorder objects already in the list: write it from the list itself",
        before: "mutation.removeLabel({ todoId: todo.id, labelId: id }, { optimistic: { id: todo.id, labels: todo.labels.map((label) => ({ id: label.id, name: label.name })).filter((label) => label.id !== id) } })",
        after: "mutation.removeLabel({ todoId: todo.id, labelId: id }, { optimistic: { id: todo.id, labels: todo.labels.filter((label) => label.id !== id) } })",
      },
      {
        id: 'insert',
        when: 'An object is added to the list',
        title: "Add an object: insert it into the list",
        before: "mutation.labelTodo({ id: todo.id, name: text }, { optimistic: { id: todo.id, labels: [...todo.labels, { id: temporaryId(), name: text }] } })",
        after: "mutation.labelTodo({ id: todo.id, name: text }, { insert: { into: todo.labels, value: { id: temporaryId(), name: text } } })",
      },
      {
        id: 'field',
        when: 'A field of the value is a list of objects',
        title: "Or leave the list out: it shows what the mutation returns",
        before: "mutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text, labels: [] } })",
        after: "mutation.renameTodo({ id: todo.id, text }, { optimistic: { id: todo.id, text } })",
      },
      {
        id: 'keyless',
        when: 'The list is written from the list itself, and some of the types its objects can be have no key fields',
        title: "Objects without key fields cannot be found in each query's list: leave the list out",
        before: "mutation.reorderPins({ id: todo.id }, { optimistic: { id: todo.id, pins: todo.pins.toReversed() } })",
        after: "mutation.reorderPins({ id: todo.id })",
      },
      {
        id: 'whole',
        when: 'A list of objects without key fields is written some way the compiler cannot see the items of',
        title: 'Write the list as a list literal or xs.map((x) => ({ ... })): it replaces the list whole',
        before: "mutation.reorderSteps({ id: todo.id }, { optimistic: { id: todo.id, steps: Array.from(todo.steps) } })",
        after: "mutation.reorderSteps({ id: todo.id }, { optimistic: { id: todo.id, steps: todo.steps.map((step) => ({ text: step.text })).toReversed() } })",
      },
    ],
  },
  TACTIQL1075: {
    title: 'The optimistic value names a field the result does not have',
    topic: 'mutations',
    rule: 'Optimistic values hold only fields of the result type',
    explanation:
      'An optimistic value is shaped like the mutation\'s result: the object it returns, with the fields that change. A ' +
      'mutation that returns a scalar has no object to show, and a field its type does not have cannot be shown either. ' +
      'A patch of the root (`patch: { __typename: \'Query\', openCount: n }`) writes the root\'s own values: an object a ' +
      'root field returns is patched by its own type and key fields.',
    recipes: [
      {
        id: 'field',
        when: 'An optimistic value or patch names a field its type does not have',
        title: "Write fields of the type the mutation returns",
        before: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, isDone: true } })",
        after: "mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: true } })",
      },
      {
        id: 'root-object',
        when: 'A patch of the root writes a field whose value is an object',
        title: 'Patch the object by its own type and key fields',
        before: "mutation.archiveTodo({ id: todo.id }, { patch: { __typename: 'Query', viewer: { id: user!.id, name: 'Ada' } } })",
        after: "mutation.archiveTodo({ id: todo.id }, { patch: { __typename: 'User', id: user!.id, name: 'Ada' } })",
      },
    ],
  },
  TACTIQL1085: {
    title: 'A field is read on schema data that cannot have it',
    rule: 'Narrow data by __typename, to a type it can be',
    explanation:
      'The compiler selects a field on the schema types the value can be. A type predicate or assertion ' +
      '(`function isUser(x: unknown): x is User`), a cast or an intersection can give schema data a type it cannot be: ' +
      'a Todo is never a User, so `todo.name` after `if (isUser(todo))` reads a field no selection of a Todo can ' +
      'hold. The value would be undefined at runtime, so the read is an error rather than a field fetched for nothing. ' +
      'Narrowing a value of an abstract type to one of its members (`node` of type Node to User) is selected through an ' +
      'inline fragment and is fine.',
    recipes: [
      {
        id: 'check-typename',
        when: 'The data can be several schema types, and a type guard or cast gives it one it cannot be',
        title: 'Check __typename to tell which of its types it is, and read the fields that type has',
        before: 'result && isComment(result) ? result.body : null',
        after: "result && (result.__typename === 'Todo' ? result.text : result.name)",
        setup: 'declare function isComment(value: unknown): value is Comment;\n' +
          "export function Page() {\n  const result = startQuery().search({ text: 'a' })[0];\n  return <p>{{{recipe}}}</p>;\n}",
        reads: ['Todo.text', 'User.name'],
      },
      {
        id: 'read-where-schema-has-it',
        when: 'The data is one schema type, and a type guard or cast gives it another',
        title: 'Read the field where the schema has it, through a field that leads to that type',
        before: 'if (todo && isUser(todo)) return <p>{todo.name}</p>;\nreturn null;',
        after: 'return <p>{todo?.author?.name}</p>;',
        setup: 'declare function isUser(value: unknown): value is User;\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  {{recipe}}\n}",
        reads: ['User.name'],
      },
    ],
  },
  TACTIQL1090: {
    title: 'A definition is not a module-level const with an inline callback',
    rule: 'Define it as a module-level const, function inline',
    explanation:
      'defineQuery() is compiled into plain data: the operation built from the callback, and a function computing its ' +
      'variables from the argument. The compiler has to see the callback, and the definition has to be one value with one ' +
      'name: readers anywhere in the project find it by that name and add what they read to its operation. One made inside ' +
      'a function, a component or a factory would be a new definition, and a new cache entry, each time it runs.',
    recipes: [
      {
        id: 'define-top-level',
        when: 'A definition is made inside a function, a component or a factory',
        title: 'Define it at the top level of a module, and pass what changes as its argument',
        before: "export function Page({ id }: { id: string }) {\n  const one = defineQuery((query) => query.todo({ id }));\n  return <p>{startQuery(one)?.text}</p>;\n}",
        after: "const one = defineQuery((query, id: string) => query.todo({ id }));\nexport function Page({ id }: { id: string }) {\n  return <p>{startQuery(one, id)?.text}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'write-inline',
        when: 'defineQuery() is given a function by name, or a function made by a call',
        title: 'Write the function inline in defineQuery()',
        before: "const read = (query: Query, id: string) => query.todo({ id });\nconst one = defineQuery(read);",
        after: 'const one = defineQuery((query, id: string) => query.todo({ id }));',
        setup: "{{recipe}}\nexport function Page({ id }: { id: string }) {\n  return <p>{startQuery(one, id)?.text}</p>;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1091: {
    title: 'A definition takes more than one argument',
    rule: 'Pass several values as one object',
    explanation:
      'Every way of running a definition passes one argument after the definition: startQuery(issue, arg), ' +
      'api.preload(issue, arg), api.fetch(issue, arg). The callback is called as (query, arg) and returns synchronously.',
    recipes: [
      {
        id: 'one-object',
        title: 'Pass several values as one object',
        before: 'const page = defineQuery((query, limit: number, offset: number) => query.todos({ limit, offset }));',
        after: 'const page = defineQuery((query, { limit, offset }: { limit: number; offset: number }) => query.todos({ limit, offset }));',
        setup: '{{recipe}}\nexport function Page() {\n  return <p>{startQuery(page, { limit: 2, offset: 0 }).map((todo) => todo.text)}</p>;\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1092: {
    title: 'A definition reads something other than its argument and module constants',
    rule: 'Read only the argument and module constants',
    explanation:
      'A definition runs outside components: in a loader, a hover handler, a Worker. The values its query is sent with are ' +
      'computed from its argument alone (and module constants and their members, `page.limit`), so that preloading and ' +
      'rendering with the same argument send the same request. State, signals, stores and properties of other objects are ' +
      'not known there, and could change without the definition knowing.',
    recipes: [
      {
        id: 'make-argument',
        title: 'Make the value the argument, and pass it where the definition runs',
        before: 'const list = defineQuery((query) => query.todos({ limit: limit.value }));\nexport function Page() {\n  return <p>{startQuery(list).length}</p>;\n}',
        after: 'const list = defineQuery((query, limit: number) => query.todos({ limit }));\nexport function Page() {\n  return <p>{startQuery(list, limit.value).length}</p>;\n}',
        setup: "import { signal } from '@preact/signals';\nconst limit = signal(3);\n{{recipe}}",
        reads: ['Query.todos'],
      },
    ],
  },
  TACTIQL1093: {
    title: 'An operation is started inside a definition or api.query()',
    rule: 'Read from the query root the definition is given',
    explanation:
      'The callback of defineQuery() or api.query() is the body of one operation, read from the query root it is given. ' +
      'startQuery(), startPages() or another definition inside it would be a second operation, started every time the ' +
      'data is read.',
    recipes: [
      {
        id: 'read-from-query',
        title: 'Read the data from the query root the definition is given',
        before: "const page = defineQuery((query, id: string) => ({ todo: query.todo({ id }), viewer: startQuery().viewer }));",
        after: "const page = defineQuery((query, id: string) => ({ todo: query.todo({ id }), viewer: query.viewer }));",
        setup: "{{recipe}}\nexport function Page() {\n  const data = startQuery(page, '1');\n  return <p>{data.todo?.text}{data.viewer?.name}</p>;\n}",
        reads: ['Todo.text', 'User.name'],
      },
    ],
  },
  TACTIQL1094: {
    title: 'Two definitions are the same query',
    rule: 'Run the definition that already asks for the same fields',
    explanation:
      'Every reader of a definition adds its fields to the definition\'s one operation, so one definition serves every ' +
      'component, loader and script that needs that data. A second definition that asks for the same root fields with ' +
      'the same arguments, computed the same way from its argument, is a second request and a second cache entry: a ' +
      'preload of one does not help a render of the other. Definitions whose arguments or conditions differ are different ' +
      'queries and are not reported, nor are two whose readers each read something the other\'s do not (a page and a ' +
      'hovercard on `node(id)`): separate definitions keep each from fetching the other\'s fields. Running the one that is kept and computing from its result what the other returned ' +
      'changes no result. (The compiler cannot tell when a component\'s own startQuery() repeats a definition: never ' +
      'write the query twice.)',
    recipes: [
      {
        id: 'run-existing',
        title: 'Import the definition that exists and run it',
        before: "const byId = defineQuery((query, id: string) => query.todo({ id }));\nexport function Page() {\n  return <p>{startQuery(byId, '1')?.text}</p>;\n}",
        after: "import { todo } from '../definitions/queries';\nexport function Page() {\n  return <p>{startQuery(todo, '1')?.text}</p>;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1095: {
    title: 'A definition is run without its name',
    rule: 'Run a definition by its declared name',
    explanation:
      'startQuery(definition, arg), api.fetch() and api.watch() return what the definition\'s callback returns, and what ' +
      'is read from it is added to that definition\'s operation. The compiler finds the definition by its name: a const ' +
      'initialized with defineQuery(), imported or not. A definition passed in as a parameter or picked from an object at ' +
      'runtime could be any of them. api.preload() reads nothing and takes any definition.',
    recipes: [
      {
        id: 'run-by-name',
        title: 'Run the definition where it is named',
        before: "async function load(api: Api, definition: QueryDefinition<Todo | null, [string]>) {\n  return (await api.fetch(definition, '1'))?.text;\n}\nexport const loaded = (api: Api) => load(api, todo);",
        after: "async function load(api: Api) {\n  return (await api.fetch(todo, '1'))?.text;\n}\nexport const loaded = (api: Api) => load(api);",
        setup: "const todo = defineQuery((query, id: string) => query.todo({ id }));\n{{recipe}}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1096: {
    title: 'Schema data is serialized without reading its fields',
    rule: 'Read the fields you send',
    explanation:
      'The compiler selects the fields code reads. console.log() prints every field the object has at runtime ' +
      '(JSON.stringify() and Response.json() are TACTIQL1351, and a library typed to take any value, postMessage() ' +
      'included, is TACTIQL1352: errors whatever else reads the data). When nothing else reads a ' +
      'field of the data, only its key fields are fetched, and the output silently lacks the rest. This is a warning, and ' +
      'only when this module selects nothing on the data, so logging data that is read anyway stays quiet. The data of a ' +
      'definition is fetched with what all its readers read, so there what is sent depends on the other readers.',
    recipes: [
      {
        id: 'send-fields',
        when: 'Data is logged or handed on whole, and nothing reads its fields',
        title: 'Send the fields you mean',
        before: 'console.log(startQuery().todos({ limit: 3 }));',
        after: 'console.log(startQuery().todos({ limit: 3 }).map((todo) => ({ text: todo.text })));',
        setup: 'export function handler() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'pass-typed',
        when: 'The data is logged whole, where a function typed with its fields can take it',
        title: 'Pass it where it is typed with the fields it needs',
        before: 'export function Page() {\n  const todo = startQuery().todo({ id: \'1\' });\n  return <button onClick={() => console.log(todo)}>Log</button>;\n}',
        after: 'function logTodo(todo: { id: string; text: string }) {\n  console.log(todo);\n}\n' +
          'export function Page() {\n  const todo = startQuery().todo({ id: \'1\' });\n  return <button onClick={() => todo && logTodo(todo)}>Log</button>;\n}',
        setup: '{{recipe}}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1097: {
    title: 'api.query() is not given an inline function of the query root',
    rule: 'Give api.query() an inline function of the query root alone',
    explanation:
      'Each api.query() call is an operation of its own, built from what its function reads from the query root. The ' +
      'compiler has to see the function, which takes the query root only: values it needs come from around the call, ' +
      'where they are evaluated when the call runs.',
    recipes: [
      {
        id: 'write-inline',
        when: 'api.query() is given a function by name',
        title: 'Write the function inline, and capture the values it needs',
        before: 'const read = (query: Query) => query.todos({ limit });\nreturn api.query(read);',
        after: 'return api.query((query) => query.todos({ limit }));',
        setup: 'export async function load(client: Client, limit: number) {\n  const api = connect(client);\n  {{recipe}}\n}',
        reads: ['Query.todos'],
      },
      {
        id: 'query-root-only',
        when: 'The function takes more than the query root, or is async',
        title: 'Take the query root only and return what it reads; capture other values from around the call',
        before: 'return api.query(async (query) => query.todos({ limit }));',
        after: 'return api.query((query) => query.todos({ limit }));',
        setup: 'export async function load(client: Client, limit: number) {\n  const api = connect(client);\n  {{recipe}}\n}',
        reads: ['Query.todos'],
      },
    ],
  },
  TACTIQL1098: {
    title: 'The listener of api.watch() is not written inline',
    rule: 'Write the listener of api.watch() inline',
    explanation:
      'What the listener reads from state.data is added to the definition\'s operation, as it is for any reader of a ' +
      'definition. The compiler follows an inline function; a listener passed by name could read anything.',
    recipes: [
      {
        id: 'write-inline',
        title: 'Write the listener inline, and hand on the values it reads',
        before: "return connect(client).watch(todo, 'a', listener);",
        after: "return connect(client).watch(todo, 'a', (state) => show(state.data?.text));",
        setup: "const todo = defineQuery((query, id: string) => query.todo({ id }));\ndeclare function show(text: string | undefined): void;\n" +
          'function listener(state: WatchState<Todo | null>) {\n  show(state.data?.text);\n}\n' +
          'export function Watched(client: Client) {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1099: {
    title: 'A subscription of connect(client) is not read with for await',
    rule: 'Loop over the events with for await',
    explanation:
      'api.subscription.field(args) returns an async iterable of the events. The compiler selects what the body of a ' +
      'for await loop reads from each event; an iterator driven by hand, or a stream passed to another function or ' +
      'returned, could read anything. Breaking out of the loop (or returning from it) unsubscribes.',
    recipes: [
      {
        id: 'for-await',
        title: 'Loop over the events with for await',
        before: 'const events = api.subscription.todoAdded({})[Symbol.asyncIterator]();\nconst { value } = await events.next();\nreturn value?.text;',
        after: 'for await (const todo of api.subscription.todoAdded({})) {\n  return todo.text;\n}',
        setup: 'export async function first(client: Client) {\n  const api = connect(client);\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
    ],
  },
} as const satisfies Record<string, CodeInfo>;
