/**
 * The codes from TACTIQL1000: what each means and the recipes that fix it.
 */
import type { CodeInfo } from './diagnostics.ts';
import { AVATAR, hops, onTodo, onUser, page, ROW, withTodo, withViewer } from './registry-setups.ts';

/**
 * The registry's entries for TACTIQL1001 to TACTIQL1099, in the registry's order (50 codes): what
 * each code means and how to fix it. `entries` in diagnostics.ts joins this file with the other
 * registry-*.ts files.
 */
export const registry1000 = {
  TACTIQL1001: {
    title: 'Read cannot be traced to a query',
    rule: 'Read data from startQuery() or a parameter, through code the compiler follows',
    explanation:
      'Every field you read must be added to some query, so the compiler follows each value back to where it came from: ' +
      'a startQuery() call, a mutation or subscription result, or a parameter of the function the read is in (which makes ' +
      'that parameter a fragment its callers spread). A value from anywhere else, such as a function the compiler cannot ' +
      'see into, a module-level variable or a cast, would be read without being fetched and be undefined at runtime.',
    recipes: [
      {
        id: 'pass-as-parameter',
        when: 'The data comes from code the compiler does not see into, or from anywhere but a query or a parameter',
        title: 'Receive the data as a parameter instead of loading it some other way',
        before: 'function Title() {\n  const todo = loadTodo();\n  return <h1>{todo.text}</h1>;\n}',
        after: 'function Title({ todo }: { todo: Todo }) {\n  return <h1>{todo.text}</h1>;\n}',
        setup: 'declare function loadTodo(): Todo;\n{{recipe}}' + page('Title', 'todo', "todo({ id: '1' })"),
        reads: ['Todo.text'],
      },
      {
        id: 'type-the-parameter',
        when: 'A parameter holds the data inside a type the project writes out, a schema object as one of its members',
        title: 'Type the parameter by the schema type, or by some of its fields',
        before: 'function Item({ todo }: { todo: { text: string; author: User | null } }) {\n  return <li>{todo.text} {todo.author?.name}</li>;\n}',
        after: "function Item({ todo }: { todo: Pick<Todo, 'text' | 'author'> }) {\n  return <li>{todo.text} {todo.author?.name}</li>;\n}",
        setup: '{{recipe}}' + page('Item', 'todo', "todo({ id: '1' })"),
        reads: ['Todo.text', 'User.name'],
      },
      {
        id: 'type-each-member',
        when: 'A parameter is typed by a union of objects, and a prop that is a schema type in one member is typed otherwise in another (any, object, a type of the project\'s own)',
        title: 'Type the prop by the schema type in each member that has it',
        before: "function Row(props: { todo: Todo; full: true } | { todo: object; full?: false }) {\n  return <li>{props.full ? props.todo.text : 'short'}</li>;\n}",
        after: "function Row(props: { todo: Todo; full: true } | { todo: Todo; full?: false }) {\n  return <li>{props.full ? props.todo.text : 'short'}</li>;\n}",
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Row todo={todo} full />;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'drop-the-annotation',
        when: 'An object the code writes is annotated with a schema type, and it holds data of a query or is handed on',
        title: 'Drop the annotation, so the compiler follows each value written in the object',
        before: "const edge: TodoEdge = { __typename: 'TodoEdge', cursor: 'c', node: todo };\nreturn <p>{edge.node.text}</p>;",
        after: "const edge = { __typename: 'TodoEdge', cursor: 'c', node: todo };\nreturn <p>{edge.node.text}</p>;",
        setup: onTodo('{{recipe}}'),
        reads: ['Todo.text'],
      },
      {
        id: 'hand-the-data',
        when: 'A function written in another returns data it takes from the function around it, not through its parameters, and what it returns is read',
        title: 'Give the function the data as a parameter, and pass it where it is called',
        before: 'const who = () => todo.author;\nreturn <p>{who()?.name}</p>;',
        after: 'const who = (of: Todo) => of.author;\nreturn <p>{who(todo)?.name}</p>;',
        setup: onTodo('{{recipe}}'),
        reads: ['User.name'],
      },
      {
        id: 'write-at-module-level',
        when: 'A hook returns a function written in it, and what that function returns of the data it is given is read where the hook is used',
        title: 'Write the function at module level, with what it takes from the hook as a parameter, and call it by name',
        before: 'function usePages() {\n  const [page] = useState(0);\n  const paginate = <T,>(data: readonly T[]) => data.slice(page, page + 5);\n  return { paginate };\n}\n' +
          'export function List() {\n  const { paginate } = usePages();\n  return <ul>{paginate(startQuery().todos({ limit: 50 })).map((todo) => <li>{todo.text}</li>)}</ul>;\n}',
        after: 'function paginate<T>(data: readonly T[], page: number) {\n  return data.slice(page, page + 5);\n}\n' +
          'function usePage() {\n  const [page] = useState(0);\n  return page;\n}\n' +
          'export function List() {\n  const page = usePage();\n  return <ul>{paginate(startQuery().todos({ limit: 50 }), page).map((todo) => <li>{todo.text}</li>)}</ul>;\n}',
        setup: "import { useState } from 'react';\n{{recipe}}",
        reads: ['Todo.text'],
      },
      {
        id: 'take-a-list',
        when: 'A parameter is typed as a record whose values are schema data (Record<string, Todo>), and its values are read',
        title: 'Take a list of the schema type, and pass Object.values(...) where the function is called',
        before: 'function texts(group: Record<string, Todo>) {\n  return Object.values(group).map((todo) => todo.text);\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{texts({ first: todo })}</p>;\n}",
        after: 'function texts(group: readonly Todo[]) {\n  return group.map((todo) => todo.text);\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{texts(Object.values({ first: todo }))}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'one-list',
        when: 'A reduce inside the callback of another reduce is seeded with what the outer one carries, and the outer callback returns more than that reduce (inner ?? all)',
        title: 'Make one list of the items first, and reduce it once',
        before: 'const authors = todos.reduce((all, todo) => todo.comments().reduce((all, comment) => [...all, comment.author], all) ?? all, [] as User[]);',
        after: 'const authors = todos.flatMap((todo) => todo.comments()).reduce((all, comment) => [...all, comment.author], [] as User[]);',
        setup: 'function Authors({ todos }: { todos: readonly Todo[] }) {\n  {{recipe}}\n  return <ul>{authors.map((user) => <li>{user.name}</li>)}</ul>;\n}\n' +
          'export function Page() {\n  return <Authors todos={startQuery().todos({ limit: 5 })} />;\n}',
        reads: ['User.name'],
      },
      {
        id: 'pass-by-itself',
        when: 'The compiler followed the value to data of a type it cannot be, with nothing in the code saying it is',
        title: 'Pass each value on by itself, as a property of its own',
        before: 'const [todo, author] = pairOf(first, viewer);\nreturn <p>{author.name}</p>;',
        after: 'const { todo, author } = { todo: first, author: viewer };\nreturn <p>{author.name}</p>;',
      },
      {
        id: 'keep-the-id',
        when: 'State set outside its component or from data the compiler cannot trace, a ref or a store keeps an object across renders',
        title: 'Keep the id, and look the object up in the current data',
        before: 'const [selected, select] = useState(todos[0]);\nreturn <Picker items={todos} onPick={select}>{selected?.text}</Picker>;',
        after: 'const [selectedId, select] = useState(todos[0]?.id);\nconst selected = todos.find((todo) => todo.id === selectedId);\n' +
          'return <Picker items={todos.map((todo) => todo.id)} onPick={select}>{selected?.text}</Picker>;',
        setup: 'declare function Picker<T>(props: { items: readonly T[]; onPick: (item: T) => void; children?: unknown }): null;\n' +
          'export function List() {\n  const todos = startQuery().todos({ limit: 3 });\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'keep-the-order',
        when: 'State set outside its component or from data the compiler cannot trace keeps a list of objects, to reorder or filter it',
        title: 'Keep the order as ids, and look each row up in the current data',
        before: 'const [order, setOrder] = useState(todos);\nconst rows = order;',
        after: 'const [order, setOrder] = useState(() => todos.map((todo) => todo.id));\n' +
          'const rows = order.flatMap((id) => todos.filter((todo) => todo.id === id));',
        setup: 'declare function useState<S>(initial: S | (() => S)): [S, (value: S) => void];\n' +
          'declare function Sortable<T>(props: { items: readonly T[]; onSort: (items: T[]) => void }): null;\n' +
          'export function List() {\n  const todos = startQuery().todos({ limit: 3 });\n  {{recipe}}\n' +
          '  return <ul>{rows.map((todo) => <li key={todo.id}>{todo.text}</li>)}<Sortable items={order} onSort={setOrder} /></ul>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'readonly-ref',
        when: 'A ref keeps a list of objects across renders, and what it holds is changed in place (push()) or handed on under a type that allows it',
        title: 'Type the ref as a list that cannot be changed in place, and assign it whole',
        before: 'const seen = useRef<Todo[]>([]);\nseen.current.push(todo);',
        after: 'const seen = useRef<readonly Todo[]>([]);\nseen.current = [...seen.current, todo];',
        setup: "export function Seen() {\n  const todo = startQuery().todo({ id: '1' })!;\n  {{recipe}}\n" +
          '  return <ul>{seen.current.map((row) => <li key={row.id}>{row.text}</li>)}</ul>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'store-ids-or-rows',
        when: 'A store (zustand, or any hook made by a call) is given schema objects',
        title: 'Put ids or plain objects in the store, not the query\'s objects',
        before: 'type Row = Todo;\nexport function Loader() {\n  const todos = startQuery().todos({ limit: 3 });\n' +
          '  useRows((state) => state.setRows)(todos);\n  return null;\n}',
        after: 'type Row = { id: string; text: string };\nexport function Loader() {\n  const todos = startQuery().todos({ limit: 3 });\n' +
          '  useRows((state) => state.setRows)(todos.map((todo) => ({ id: todo.id, text: todo.text })));\n  return null;\n}',
        setup: 'declare function create<T>(init: (set: (partial: Partial<T>) => void) => T): <U>(select: (state: T) => U) => U;\n' +
          'const useRows = create<{ rows: readonly Row[]; setRows: (rows: readonly Row[]) => void }>((set) => ({ rows: [], setRows: (rows) => set({ rows }) }));\n' +
          '{{recipe}}\nexport function List() {\n  return <ul>{useRows((state) => state.rows).map((row) => <li key={row.id}>{row.text}</li>)}</ul>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'plain-rows',
        when: 'A library gives back schema data it was handed: to a function handed to it (a table\'s column, a chart\'s accessor), or from a hook given the rows (a table\'s rows)',
        title: 'Give the library plain rows made from the query\'s data, typed by that row',
        before: 'const helper = createColumnHelper<Todo>();\nconst columns = [helper.accessor((todo) => todo.author.name, { id: \'author\' })];\nconst rows = todos;',
        after: 'type Row = { id: string; author: string };\nconst helper = createColumnHelper<Row>();\nconst columns = [helper.accessor((row) => row.author, { id: \'author\' })];\n' +
          'const rows = todos.map((todo): Row => ({ id: todo.id, author: todo.author.name }));',
        setup: "import { createColumnHelper, useReactTable } from '@tanstack/react-table';\n" +
          'export function Table() {\n  const todos = startQuery().todos({ limit: 3 });\n  {{recipe}}\n  return <p>{useReactTable({ data: rows, columns }).rows.length}</p>;\n}',
        reads: ['User.name'],
      },
      {
        id: 'compare-a-prop',
        when: "memo's comparator reads schema data of the props it compares",
        title: 'Hand what the comparator compares as a prop of its own, or compare the data by identity',
        before: 'const Title = memo(function Title({ todo }: { todo: Todo; authorId?: string }) {\n  return <h1>{todo.text}</h1>;\n}, ' +
          '(before, after) => before.todo.author?.id === after.todo.author?.id);',
        after: 'const Title = memo(function Title({ todo }: { todo: Todo; authorId?: string }) {\n  return <h1>{todo.text}</h1>;\n}, ' +
          '(before, after) => before.todo === after.todo && before.authorId === after.authorId);',
        setup: "import { memo } from 'react';\n{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n" +
          '  return todo && <Title todo={todo} authorId={todo.author?.id} />;\n}',
        reads: ['Todo.text', 'User.id'],
      },
      {
        id: 'function-component',
        when: 'A class component reads this.props',
        title: 'Write the class as a function component that takes its props as a parameter',
        before: 'class Title extends Component<{ todo: Todo }> {\n  render() {\n    return <h1>{this.props.todo.text}</h1>;\n  }\n}',
        after: 'function Title({ todo }: { todo: Todo }) {\n  return <h1>{todo.text}</h1>;\n}',
        setup: "import { Component } from 'react';\n{{recipe}}" + page('Title', 'todo', "todo({ id: '1' })"),
        reads: ['Todo.text'],
      },
      {
        id: 'type-the-rest',
        when: 'A tagged template takes data through a rest parameter whose type does not say what it reads',
        title: 'Type the rest parameter with the fields the tag reads',
        before: 'function line(strings: TemplateStringsArray, ...values: any[]) {\n  return values.map((value, index) => strings[index] + value.text).join();\n}',
        after: 'function line(strings: TemplateStringsArray, ...values: { text: string }[]) {\n  return values.map((value, index) => strings[index] + value.text).join();\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{line`Next: ${todo}`}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'read-beside-the-element',
        when: 'Data is read back from the props of a JSX element',
        title: 'Keep the data beside the element, and read it there',
        before: 'const tabs: ReactElement[] = todos.map((todo) => <Tab todo={todo} />);\nreturn <nav>{tabs.map((tab) => tab.props.todo.text)}{tabs}</nav>;',
        after: 'const tabs = todos.map((todo) => ({ todo, element: <Tab todo={todo} /> }));\nreturn <nav>{tabs.map((tab) => tab.todo.text)}{tabs.map((tab) => tab.element)}</nav>;',
        setup: 'interface ReactElement { type: any; key: string | null; props: any }\n' +
          'function Tab({ todo }: { todo: Todo }) {\n  return <b>{todo.done}</b>;\n}\nexport function Tabs() {\n  const todos = startQuery().todos({ limit: 3 });\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'drop-the-cast',
        when: 'A cast, or a round trip through unknown, hides where the value comes from',
        title: 'Use the value itself, typed with the generated types',
        before: 'const todos = startQuery().todos({ limit: 3 }) as unknown as { text: string }[];',
        after: 'const todos = startQuery().todos({ limit: 3 });',
        setup: 'export function List() {\n  {{recipe}}\n  return todos.map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'return-what-it-is-given',
        when: 'A function of the project returns data it does not get from its parameters or its own query',
        title: 'Return the data the function is given, or reads from its own query',
        before: 'function latest(todos: readonly Todo[]) {\n  return saved ?? todos[0];\n}',
        after: 'function latest(todos: readonly Todo[]) {\n  return todos.find((todo) => todo.id === savedId) ?? todos[0];\n}',
        setup: 'declare const saved: Todo | undefined;\ndeclare const savedId: string;\n{{recipe}}\n' +
          'export function Latest() {\n  return <p>{latest(startQuery().todos({ limit: 3 }))?.text}</p>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'copy-into-new',
        when: 'Object.assign() puts data, handed whole, onto an object made before the call, and the result is read',
        title: 'Copy the data into an object made in the call',
        before: 'const draft: Partial<User> = {};\nconst copy = Object.assign(draft, todo.author);',
        after: 'const copy = Object.assign({}, todo.author);',
        setup: "export function Page() {\n  const todo = startQuery().todo({ id: '1' })!;\n  {{recipe}}\n  return <p>{copy.name}</p>;\n}",
        reads: ['User.name'],
      },
      {
        id: 'fill-where-read',
        when: 'A list, map or set is handed to code that fills it where the compiler does not follow',
        title: 'Fill it where it is read, with what is put in',
        before: 'groups.forEach(addPinned);',
        after: "const pinned = startQuery().todo({ id: '3' })!;\ngroups.forEach((list) => list.push(pinned));",
        setup: "function addPinned(list: Todo[]) {\n  list.push(startQuery().todo({ id: '3' })!);\n}\n" +
          "export function List() {\n  const groups = new Map<string, Todo[]>([['pinned', []]]);\n  {{recipe}}\n  return [...groups.values()].flat().map((todo) => <li>{todo.text}</li>);\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'return-what-is-read',
        when: "A package's object that holds query data is returned, and where it goes its methods may put other data into it",
        title: "Return what is read of it, not the package's object",
        before: 'return { first: todos.head(), todos };',
        after: 'return { first: todos.head() };',
        setup: "import _ from 'lodash';\nfunction useTodos() {\n  const todos = _(startQuery().todos({ limit: 3 }));\n  {{recipe}}\n}\n" +
          'export function First() {\n  const { first } = useTodos();\n  return <p>{first?.text}</p>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'whole-path-in-call',
        when: 'What a library gives back from a path into the data (`get(todo, \'author\')`) is read further',
        title: 'Name the whole path the code reads where the library is called',
        before: "return todo && <p>{get(todo, 'author').name}</p>;",
        after: "return todo && <p>{get(todo, 'author.name')}</p>;",
        setup: "import { get } from 'lodash';\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  {{recipe}}\n}",
        reads: ['User.name'],
      },
      {
        id: 'call-it-by-name',
        when: 'A function is run through a value the compiler does not follow to it: a `let`, what .bind() made, a tag, or one of ' +
          'two functions chosen with ?: (then each branch calls its own by name)',
        title: 'Call the function by its name where its result is read',
        before: 'let load = firstTodo;\nconst todo = load();',
        after: 'const todo = firstTodo();',
        setup: 'function firstTodo() {\n  return startQuery().todos({ limit: 1 })[0];\n}\n' +
          'export function Title() {\n  {{recipe}}\n  return <p>{todo?.text}</p>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'write-the-function-inline',
        when: 'What a function whose code the compiler cannot see returns (a declared function, a function-typed value) is passed ' +
          'on, or holds something other than schema data (columns it makes)',
        title: 'Write the function where the compiler sees its code',
        before: 'const todo = render(loadTodo);',
        after: "const todo = render(() => startQuery().todo({ id: '1' })!);",
        setup: 'declare function loadTodo(): Todo;\nfunction render<T>(make: () => T) {\n  return make();\n}\n' +
          'export function Title() {\n  {{recipe}}\n  return <p>{todo.text}</p>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'local-list',
        when: 'A list is kept in a class field or at module level, and filled elsewhere',
        title: 'Make the list in the function that reads it',
        before: 'for (const todo of startQuery().todos({ limit: 3 })) store.add(todo);\nreturn store.list.map((todo) => <li>{todo.text}</li>);',
        after: 'const list: Todo[] = [];\nfor (const todo of startQuery().todos({ limit: 3 })) list.push(todo);\nreturn list.map((todo) => <li>{todo.text}</li>);',
        setup: 'class Store {\n  list: Todo[] = [];\n  add(todo: Todo) {\n    this.list.push(todo);\n  }\n}\nconst store = new Store();\nexport function List() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'use-followed-code',
        when: 'Data goes through a function the compiler does not see into (a library\'s), and is read from what it returns',
        title: 'Transform the data with code the compiler follows, or hand the function plain values',
        before: "const sorted = sortBy(todos, 'text');",
        after: 'const sorted = todos.toSorted((a, b) => a.text.localeCompare(b.text));',
        setup: 'declare function sortBy(todos: readonly Todo[], key: string): Todo[];\n' +
          'export function List() {\n  const todos = startQuery().todos({ limit: 3 });\n  {{recipe}}\n  return sorted.map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'read-by-name',
        when: 'A computed key does not name the property the compiler should follow',
        title: 'Read the property by name, or type the key as the names it can be',
        before: 'const people = todo as unknown as Record<string, User | null>;\nconst person = people[role];',
        after: "const person = role === 'author' ? todo.author : null;",
        setup: "export function Page({ role }: { role: string }) {\n  const todo = startQuery().todo({ id: '1' });\n  if (!todo) return null;\n" +
          '  {{recipe}}\n  return <li>{person?.name}</li>;\n}',
        reads: ['User.name'],
      },
      {
        id: 'context-at-module-level',
        when: 'What a context made inside a function of the project gives (`useRow()` of `createSafeContext<Todo>()`) is read',
        title: 'Make the context with createContext() at the top level of the module, and read it with useContext()',
        before: "function createSafeContext<V>() {\n  const Context = createContext<V | null>(null);\n  const use = () => {\n    const value = useContext(Context);\n    if (value === null) throw new Error('no provider');\n    return value;\n  };\n  return [Context.Provider, use] as const;\n}\nconst [RowProvider, useRow] = createSafeContext<Todo>();\nfunction Owner() {\n  return <p>{useRow().text}</p>;\n}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <RowProvider value={todo}><Owner /></RowProvider>;\n}",
        after: "const RowContext = createContext<Todo | null>(null);\nfunction Owner() {\n  const row = useContext(RowContext);\n  return <p>{row?.text}</p>;\n}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <RowContext.Provider value={todo}><Owner /></RowContext.Provider>;\n}",
        setup: "import { createContext, useContext } from 'react';\n{{recipe}}",
        reads: ['Todo.text'],
      },
      {
        id: 'items-as-objects',
        when: 'A function is written in a pair of a list (`[\'Text\', (todo: Todo) => todo.text]`) and called by its place in the pair',
        title: 'Write each item as an object, and call the function by its name',
        before: "const columns = [['Text', (todo: Todo) => todo.text]] as const;\nconst cells = (todo: Todo) => columns.map(([, cell]) => cell(todo));",
        after: "const columns = [{ name: 'Text', cell: (todo: Todo) => todo.text }];\nconst cells = (todo: Todo) => columns.map((column) => column.cell(todo));",
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{cells(todo).join()}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'list-in-a-const',
        when: 'Functions are written in a list handed as a prop (`cols={[(todo) => todo.text]}`) and the component calls them with the data',
        title: 'Declare the list in a const of the module, and hand that',
        before: "export function Page() {\n  const todos = startQuery().todos({ limit: 3 });\n  return <Table rows={todos} cols={[(todo) => todo.text]} />;\n}",
        after: "const cols = [(todo: Todo) => todo.text];\nexport function Page() {\n  const todos = startQuery().todos({ limit: 3 });\n  return <Table rows={todos} cols={cols} />;\n}",
        setup: "function Table({ rows, cols }: { rows: readonly Todo[]; cols: readonly ((todo: Todo) => string)[] }) {\n" +
          "  return <ul>{rows.map((row) => <li key={row.id}>{cols.map((col) => col(row)).join()}</li>)}</ul>;\n}\n{{recipe}}",
        reads: ['Todo.text'],
      },
      {
        id: 'write-in-the-list',
        when: 'A function is put in a list or a Map after it is made (push, unshift, set), and what it holds is called with the data',
        title: 'Write the function where the list or Map is declared',
        before: 'const renders: ((todo: Todo) => string)[] = [];\nrenders.push((todo) => todo.text);',
        after: 'const renders: ((todo: Todo) => string)[] = [(todo) => todo.text];',
        setup: '{{recipe}}\nexport function Item() {\n  const todo = startQuery().todo({ id: \'1\' });\n  return todo && <p>{renders.map((render) => render(todo)).join(\', \')}</p>;\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1002: {
    title: 'Field with arguments read without calling it',
    rule: 'Call fields that take arguments',
    explanation:
      'Fields with arguments are methods in the generated types, because the arguments are part of what is fetched. The ' +
      'compiler aliases each call by its arguments, so the same field can be read with different arguments in one query. ' +
      'A field that cannot be null and whose arguments are all optional is also a plain property (read with no arguments); ' +
      'one that can be null is only a method: call it with no arguments, `todo.note()`.',
    recipes: [
      {
        id: 'pass-arguments',
        when: 'The field has an argument it requires',
        title: 'Call the field with its arguments',
        before: 'user.avatar',
        after: 'user.avatar({ size: 64 })',
        setup: onUser('return <img src={{{recipe}}} />;'),
        reads: ['User.avatar'],
      },
      {
        id: 'call-with-none',
        when: 'Its arguments are all optional, but it can be null',
        title: 'Call it with no arguments',
        before: 'todo.note',
        after: 'todo.note()',
        setup: onTodo('return <p>{{{recipe}}}</p>;'),
        reads: ['Todo.note'],
      },
      {
        id: 'read-by-name',
        when: 'It is read by a key that may name it or another field (`user[field]`)',
        title: 'Read it by name with its arguments, and the other fields by the key',
        before: "const field = user.name ? 'name' : 'avatar';\n  return <p>{String(user[field])}</p>;",
        after: "return <p>{user.name ? user.name : user.avatar({ size: 64 })}</p>;",
        setup: onUser('{{recipe}}'),
        reads: ['User.avatar', 'User.name'],
      },
    ],
  },
  TACTIQL1003: {
    title: 'Arguments are not an object literal',
    rule: 'Pass arguments as an object literal the compiler can read',
    explanation:
      'The compiler writes each argument into the document, so it has to see them one by one. A value whose type has only ' +
      'the field\'s arguments as properties, the required ones not optional, is read member by member (`query.todo(args)` ' +
      'with `args: { id: string }`), also spread into a literal or picked with `?:` or `??`; any other value hides which arguments are passed.',
    recipes: [
      {
        id: 'write-out',
        when: 'The arguments are a value whose type has more than the field\'s arguments, or is too loose to tell them',
        title: 'Write the arguments out, each read from the value',
        before: "const args = { limit: size, label: 'Todos' };\nconst todos = startQuery().todos(args);",
        after: "const args = { limit: size, label: 'Todos' };\nconst todos = startQuery().todos({ limit: args.limit });",
        setup: 'export function List({ size }: { size: number }) {\n  {{recipe}}\n  return todos.map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Query.todos', 'Todo.text'],
      },
      {
        id: 'keep-call-result',
        when: 'The arguments are what a call returns',
        title: 'Keep what the call returns in a const before the query starts, and pass that',
        before: 'const todos = startQuery().todos(make(paging));',
        after: 'const args = make(paging);\nconst todos = startQuery().todos(args);',
        setup: 'const make = (paging: { size: number }) => ({ limit: paging.size + 1 });\n' +
          'export function List({ paging }: { paging: { size: number } }) {\n  {{recipe}}\n  return todos.map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Query.todos', 'Todo.text'],
      },
      {
        id: 'definition-argument',
        when: 'The arguments are what a call returns, in a definition (defineQuery)',
        title: 'Take them as the definition\'s argument, and compute them where the definition is run',
        before: 'const todosQuery = defineQuery((query, paging: { size: number }) => query.todos(make(paging)));\n' +
          'export function List({ paging }: { paging: { size: number } }) {\n  return startQuery(todosQuery, paging).map((todo) => <li>{todo.text}</li>);\n}',
        after: 'const todosQuery = defineQuery((query, args: { limit: number }) => query.todos(args));\n' +
          'export function List({ paging }: { paging: { size: number } }) {\n  return startQuery(todosQuery, make(paging)).map((todo) => <li>{todo.text}</li>);\n}',
        setup: 'const make = (paging: { size: number }) => ({ limit: paging.size + 1 });\n{{recipe}}',
        reads: ['Query.todos', 'Todo.text'],
      },
      {
        id: 'compute-in-caller',
        when: 'In a function whose data its callers pass, an argument is written by several members, the later ones spreads that may or may not hold it',
        title: 'Compute the argument where the function is called, and pass it as a parameter',
        before: 'function comments(todo: Todo, p: { more?: More }) {\n  return todo.comments({ first: 1, ...p.more }).map((comment) => comment.id);\n}\n' +
          'export function Fragment(p: { more?: More }) {\n  return startQuery().todos({ limit: 1 }).map((todo) => comments(todo, p));\n}',
        after: 'function comments(todo: Todo, first: number | null | undefined) {\n  return todo.comments({ first }).map((comment) => comment.id);\n}\n' +
          'export function Fragment(p: { more?: More }) {\n  const first = typeof p.more === \'object\' && p.more !== null && \'first\' in p.more ? p.more.first : 1;\n' +
          '  return startQuery().todos({ limit: 1 }).map((todo) => comments(todo, first));\n}',
        setup: 'type More = { first?: number | null };\n{{recipe}}',
        reads: ['Todo.comments'],
      },
      {
        id: 'name-value',
        when: 'An argument is written as a method, an accessor or a computed name',
        title: 'Write it as name: value',
        before: 'startQuery().todos({ get limit() { return size; } })',
        after: 'startQuery().todos({ limit: size })',
        setup: 'export function List({ size }: { size: number }) {\n  return {{recipe}}.map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Query.todos', 'Todo.text'],
      },
    ],
  },
  TACTIQL1004: {
    title: 'Argument is not known when the query starts',
    rule: 'Compute arguments from values known when the query starts, without calls of the program or query data',
    explanation:
      'Arguments that are not literals become variables of the query, and their expressions move into the startQuery() ' +
      'call. They have to be computable at that point: from values declared before startQuery() runs and the language\'s ' +
      'conversions of strings, numbers and booleans (Number(x), parseInt(x), Math.max(a, b), text.trim(), n.toFixed(2)), ' +
      'without calling functions of the program or reading query data (which does not exist yet). Nothing may change what they read before the read: ' +
      'a write the compiler sees land on that value is reported at the write. So is a write, while a function on the way ' +
      'from the query\'s start to the read renders (the starter after the start, a component between or around the reader, ' +
      'a hook\'s caller, a context\'s reader), to a module-level const or signal a fragment reads in an argument or ' +
      'condition, which every query computes where it starts; a write in an event handler or an effect runs after rendering.',
    recipes: [
      {
        id: 'compute-before-call',
        when: 'An argument calls a function of the program, or one of the language on what is not a string, number or boolean',
        title: 'Compute the value before the query starts, and pass the result',
        before: 'return startQuery().todos({ limit: pageSize(size) });',
        after: 'const limit = pageSize(size);\nreturn startQuery().todos({ limit });',
        setup: 'const pageSize = (size: number) => (size < 1 ? 1 : size);\nfunction Todos({ size }: { size: number }) {\n  {{recipe}}\n}\n' +
          'export function List({ size }: { size: number }) {\n  return Todos({ size }).map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Query.todos', 'Todo.text'],
      },
      {
        id: 'declare-before',
        when: 'An argument reads a const declared after the query starts',
        title: 'Declare it before the query starts',
        before: 'const query = startQuery();\nconst limit = size + 1;',
        after: 'const limit = size + 1;\nconst query = startQuery();',
        setup: 'export function List({ size }: { size: number }) {\n  {{recipe}}\n  return query.todos({ limit }).map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Query.todos', 'Todo.text'],
      },
      {
        id: 'compute-final-value',
        when: 'Code changes what an argument reads after the query starts',
        title: 'Compute the final value before the query starts, or change a copy',
        before: 'const query = startQuery();\nfilter.limit++;\nreturn query.todos({ limit: filter.limit });',
        after: 'const limit = filter.limit + 1;\nconst query = startQuery();\nreturn query.todos({ limit });',
        setup: 'function Todos({ filter }: { filter: { limit: number } }) {\n  {{recipe}}\n}\n' +
          'export function List({ filter }: { filter: { limit: number } }) {\n  return Todos({ filter }).map((todo) => <li>{todo.text}</li>);\n}',
        reads: ['Query.todos', 'Todo.text'],
      },
      {
        id: 'second-query',
        when: 'An argument is computed from data of the same query',
        title: 'Read the data it depends on, and pass the value to a child that starts its own query',
        before: 'const query = startQuery();\nconst limit = query.viewer?.todos.length ?? 0;\nreturn query.todos({ limit }).map((todo) => <li>{todo.text}</li>);',
        after: 'const query = startQuery();\nreturn <Todos limit={query.viewer?.todos.length ?? 0} />;',
        setup: 'function Todos({ limit }: { limit: number }) {\n  return startQuery().todos({ limit }).map((todo) => <li>{todo.text}</li>);\n}\n' +
          'export function List() {\n  {{recipe}}\n}',
        reads: ['Query.todos', 'Todo.text', 'User.todos'],
      },
      {
        id: 'declare-before-pages',
        when: 'An argument of a page is computed in the page function',
        title: 'Compute it before startPages(), and use it in the page function',
        before: 'const feed = startPages((query, after: string | null = null) => {\n  const first = size * 2;\n  return query.todoPages({ first, after });\n}, (page) => page.pageInfo.endCursor);',
        after: 'const first = size * 2;\nconst feed = startPages((query, after: string | null = null) => query.todoPages({ first, after }), (page) => page.pageInfo.endCursor);',
        setup: 'export function List({ size }: { size: number }) {\n  {{recipe}}\n  return feed.pages.map((page) => page.edges.map((edge) => <li>{edge.node.text}</li>));\n}',
        reads: ['Query.todoPages', 'Todo.text'],
      },
      {
        id: 'read-into-const',
        when: 'An argument of api.query() reads what the call does not copy (this, a value the function uses whole)',
        title: 'Read the value into a const before api.query(), and pass that',
        before: 'return api.query((query) => query.todos({ limit: filter.limit }).filter((todo) => matches(todo.text, filter)));',
        after: 'const limit = filter.limit;\nreturn api.query((query) => query.todos({ limit }).filter((todo) => matches(todo.text, filter)));',
        setup: "import type { Client } from '@tactiql/runtime/react';\ndeclare function matches(text: string, filter: { limit: number; text: string }): boolean;\n" +
          'export function load(client: Client, filter: { limit: number; text: string }) {\n  const api = connect(client);\n  {{recipe}}\n}',
        reads: ['Query.todos', 'Todo.text'],
      },
    ],
  },
  TACTIQL1005: {
    title: 'Value in a fragment is not a fragment argument',
    rule: 'Use literals, props, or values every query computes',
    explanation:
      'A function that receives schema data is a fragment. Values it uses in field arguments become fragment arguments: ' +
      'they must be literals, the function\'s own parameters (props), with literal defaults if any, or operators over those ' +
      '(n * 2, big ? 64 : 32) that run none of the program\'s code, so that whoever spreads the fragment can compute them when the query starts.',
    recipes: [
      {
        id: 'take-as-prop',
        when: 'A field argument is a local or a call of the component',
        title: 'Take the value as a prop',
        before: 'function Comments({ todo }: { todo: Todo }) {\n  const first = pageSize();\n  return todo.comments({ first }).map((comment) => <p>{comment.body}</p>);\n}',
        after: 'function Comments({ todo, first }: { todo: Todo; first: number }) {\n  return todo.comments({ first }).map((comment) => <p>{comment.body}</p>);\n}',
        setup: 'declare function pageSize(): number;\n{{recipe}}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Comments todo={todo} first={2} />;\n}",
        reads: ['Todo.comments', 'Comment.body'],
      },
      {
        id: 'literal-default',
        when: 'The prop\'s default is not a literal (or not one of the argument\'s type)',
        title: 'Give the prop a literal default',
        before: 'function Comments({ todo, first = PAGE * 2 }: { todo: Todo; first?: number }) {',
        after: 'function Comments({ todo, first = 10 }: { todo: Todo; first?: number }) {',
        setup: "const PAGE = 5;\n{{recipe}}\n  return todo.comments({ first }).map((comment) => <p>{comment.body}</p>);\n}\n" +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Comments todo={todo} />;\n}",
        reads: ['Todo.comments', 'Comment.body'],
      },
      {
        id: 'compute-in-parent',
        when: 'The argument is computed from props with a call of the program, or from a prop holding an object',
        title: 'Compute the value in the parent, and pass the result as a prop',
        before: 'const atLeastOne = (n: number) => (n < 1 ? 1 : n);\nfunction Comments({ todo, sizes }: { todo: Todo; sizes: { first: number } }) {\n' +
          '  return todo.comments({ first: atLeastOne(sizes.first) }).map((comment) => <p>{comment.body}</p>);\n}\n' +
          "export function Page({ sizes }: { sizes: { first: number } }) {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Comments todo={todo} sizes={sizes} />;\n}",
        after: 'const atLeastOne = (n: number) => (n < 1 ? 1 : n);\nfunction Comments({ todo, first }: { todo: Todo; first: number }) {\n' +
          '  return todo.comments({ first }).map((comment) => <p>{comment.body}</p>);\n}\n' +
          "export function Page({ sizes }: { sizes: { first: number } }) {\n  const first = atLeastOne(sizes.first);\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Comments todo={todo} first={first} />;\n}",
        reads: ['Todo.comments', 'Comment.body'],
      },
      {
        id: 'unchanged-parameter',
        when: 'The component assigns to the prop the argument reads',
        title: 'Read the prop without changing it, and write the change in the argument',
        before: 'first = first + 1;\nreturn todo.comments({ first }).map((comment) => <p>{comment.body}</p>);',
        after: 'return todo.comments({ first: first + 1 }).map((comment) => <p>{comment.body}</p>);',
        setup: 'function Comments({ todo, first }: { todo: Todo; first: number }) {\n  {{recipe}}\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Comments todo={todo} first={2} />;\n}",
        reads: ['Todo.comments', 'Comment.body'],
      },
      {
        id: 'move-into-hook',
        when: 'The data comes from a hook that starts the query',
        title: 'Read the field in the hook, with the value as its parameter',
        before: "function useTodo() {\n  return startQuery().todo({ id: '1' });\n}\nexport function Comments({ first }: { first: number }) {\n  return useTodo()?.comments({ first }).map((comment) => <p>{comment.body}</p>);\n}",
        after: "function useComments(first: number) {\n  return startQuery().todo({ id: '1' })?.comments({ first });\n}\nexport function Comments({ first }: { first: number }) {\n  return useComments(first)?.map((comment) => <p>{comment.body}</p>);\n}",
        reads: ['Todo.comments', 'Comment.body'],
      },
      {
        id: 'definition-argument',
        when: 'The data comes from a definition (defineQuery)',
        title: 'Make the value part of the definition\'s argument, and read the field there',
        before: 'const todoQuery = defineQuery((query, id: string) => query.todo({ id }));\n' +
          'export function Comments({ id, first }: { id: string; first: number }) {\n  return startQuery(todoQuery, id)?.comments({ first }).map((comment) => <p>{comment.body}</p>);\n}',
        after: 'const commentsQuery = defineQuery((query, { id, first }: { id: string; first: number }) => query.todo({ id })?.comments({ first }));\n' +
          'export function Comments({ id, first }: { id: string; first: number }) {\n  return startQuery(commentsQuery, { id, first })?.map((comment) => <p>{comment.body}</p>);\n}',
        reads: ['Todo.comments', 'Comment.body'],
      },
      {
        id: 'into-context-value',
        when: 'The data comes from a context, which every provider\'s query reads',
        title: 'Read the field where the provided data comes from, and provide the result',
        before: 'const TodoContext = createContext<Todo | null>(null);\nfunction Comments({ first }: { first: number }) {\n' +
          '  return useContext(TodoContext)?.comments({ first }).map((comment) => <p>{comment.body}</p>);\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return <TodoContext value={todo}><Comments first={2} /></TodoContext>;\n}",
        after: 'const CommentsContext = createContext<readonly Comment[]>([]);\nfunction Comments() {\n' +
          '  return useContext(CommentsContext).map((comment) => <p>{comment.body}</p>);\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return <CommentsContext value={todo?.comments({ first: 2 }) ?? []}><Comments /></CommentsContext>;\n}",
        setup: "import { createContext, useContext } from 'react';\n{{recipe}}",
        reads: ['Todo.comments', 'Comment.body'],
      },
    ],
  },
  TACTIQL1007: {
    title: 'Cannot see what is passed to a fragment prop, or what reads it',
    rule: 'Hand data to code the compiler sees, or type it',
    explanation:
      'When a function takes schema data inside an object parameter, callers spread its fragment where they build that ' +
      'object. If the object is built elsewhere, the compiler cannot tell which data is passed, so the child\'s fields ' +
      'are not added to the caller\'s query. The same goes the other way: schema data handed to code the compiler cannot ' +
      'see (a function without a body, a callback kept in a ref or a variable and called later, a component held in a ' +
      'variable, a property of an object stored for later, a component of a package built to dist/, whose .d.ts gives the ' +
      'compiler its types and not its code) is typed with the full schema type, so whatever that code reads ' +
      'would not be fetched. A callback prop called where it is passed in is followed to every function passed for it. A ' +
      'parameter typed with only some fields (`Pick<Todo, \'id\' | \'done\'>`) selects exactly those fields where the data is passed.',
    recipes: [
      {
        id: 'type-with-fields',
        when: 'Data goes to a function the compiler cannot pick out (a declared function, a function-typed value from a map or a variable)',
        title: 'Type the parameter with only the fields it reads',
        before: 'declare function save(todo: Todo): void;',
        after: "declare function save(todo: Pick<Todo, 'id' | 'text'>): void;",
        setup: "{{recipe}}\nexport function List() {\n  return startQuery().todos({ limit: 3 }).map((todo) => <li onClick={() => save(todo)}>{todo.id}</li>);\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'type-each-member',
        when: 'A component\'s props are a union of objects, and a prop that is a schema type in one member is typed otherwise in another (any, object, a type of the project\'s own), or is another schema type no GraphQL type covers with it',
        title: 'Type the prop by the schema type in each member that has it',
        before: "function Row(props: { todo: Todo; full: true } | { todo: object; full?: false }) {\n  return <li>{props.full ? props.todo.text : 'short'}</li>;\n}",
        after: "function Row(props: { todo: Todo; full: true } | { todo: Todo; full?: false }) {\n  return <li>{props.full ? props.todo.text : 'short'}</li>;\n}",
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Row todo={todo} full />;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'take-a-list',
        when: 'Data goes to a function whose parameter is a record whose values are schema data (Record<string, Todo>)',
        title: 'Take a list of the schema type, and pass Object.values(...) where the function is called',
        before: 'function texts(group: Record<string, Todo>) {\n  return Object.values(group).map((todo) => todo.text);\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{texts({ first: todo })}</p>;\n}",
        after: 'function texts(group: readonly Todo[]) {\n  return group.map((todo) => todo.text);\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{texts(Object.values({ first: todo }))}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'pick-by-own-key',
        when: 'Data goes to a function picked from an object of functions written in the module, by a key that does not say which of them runs (a Record<string, ...> type, a string key)',
        title: 'Declare the object without its type, and pick by one of its own keys',
        before: 'const cells: Record<string, (todo: Todo) => string> = { text: (todo) => todo.text, done: (todo) => String(todo.done) };\n' +
          'export function List({ column }: { column: string }) {\n  return <ul>{startQuery().todos({ limit: 5 }).map((todo) => <li>{cells[column]?.(todo)}</li>)}</ul>;\n}',
        after: 'const cells = { text: (todo: Todo) => todo.text, done: (todo: Todo) => String(todo.done) };\n' +
          'export function List({ column }: { column: string }) {\n  return <ul>{startQuery().todos({ limit: 5 }).map((todo) => <li>{cells[column as keyof typeof cells](todo)}</li>)}</ul>;\n}',
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'read-in-component',
        when: "A component takes a prop typed with some of a schema type's fields and hands it to code the compiler does not follow (a library given a path, a table)",
        title: 'Read the fields in the component itself, or hand them to it as props of their own',
        before: "function Byline({ todo }: { todo: Pick<Todo, 'text' | 'author'> }) {\n  return <p>{todo.text} {String(get(todo, 'author.name'))}</p>;\n}",
        after: "function Byline({ todo }: { todo: Pick<Todo, 'text' | 'author'> }) {\n  return <p>{todo.text} {todo.author?.name}</p>;\n}",
        setup: "import { get } from 'lodash';\n{{recipe}}" + page('Byline', 'todo', "todo({ id: '1' })"),
        reads: ['Todo.text', 'User.name'],
      },
      {
        id: 'read-by-member',
        when: "A function gets the schema objects inside a parameter as fragments of their own (a parameter typed with some of a schema type's fields, or an object holding schema data) and hands the parameter whole to code the compiler does not follow (a library given a path, a table)",
        title: 'Read the fields by member, or hand the library the member itself',
        before: "function authorName(row: Pick<Todo, 'text' | 'author'>) {\n  return String(get(row, 'author.name'));\n}",
        after: "function authorName(row: Pick<Todo, 'text' | 'author'>) {\n  return String(row.author?.name);\n}",
        setup: "import { get } from 'lodash';\n{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{authorName(todo)}</p>;\n}",
        reads: ['User.name'],
      },
      {
        id: 'type-each-type',
        when: 'Data of a union or an interface goes to a function the compiler cannot pick out',
        title: 'Type the parameter with the fields it reads of each type the data can be',
        before: 'declare function keep(result: SearchResult): void;',
        after: "declare function keep(result: Pick<Todo, 'text'> | Pick<User, 'name'>): void;",
        setup: "{{recipe}}\nexport function Results() {\n  return startQuery().search({ text: 'a' }).map((result) => <li onClick={() => keep(result)}>{result.__typename}</li>);\n}",
        reads: ['Todo.text', 'User.name'],
      },
      {
        id: 'function-not-added-member',
        when: 'Data is read through a member the project adds to a library type with an interface (declare global { interface ReadonlyArray<T> { ... } }), whose code is a patched prototype',
        title: 'Write the member as a function of the project that takes the data, and call it',
        before: 'return <li>{todos.firstDone()?.text}</li>;',
        after: 'return <li>{firstDone(todos)?.text}</li>;',
        setup: 'declare global {\n  interface ReadonlyArray<T> {\n    firstDone(): T | undefined;\n  }\n}\n' +
          'function firstDone(list: readonly Todo[]) {\n  return list.find((todo) => todo.done);\n}\n' +
          'export function Page() {\n  const todos = startQuery().todos({ limit: 3 });\n  {{recipe}}\n}',
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'consume-as-source',
        when: 'A component or function of a package built to dist/ (its .d.ts), whose code is not in the program',
        title: 'Consume the package as source, or have its parameter list the fields it reads',
        before: '{ "name": "@acme/ui", "exports": { ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" } } }',
        after: '{ "name": "@acme/ui", "exports": { ".": "./src/index.ts" } }',
      },
      {
        id: 'type-the-callee',
        when: 'Data goes to a value typed Function, or (...args: any[]) => any, which says nothing of the function that runs',
        title: 'Give the value the type of the function it holds, with the fields it reads',
        before: 'declare const save: Function;',
        after: "declare const save: (todo: Pick<Todo, 'id' | 'text'>) => void;",
        setup: "{{recipe}}\nexport function List() {\n  return startQuery().todos({ limit: 3 }).map((todo) => <li onClick={() => save(todo)}>{todo.id}</li>);\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'pass-data-itself',
        when: 'A copy of schema data passed where a function takes the whole parameter also holds other schema data',
        title: 'Pass the data itself, and what was written over it as a parameter of its own',
        before: 'function authorName(t: Todo) {\n  return t.author?.name;\n}\n' +
          'export function Other() {\n  const [first, second] = startQuery().todos({ limit: 2 });\n  return authorName({ ...first!, author: second!.author });\n}',
        after: 'function authorName(t: Todo, author: User | null = t.author) {\n  return author?.name;\n}\n' +
          'export function Other() {\n  const [first, second] = startQuery().todos({ limit: 2 });\n  return authorName(first!, second!.author);\n}',
        setup: '{{recipe}}',
        reads: ['User.name'],
      },
      {
        id: 'keep-in-caller',
        when: 'A generic function of the project stores the data it is given outside itself (module state, a container the caller passes), where nothing the compiler follows reads it',
        title: "Return the data, and keep it where the call's result goes",
        before: 'export let last: unknown;\nfunction remember<T>(row: T): T {\n  last = row;\n  return row;\n}',
        after: 'function remember<T>(row: T): T {\n  return row;\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{remember(todo).text}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'add-where-made',
        when: 'A component or function puts the data into a list, Map or Set it is given (a prop, a parameter), and what reads it is where the caller made it',
        title: 'Take a function that adds it where the list is made',
        before: 'function Adder({ items }: { items: Todo[]; onAdd: (todo: Todo) => void }) {\n  return <Pick onPick={(todo) => items.push(todo)} />;\n}',
        after: 'function Adder({ onAdd }: { items: Todo[]; onAdd: (todo: Todo) => void }) {\n  return <Pick onPick={onAdd} />;\n}',
        setup: "function Pick({ onPick }: { onPick: (todo: Todo) => void }) {\n  const todo = startQuery().todo({ id: '1' });\n  return <button onClick={() => todo && onPick(todo)} />;\n}\n" +
          '{{recipe}}\nexport function Page() {\n  const [items, setItems] = useState<Todo[]>([]);\n' +
          '  return <><Adder items={items} onAdd={(todo) => setItems([...items, todo])} />{items.map((todo) => <p key={todo.id}>{todo.text}</p>)}</>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'make-new-list',
        when: 'Data is put into a list, Map or Set that something else may read (a cast readonly list, an immer draft, a list inside an object of another list), so what reads it there is not followed back to what is put in',
        title: 'Make a new list that holds it, and read that',
        before: 'const shown = todos;\n(todos as Todo[]).push(extra);',
        after: 'const shown = [...todos, extra];',
        setup: "export function Page() {\n  const todos = startQuery().todos({ limit: 3 });\n  const extra = startQuery().todo({ id: '1' })!;\n  {{recipe}}\n" +
          '  return <>{shown.map((todo) => <p key={todo.id}>{todo.text}</p>)}</>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'callback-of-type-parameter',
        when: 'A generic function of the project calls a function the caller passes with the data, and that function\'s parameter is not typed with the type parameter',
        title: 'Type the callback\'s parameter with the type parameter, so the function each call passes is followed',
        before: 'function each<T extends object>(rows: readonly T[], visit: (row: object) => void) {\n  for (const row of rows) visit(row);\n}',
        after: 'function each<T extends object>(rows: readonly T[], visit: (row: T) => void) {\n  for (const row of rows) visit(row);\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todos = startQuery().todos({ limit: 3 });\n  each(todos, (row) => console.log((row as Todo).text));\n  return <p>{todos.length}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'call-where-passed',
        // (A `const` ref is followed to what it is made with and every value assigned to `.current`.)
        when: 'A callback prop is kept in a ref the compiler does not follow (one held in a let, say) and called later',
        title: 'Call the callback where it is passed in, instead of a copy kept for later',
        before: 'let ref = useRef(onSelect);\nreturn <li onClick={() => ref.current(todo)}>{todo.text}</li>;',
        after: 'return <li onClick={() => onSelect(todo)}>{todo.text}</li>;',
        setup: 'function Row({ todo, onSelect }: { todo: Todo; onSelect: (todo: Todo) => void }) {\n  {{recipe}}\n}\n' +
          'export function List() {\n  return startQuery().todos({ limit: 3 }).map((todo) => <Row todo={todo} onSelect={(picked) => console.log(picked.done)} />);\n}',
        reads: ['Todo.done'],
      },
      {
        id: 'pass-explicitly',
        when: 'An object the compiler cannot see into is spread into a component\'s props',
        title: 'Pass the prop explicitly, after the spread',
        before: '<Item {...getProps()} />',
        after: '<Item {...getProps()} todo={todo} />',
        setup: 'function Item({ todo }: { todo: Todo }) {\n  return <li>{todo.text}</li>;\n}\ndeclare function getProps(): { todo: Todo; className: string };\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && {{recipe}};\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'arguments-one-by-one',
        when: 'A list the compiler cannot see into is spread as the arguments of a function, a package\'s (sortBy(...args)) or the project\'s (show(...args) of a let or a parameter)',
        title: 'Pass the arguments one by one',
        before: 'return sortBy(...args);',
        after: 'return sortBy(args[0], args[1]);',
        setup: "import { sortBy } from 'lodash';\nfunction sorted(args: [readonly Todo[], 'text']) {\n  {{recipe}}\n}\n" +
          "export function List() {\n  return sorted([startQuery().todos({ limit: 3 }), 'text']).map((todo) => <li key={todo.id}>{todo.id}</li>);\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'name-the-parameters',
        when: 'A function hands its rest parameter on to a function of the project as its arguments ((...rest: [Todo]) => show(...rest))',
        title: 'Declare the parameters one by one and hand them on',
        before: 'const pass = (...rest: [Todo]) => title(...rest);',
        after: 'const pass = (todo: Todo) => title(todo);',
        setup: "function title(todo: Todo) {\n  return todo.text;\n}\nexport function Page() {\n  {{recipe}}\n  return <p>{pass(startQuery().todo({ id: '1' })!)}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'context-at-module-level',
        when: 'A provider of a context made with createContext() inside a function is given the data',
        title: 'Make the context with createContext() at the top level of the module, and read it with useContext()',
        before: 'function makeRow() {\n  const Ctx = createContext<Todo | null>(null);\n  return { Ctx, Provide: ({ row }: { row: Todo }) => <Ctx.Provider value={row}>{null}</Ctx.Provider> };\n}',
        after: 'const RowContext = createContext<Todo | null>(null);',
        reads: ['Todo.text'],
      },
      {
        id: 'copy-into-new',
        when: 'Object.assign() puts data, handed whole, onto an object made before the call',
        title: 'Copy the data into an object made in the call',
        before: 'const draft: Partial<User> = {};\nconst copy = Object.assign(draft, todo.author);',
        after: 'const copy = Object.assign({}, todo.author);',
        setup: "export function Page() {\n  const todo = startQuery().todo({ id: '1' })!;\n  {{recipe}}\n  return <p>{copy.name}</p>;\n}",
        reads: ['User.name'],
      },
      {
        id: 'keep-the-id',
        when: 'Data is assigned to a property of an object kept elsewhere',
        title: 'Keep the id, and look the object up in the current data',
        before: 'selection.todo = todo;',
        after: 'selection.todoId = todo.id;',
        setup: 'const selection: { todo?: Todo; todoId?: string } = {};\n' +
          "export function Page() {\n  const todo = startQuery().todos({ limit: 3 })[0]!;\n  {{recipe}}\n  return <li>{todo.text}</li>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'render-wrapped',
        when: 'Data is passed to what a higher-order component returns, which the compiler cannot see through',
        title: 'Render the wrapped component where the data is passed to it',
        before: 'const Themed = withTheme(Item);\nfunction Page() {\n  return <Themed todo={todo} />;\n}',
        after: 'function Page() {\n  return <Theme><Item todo={todo} /></Theme>;\n}',
        setup: 'declare function withTheme<P>(component: (props: P) => JSX.Element): (props: P & { theme?: string }) => JSX.Element;\n' +
          'declare function Theme(props: { children: unknown }): JSX.Element;\n' +
          'function Item({ todo }: { todo: Todo }) {\n  return <li>{todo.text}</li>;\n}\n' +
          "const todo = startQuery().todo({ id: '1' })!;\n{{recipe}}",
        reads: ['Todo.text'],
      },
      {
        id: 'data-in-one-call',
        when: 'Data is passed to a function a library made from a function (immer\'s curried produce), which is called, not rendered',
        title: 'Hand the library the data and the function in one call',
        before: 'const flip = produce((draft: Todo[]) => {\n  draft.reverse();\n});\nconst rows = flip(todos.slice());',
        after: 'const rows = produce(todos.slice(), (draft: Todo[]) => {\n  draft.reverse();\n});',
        setup: 'declare function produce<T>(recipe: (draft: T) => void): (base: T) => T;\n' +
          'declare function produce<T>(base: T, recipe: (draft: T) => void): T;\n' +
          "export function Page() {\n  const todos = startQuery().todos({ limit: 3 });\n  {{recipe}}\n  return <ul>{rows.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'destructure-run',
        when: 'Data is passed to a useAction() run function the compiler cannot follow back to its call',
        title: 'Destructure run where useAction() is called, and call it from there',
        before: 'const chosen = pick([run]);\nreturn todo && <button onClick={() => chosen(todo)}>{todo.text}</button>;',
        after: 'return todo && <button onClick={() => run(todo)}>{todo.text}</button>;',
        setup: 'declare const pick: <T>(list: T[]) => T;\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  const [run] = useAction(async (picked: Todo) => picked.done);\n  {{recipe}}\n}",
        reads: ['Todo.done'],
      },
      {
        id: 'write-out-action',
        // (A function, and a method bound to the object it is taken from, `actions.run.bind(actions)`, are followed.)
        when: 'useAction() is given a binding that changes the call (arguments bound too, a method bound to another object) or a value the compiler cannot tell the function of',
        title: 'Give useAction() a function written out that makes the call',
        before: "const [run] = useAction(actions.run.bind(actions, 'urgent'));\nreturn todo && <button onClick={() => run(todo)}>{todo.text}</button>;",
        after: "const [run] = useAction((todo: Todo) => actions.run('urgent', todo));\nreturn todo && <button onClick={() => run(todo)}>{todo.text}</button>;",
        setup: 'class Actions {\n  async run(tag: string, todo: Todo) {\n    return `${tag} ${todo.done}`;\n  }\n}\nconst actions = new Actions();\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  {{recipe}}\n}",
        reads: ['Todo.done'],
      },
      {
        id: 'narrow-with-typeof',
        when: 'Data is passed to a type guard',
        title: 'Narrow the value with typeof, which the compiler follows',
        before: 'return <i>{isSession(status) && status.viewer?.name}</i>;',
        after: "return <i>{typeof status === 'object' && status.viewer?.name}</i>;",
        setup: "import { createContext, useContext } from 'react';\n" +
          "type Session = { viewer: User | null };\nconst Status = createContext<Session | string>('signed out');\n" +
          "function isSession(value: Session | string): value is Session {\n  return typeof value === 'object';\n}\n" +
          'function Badge() {\n  const status = useContext(Status);\n  {{recipe}}\n}\n' +
          'export function Page() {\n  const query = startQuery();\n  return <Status value={{ viewer: query.viewer }}><Badge /></Status>;\n}',
        reads: ['User.name'],
      },
    ],
  },
  TACTIQL1008: {
    title: 'No GraphQL type for a parameter',
    rule: 'Type a parameter with one schema type, union or interface',
    explanation:
      'A fragment is written "on" one GraphQL type. A parameter whose TypeScript type mixes schema types that share no ' +
      'interface or union cannot become one fragment.',
    recipes: [
      {
        id: 'split-parameter',
        title: 'Split the parameter into one per schema type, or use a union or interface the schema has',
        before: "function Label({ todo }: { todo: Todo | PageInfo }) {\n  return <b>{'text' in todo ? todo.text : todo.endCursor}</b>;\n}",
        after: 'function Label({ todo, page }: { todo?: Todo; page?: PageInfo }) {\n  return <b>{todo ? todo.text : page?.endCursor}</b>;\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <Label todo={todo} />;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1009: {
    title: 'Argument is not known when the mutation or subscription is sent',
    topic: 'mutations',
    rule: 'Compute the arguments before the call',
    explanation:
      'Fields read from the result of a mutation or subscription are part of the same request. Their arguments must be ' +
      'known when it is sent, so they cannot depend on the result itself.',
    recipes: [
      {
        id: 'values-before-call',
        when: 'The argument is a value computed after the call, or by calling a function of the program',
        title: 'Use values declared before the call',
        before: 'const todo = await mutation.addTodo({ text });\nconst first = Math.max(size, 1);\nreturn todo.comments({ first });',
        after: 'const first = Math.max(size, 1);\nconst todo = await mutation.addTodo({ text });\nreturn todo.comments({ first });',
        setup: 'export async function add(text: string, size: number) {\n  const mutation = startMutation();\n  {{recipe}}\n}',
        reads: ['Todo.comments'],
      },
      {
        id: 'follow-up-query',
        when: 'The argument is read from the result itself',
        title: 'Read the field in a follow-up query, in a component that receives the id',
        before: 'const todo = await mutation.addTodo({ text });\nreturn todo.comments({ first: todo.text.length });',
        after: 'const todo = await mutation.addTodo({ text });\nreturn todo.id;',
        setup: 'export async function add(text: string) {\n  const mutation = startMutation();\n  {{recipe}}\n}\n' +
          'export function Comments({ id, first }: { id: string; first: number }) {\n  return startQuery().todo({ id })?.comments({ first }).map((comment) => comment.body);\n}',
        reads: ['Mutation.addTodo', 'Todo.comments'],
      },
    ],
  },
  TACTIQL1010: {
    title: 'Mutation or subscription field is not called directly',
    topic: 'mutations',
    rule: 'Call mutation and subscription fields where they are used',
    explanation:
      'Each call of a mutation or subscription field compiles into its own operation at that call site. A field that is ' +
      'stored, passed around or picked at runtime cannot be tied to a call site.',
    recipes: [
      {
        id: 'wrap-call',
        title: 'Call the field where it is used; wrap the call in a function to pass it around',
        before: 'const add = mutation.addTodo;\nreturn add({ text });',
        after: 'const add = (value: string) => mutation.addTodo({ text: value });\nreturn add(text);',
        setup: 'export async function add(text: string) {\n  const mutation = startMutation();\n  {{recipe}}\n}',
        reads: ['Mutation.addTodo'],
      },
    ],
  },
  TACTIQL1011: {
    title: 'Required fragment argument is not passed',
    rule: 'Pass the prop, or give it a literal default',
    explanation:
      'A component uses one of its props in a field argument that is required (non-null) in the schema. Every place that ' +
      'renders the component has to pass that prop, or the component has to give it a literal default.',
    recipes: [
      {
        id: 'pass-prop',
        when: 'A component that reads a required field argument from a prop is rendered without that prop',
        title: 'Pass the prop where the component is rendered',
        before: '<Avatar user={user} />',
        after: '<Avatar user={user} size={32} />',
        setup: withViewer(),
        reads: ['User.avatar'],
      },
      {
        id: 'literal-default',
        when: 'The prop may be left out wherever the component is rendered',
        title: 'Give the prop a literal default where it is destructured',
        before: "function Sized({ user, size }: { user: User; size?: number }) {\n  return <img src={user.avatar({ size: size! }) ?? ''} />;\n}",
        after: "function Sized({ user, size = 32 }: { user: User; size?: number }) {\n  return <img src={user.avatar({ size }) ?? ''} />;\n}",
        setup: '{{recipe}}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Sized user={user} />;\n}',
        reads: ['User.avatar'],
      },
    ],
  },
  TACTIQL1012: {
    title: 'Fragment argument value is not known when the query starts',
    rule: 'Pass a literal, a prop, or a value known at the start',
    explanation:
      'A prop used in a child\'s field argument becomes a fragment argument, bound where the child is rendered. Its value ' +
      'must be known when the query starts: a literal, a value the query can hoist (props or state of the component that ' +
      'starts the query), a prop of the parent passed straight through, or a value every query can compute for itself (a ' +
      'module-level const or signal, a context). Query data, a component\'s own state, values computed in loops and ' +
      'spread attributes are not; such a value read in the child itself, where the child can compute it, needs no prop. Data read from a definition (`startQuery(todoQuery, id)`) comes from a query that starts ' +
      'with the definition\'s argument alone: a value the reader has is not known there.',
    recipes: [
      {
        id: 'pass-literal-or-prop',
        when: 'The value is query data or the passing component\'s own state, which no query can compute when it starts',
        title: 'Pass a literal or one of the component\'s own props',
        before: 'function Card({ user }: { user: User }) {\n  const [size] = useState(32);\n  return <Avatar user={user} size={size} />;\n}',
        after: 'function Card({ user }: { user: User }) {\n  return <Avatar user={user} size={32} />;\n}',
        setup: "import { useState } from 'react';\n" + AVATAR + '{{recipe}}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Card user={user} />;\n}',
        reads: ['User.avatar'],
      },
      {
        id: 'start-in-component',
        when: 'The data comes from a function of the module that starts the query, where the passing component\'s props are not known',
        title: 'Start the query in the component that passes the value',
        before: 'const viewer = () => startQuery().viewer;\nexport function Page({ size }: { size: number }) {\n  const user = viewer();\n  return user && <Avatar user={user} size={size} />;\n}',
        after: 'export function Page({ size }: { size: number }) {\n  const user = startQuery().viewer;\n  return user && <Avatar user={user} size={size} />;\n}',
        setup: AVATAR + '{{recipe}}',
        reads: ['User.avatar'],
      },
      {
        id: 'declare-before',
        when: 'The value is declared after the query starts, or calls a function',
        title: 'Compute the value from values declared before startQuery(), without calls',
        before: 'const q = startQuery();\nconst size = Math.max(props.size, 16);\nconst user = q.viewer;',
        after: 'const size = props.size < 16 ? 16 : props.size;\nconst q = startQuery();\nconst user = q.viewer;',
        setup: AVATAR + 'export function Page(props: { size: number }) {\n  {{recipe}}\n  return user && <Avatar user={user} size={size} />;\n}',
        reads: ['User.avatar'],
      },
      {
        id: 'second-query',
        when: 'The value is computed from data of the query, or from the index a list\'s method gives each item',
        title: 'Have the child start a query of its own that reads the field, given the value as a prop',
        before: "function Avatar({ user, size }: { user: User; size: number }) {\n  return <img src={user.avatar({ size }) ?? ''} />;\n}\n" +
          'export function Page() {\n  const user = startQuery().viewer;\n  return user && <Avatar user={user} size={user.name.length} />;\n}',
        after: "function Avatar({ size }: { size: number }) {\n  const user = startQuery().viewer;\n  return user && <img src={user.avatar({ size }) ?? ''} />;\n}\n" +
          'export function Page() {\n  const user = startQuery().viewer;\n  return user && <Avatar size={user.name.length} />;\n}',
        setup: '{{recipe}}',
        reads: ['User.avatar', 'User.name'],
      },
      {
        id: 'never-reassigned',
        when: 'The value is a variable assigned to after it is declared',
        title: 'Pass a value that is never reassigned',
        before: 'let size = 32;\nif (props.large) size = 64;',
        after: 'const size = props.large ? 64 : 32;',
        setup: AVATAR + 'export function Page(props: { large: boolean }) {\n  {{recipe}}\n  const user = startQuery().viewer;\n  return user && <Avatar user={user} size={size} />;\n}',
        reads: ['User.avatar'],
      },
      {
        id: 'guard-or-property-reads',
        when: 'The value may throw where the query starts, before the guards around the call run',
        title: 'Compute the value with property reads, guarded by values known when the query starts',
        before: "<Sized user={user} size={'large' in props.opts ? 64 : 32} />",
        after: '<Sized user={user} size={props.large ? 64 : 32} />',
        setup: "import { useState } from 'react';\nfunction Sized({ user, size = 32 }: { user: User; size?: number }) {\n  return <img src={user.avatar({ size }) ?? ''} />;\n}\n" +
          'export function Page(props: { opts: unknown; large: boolean }) {\n  const user = startQuery().viewer;\n  const [open] = useState(false);\n' +
          "  return user && open && typeof props.opts === 'object' && props.opts !== null && {{recipe}};\n}",
        reads: ['User.avatar'],
      },
      {
        id: 'pass-after-spread',
        when: 'A spread attribute after the prop may override it',
        title: 'Pass the prop after the spread, so the spread cannot override it',
        before: 'export function Page({ rest }: { rest: { className?: string } }) {\n  const user = startQuery().viewer;\n  return user && <Avatar user={user} size={32} {...rest} />;\n}',
        after: 'export function Page({ rest }: { rest: { className?: string } }) {\n  const user = startQuery().viewer;\n  return user && <Avatar user={user} {...rest} size={32} />;\n}',
        setup: AVATAR + '{{recipe}}',
        reads: ['User.avatar'],
      },
      {
        id: 'pass-by-name',
        when: 'The props are handed on whole with a spread attribute, and the child needs a value of them',
        title: 'Destructure the props the component uses, and pass the value by name',
        before: 'function Outer(props: { user: User; size: number }) {\n  return <Avatar {...props} />;\n}',
        after: 'function Outer({ user, size }: { user: User; size: number }) {\n  return <Avatar user={user} size={size} />;\n}',
        setup: AVATAR + '{{recipe}}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Outer user={user} size={32} />;\n}',
        reads: ['User.avatar'],
      },
      {
        id: 'pass-where-written',
        when: 'cloneElement() may give the element the prop after it is written',
        title: 'Pass the value where the element is written, and leave it out of the clone',
        before: 'const avatar = cloneElement(<Avatar user={user} />, { size: 64 });',
        after: 'const avatar = <Avatar user={user} size={64} />;',
        setup: "import { cloneElement } from 'react';\n" + AVATAR + 'export function Page() {\n  const user = startQuery().viewer;\n  if (!user) return null;\n  {{recipe}}\n  return avatar;\n}',
        reads: ['User.avatar'],
      },
      {
        id: 'plain-key',
        when: 'A computed key in the object passed after the property may override it',
        title: 'Use plain property names, or pass the property after the computed key',
        before: 'Comments({ todo, n: 1, [key]: 2 })',
        after: 'Comments({ todo, [key]: 2, n: 1 })',
        setup: 'function Comments({ todo, n }: { todo: Todo; n?: number }) {\n  return todo.comments({ first: n }).length;\n}\n' +
          "export function Page({ key }: { key: string }) {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && {{recipe}};\n}",
        reads: ['Todo.comments'],
      },
      {
        id: 'call-directly',
        when: 'The value is passed in a way the compiler cannot see (spread into the arguments, the props object as a whole)',
        title: 'Call the child directly, with the value as a literal or a prop',
        before: 'avatar(user, ...sizes)',
        after: 'avatar(user, sizes[0])',
        setup: 'function avatar(user: User, size: number) {\n  return user.avatar({ size });\n}\n' +
          "export function Page({ sizes }: { sizes: [number] }) {\n  const user = startQuery().viewer;\n  return user && <img src={{{recipe}} ?? ''} />;\n}",
        reads: ['User.avatar'],
      },
      {
        id: 'literal-default',
        when: 'Nothing is passed, and the default that applies is not a literal',
        title: 'Use a literal default, or compute the value where the query starts and pass it',
        before: 'function Card({ user, size = defaultSize() }: { user: User; size?: number }) {\n  return <Avatar user={user} size={size} />;\n}',
        after: 'function Card({ user, size = 32 }: { user: User; size?: number }) {\n  return <Avatar user={user} size={size} />;\n}',
        setup: 'declare function defaultSize(): number;\n' + AVATAR + '{{recipe}}\nexport function Page() {\n  const user = startQuery().viewer;\n  return user && <Card user={user} />;\n}',
        reads: ['User.avatar'],
      },
      {
        id: 'valid-value',
        when: 'The value passed, or the value the child computes from it, is not valid for the argument\'s type',
        title: 'Pass a value of the argument\'s type',
        before: '<Avatar user={user} size={1.5} />',
        after: '<Avatar user={user} size={2} />',
        setup: withViewer(),
        reads: ['User.avatar'],
      },
      {
        id: 'always-defined',
        when: 'A required argument is passed only behind a condition the query cannot evaluate when it starts',
        title: 'Give the prop a literal default, which the query sends where the call is not reached',
        before: 'function Sized({ todo, size }: { todo: Todo; size: number }) {\n  return todo.author?.avatar({ size });\n}',
        after: 'function Sized({ todo, size = 32 }: { todo: Todo; size?: number }) {\n  return todo.author?.avatar({ size });\n}',
        setup: "{{recipe}}\nexport function Page(props?: { size: number }) {\n  const todo = startQuery().todo({ id: '1' });\n  const ready = props !== undefined;\n" +
          '  return ready && todo && <Sized todo={todo} size={props!.size} />;\n}',
        reads: ['User.avatar'],
      },
      {
        id: 'ambient-or-prop',
        when: 'A child computes the argument from a prop and from a value every query computes for itself',
        title: 'Read the module-level value in the component that starts the query and pass it, or read the prop where the child is rendered',
        before: 'function Row({ todo, extra }: { todo: Todo; extra: number }) {\n  return todo.author && <Sum user={todo.author} a={extra} b={SIZES.avatar} />;\n}\n' +
          'export function Page() {\n  return startQuery().todos({ limit: 2 }).map((todo) => <Row key={todo.id} todo={todo} extra={4} />);\n}',
        after: 'function Row({ todo, extra, base }: { todo: Todo; extra: number; base: number }) {\n  return todo.author && <Sum user={todo.author} a={extra} b={base} />;\n}\n' +
          'export function Page() {\n  return startQuery().todos({ limit: 2 }).map((todo) => <Row key={todo.id} todo={todo} extra={4} base={SIZES.avatar} />);\n}',
        setup: "import { SIZES } from '../ambient/passed/settings';\nfunction Sum({ user, a, b }: { user: User; a: number; b: number }) {\n  return <i>{user.avatar({ size: a + b })}</i>;\n}\n{{recipe}}",
        reads: ['User.avatar'],
      },
      {
        id: 'read-in-reader',
        when: 'A reader of a live query passes on a value only the reader knows',
        title: 'Keep the value in a module-level signal, which the live query follows, or pass a literal',
        before: 'function Header({ size }: { size: number }) {\n  return <Avatar user={me.data.value!} size={size} />;\n}',
        after: 'export const size = signal(24);\nfunction Header() {\n  return <Avatar user={me.data.value!} size={size.value} />;\n}',
      },
      {
        id: 'definition-argument',
        when: 'The data comes from a definition, whose query starts with its argument alone',
        title: 'Make the value part of the definition\'s argument and read the field in the definition',
        before: 'const viewerQuery = defineQuery((query) => query.viewer);\nexport function Page({ size }: { size: number }) {\n  const user = startQuery(viewerQuery);\n  return user && <Avatar user={user} size={size} />;\n}',
        after: 'const viewerQuery = defineQuery((query, size: number) => query.viewer?.avatar({ size }));\nexport function Page({ size }: { size: number }) {\n  const src = startQuery(viewerQuery, size);\n  return <img src={src ?? \'\'} />;\n}',
        setup: AVATAR + '{{recipe}}',
        reads: ['User.avatar'],
      },
    ],
  },
  TACTIQL1013: {
    title: 'Computed key on schema data does not name a field',
    rule: 'Read fields by name, or type the key',
    explanation:
      'The compiler selects the field a read names. A computed key (`todo[key]`) works when the key is a literal or is ' +
      'typed as a string literal or a union of them, and then every field it can be is selected. Any other key (a ' +
      '`string`, a number) could read any field at runtime, and only the ones selected are in the response. A helper that reads ' +
      'its input by key can use scalar field names supplied by the caller. For an unbounded record, pass an object with the fields it needs.',
    recipes: [
      {
        id: 'type-key',
        when: 'The key is a parameter typed as any string',
        title: 'Type the key as the field names it can be',
        before: 'function cell(todo: Todo, key: string) {\n  return todo[key];\n}',
        after: "function cell(todo: Todo, key: 'text' | 'done') {\n  return todo[key];\n}",
        // (The key a component passes, typed as the function takes it: a call passing 'text' gives the key itself.)
        setup: "{{recipe}}\nexport function Page({ field }: { field: Parameters<typeof cell>[1] }) {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{String(cell(todo, field))}</p>;\n}",
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'read-by-name',
        when: 'The key is read from other data (a column, a setting)',
        title: 'Read the field by name',
        before: 'String(todo[column.key])',
        after: "String(column.key === 'text' ? todo.text : todo.done)",
        setup: "const columns: { key: string }[] = [{ key: 'text' }];\n" +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{columns.map((column) => {{recipe}})}</p>;\n}",
        reads: ['Todo.text', 'Todo.done'],
      },
      {
        id: 'index-with-parameter',
        when: 'A generic function of the project reads each item by a key it makes from its key parameter (a copy kept in a list, a key it computes)',
        title: 'Read each item with the key parameter itself',
        before: 'function column<T, K extends keyof T>(rows: readonly T[], key: K) {\n  const keys = [key];\n  return rows.map((row) => row[keys[0]!]);\n}',
        after: 'function column<T, K extends keyof T>(rows: readonly T[], key: K) {\n  return rows.map((row) => row[key]);\n}',
        setup: "{{recipe}}\nexport function Page() {\n  return <p>{column(startQuery().todos({ limit: 3 }), 'text').join(', ')}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'keys-in-the-call',
        when: 'A package is given its keys in a list the module holds in a const (`keys: searchKeys`)',
        title: 'Write the list of keys in the call',
        before: "const searchKeys = ['author.name', 'text'];\nconst fuse = new Fuse(todos, { keys: searchKeys });",
        after: "const fuse = new Fuse(todos, { keys: ['author.name', 'text'] });",
      },
      {
        id: 'key-beside-the-data',
        when: "A composition (lodash/fp's flow) names keys of data it gets only when it runs",
        title: 'Hand each step the key and the data in one call',
        before: "const todos = startQuery().todos({ limit: 10 });\n  return flow(sortBy<Todo>('text'), take(5))(todos).length;",
        after: "const todos = startQuery().todos({ limit: 10 });\n  return take(5, sortBy('text', todos)).length;",
        setup: "import { flow, sortBy, take } from 'lodash/fp';\nexport function handler() {\n  {{recipe}}\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'curry-beside-the-data',
        when: 'A curried function (lodash/fp) made in another module is called with the data',
        title: 'Make the function beside the data',
        before: "import { byText } from './sorters';\n\nexport function handler() {\n  return byText(startQuery().todos({ limit: 10 })).length;\n}",
        after: "import { sortBy } from 'lodash/fp';\n\nexport function handler() {\n  return sortBy<Todo>('text')(startQuery().todos({ limit: 10 })).length;\n}",
      },
    ],
  },
  TACTIQL1014: {
    title: 'Two field reads get the same response key',
    rule: 'Read one of the two fields from its own query',
    explanation:
      'Each call of a field with arguments is aliased by a short hash of its arguments, so one selection can read the same ' +
      'field with different arguments. When two different argument sets hash to the same alias, one response would ' +
      'overwrite the other. This is rare and depends on the exact values.',
    recipes: [
      {
        id: 'own-query',
        title: 'Read one of them from its own query, in a child component',
        before: 'const a = q.todos({ limit: 67493 });\nconst b = q.todos({ limit: 48275 });\nreturn <p>{a.length}{b.length}</p>;',
        after: 'const a = q.todos({ limit: 67493 });\nreturn <p>{a.length}<Count limit={48275} /></p>;',
        setup: 'function Count({ limit }: { limit: number }) {\n  return <>{startQuery().todos({ limit }).length}</>;\n}\n' +
          'export function Page() {\n  const q = startQuery();\n  {{recipe}}\n}',
        reads: ['Query.todos'],
      },
    ],
  },
  TACTIQL1015: {
    title: 'Query argument is guarded by something not known when the query starts',
    rule: 'Guard arguments with values known before the query starts',
    explanation:
      'A non-literal argument becomes a variable, computed where the query starts. An expression that is only safe under a ' +
      'guard (`p.opts ? q.todos({ limit: p.opts.limit }) : []`) is evaluated under the same guard there. When the guard ' +
      'itself is not known at that point (it reads query data, or a value computed later), the argument cannot be computed ' +
      'safely. A required argument whose type has no placeholder value (an input object with custom scalars, say) cannot be ' +
      'left empty when its guard does not hold either.',
    recipes: [
      {
        id: 'guard-known-values',
        when: 'The argument may throw before its guards run, or is guarded by something the query cannot evaluate when it starts',
        title: 'Read the value so that it cannot throw, before the query starts, and guard the read with it',
        before: 'const q = startQuery();\nif (!check()) return null;\nreturn <p>{q.todos({ limit: props.filter!.limit }).length}</p>;',
        after: 'const limit = props.filter?.limit;\nconst q = startQuery();\nif (!check()) return null;\nreturn <p>{limit !== undefined && q.todos({ limit }).length}</p>;',
        setup: 'declare function check(): boolean;\n' +
          'export function Page(props: { filter?: { limit: number } }) {\n  {{recipe}}\n}',
        reads: ['Query.todos'],
      },
      {
        id: 'child-with-value',
        when: 'A required argument is known only when its guard holds, and its type has no value to send otherwise',
        title: 'Pass the value to a child component that starts its own query',
        before: 'return <p>{todo && q.todo({ id: todo.text })?.done}</p>;',
        after: 'return <p>{todo && <Done id={todo.text} />}</p>;',
        setup: 'function Done({ id }: { id: string }) {\n  return <>{String(startQuery().todo({ id })?.done)}</>;\n}\n' +
          "export function Page() {\n  const q = startQuery();\n  const todo = q.todo({ id: '1' });\n  {{recipe}}\n}",
        reads: ['Todo.done'],
      },
    ],
  },
  TACTIQL1016: {
    title: 'Field with arguments read as a plain property through a structural type',
    rule: 'Call the field where the data is; pass the result',
    explanation:
      'Schema data passed where a structural type (`{ avatar: string }`) is expected selects the fields that type ' +
      'names. A field with a required argument, or a nullable one with arguments, has no single value to select without ' +
      'them, so it cannot be read as a property.',
    recipes: [
      {
        id: 'call-and-pass',
        when: 'A structural type written in the project names a field with arguments as a plain property',
        title: 'Call the field where the data is, and pass the result',
        before: "function Avatar({ user }: { user: { avatar: string | null } }) {\n  return <img src={user.avatar ?? ''} />;\n}\n" +
          'export function Page() {\n  const user = startQuery().viewer;\n  return user && <Avatar user={user} />;\n}',
        after: "function Avatar({ src }: { src: string | null }) {\n  return <img src={src ?? ''} />;\n}\n" +
          'export function Page() {\n  const user = startQuery().viewer;\n  return user && <Avatar src={user.avatar({ size: 64 })} />;\n}',
        reads: ['User.avatar'],
      },
      {
        id: 'pick-what-is-read',
        when: 'A prop typed with some of a schema type\'s fields (Omit<>, Pick<>) includes a field with arguments',
        title: 'Type the prop by the fields the component reads, or leave the field out',
        before: "function Row({ todo }: { todo: Omit<Todo, 'id'> }) {\n  return <li>{todo.text}</li>;\n}\n" +
          "export function Page() {\n  const { id, ...rest } = startQuery().todos({})[0]!;\n  return <Row key={id} todo={rest} />;\n}",
        after: "function Row({ todo }: { todo: Pick<Todo, 'text'> }) {\n  return <li>{todo.text}</li>;\n}\n" +
          "export function Page() {\n  const { id, ...rest } = startQuery().todos({})[0]!;\n  return <Row key={id} todo={rest} />;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1017: {
    title: 'Structural type nests deeper than the compiler follows',
    rule: 'Take the schema type where a structural type nests without end',
    explanation:
      'Schema data passed where a structural type is expected selects every field the type names, level by level. A type ' +
      'that nests very deep, or refers to itself, would select without end, so the compiler stops and reports it.',
    recipes: [
      {
        id: 'take-schema-type',
        title: 'Take the schema type itself, which becomes a fragment of what is read',
        before: 'type Deep = { text: string; author: { todos: Deep[] } | null };\nfunction show(value: Deep): string {',
        after: 'function show(value: Todo): string {',
        setup: "{{recipe}}\n  return value.text;\n}\n" +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{show(todo)}</p>;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1018: {
    title: 'Callback or component passed by reference could get data from anywhere',
    rule: 'Hand it only to code that passes it your data',
    explanation:
      'A function or component handed to another one (a render prop, a callback, a higher-order component) is called by ' +
      'that code, with whatever data it chooses. When the callee is a function of this project and calls the callback where ' +
      'it is passed in, the compiler adds what every function passed for it reads to the query there. When the callee\'s ' +
      'code is out of sight (a declared function, a library typed with schema types) or it hands the callback to such code, ' +
      'the compiler can only tell which query the data comes from when the callee is generic in it ' +
      '(`<T>(items: T[], render: (item: T) => ...)`): then it can only pass on what is given alongside. A callback that ' +
      'only needs some fields can say so in its type: those fields are then selected where the callee calls it.',
    recipes: [
      {
        id: 'type-callback-parameter',
        when: 'A function written here is called by code out of sight that declares the data it passes',
        title: 'Type the callback\'s parameter with the fields it reads',
        before: 'eachTodo((todo) => out.push(todo.text));',
        after: "eachTodo((todo: Pick<Todo, 'text'>) => out.push(todo.text));",
        setup: 'declare function eachTodo(visit: (todo: Todo) => void): void;\n' +
          'export function Page() {\n  const todos = startQuery().todos({ limit: 2 });\n  const out: string[] = [];\n  {{recipe}}\n  return <p>{todos.length}{out}</p>;\n}',
        reads: ['Query.todos'],
      },
      {
        id: 'make-callee-generic',
        when: 'A function of the project is passed by name to code out of sight that may call it with data from anywhere',
        title: 'Make the callee whose code is out of sight generic in the data it passes on',
        before: 'declare function eachTodo(items: Todo[], visit: (todo: Todo) => void): void;',
        after: 'declare function eachTodo<T>(items: T[], visit: (todo: T) => void): void;',
        setup: '{{recipe}}\nfunction show(todo: Todo) {\n  console.log(todo.text);\n}\n' +
          'export function Page() {\n  const todos = startQuery().todos({ limit: 2 });\n  eachTodo(todos, show);\n  return <p>{todos.length}</p>;\n}',
        reads: ['Todo.text'],
      },
      {
        id: 'render-wrapped',
        when: 'A component is wrapped by a higher-order component, and nothing passed with it carries its data',
        title: 'Render the component where the data is, instead of wrapping it',
        before: 'const Bordered = withBorder(Item);\nexport function Page() {\n  const todo = startQuery().todo({ id: \'1\' });\n  return todo && <Bordered todo={todo} />;\n}',
        after: 'export function Page() {\n  const todo = startQuery().todo({ id: \'1\' });\n  return todo && <Border><Item todo={todo} /></Border>;\n}',
        setup: 'declare function withBorder<P>(component: (props: P) => JSX.Element): (props: P) => JSX.Element;\n' +
          'declare function Border(props: { children: unknown }): JSX.Element;\n' +
          'function Item({ todo }: { todo: Todo }) {\n  return <li>{todo.text}</li>;\n}\n{{recipe}}',
        reads: ['Todo.text'],
      },
      {
        id: 'call-where-data',
        when: 'A function is kept by an object, or handed on with nothing that carries its data, to be called later',
        title: 'Call the function where the data is',
        before: 'const runner = new Runner(show);\nreturn <p>{todos.length}{String(!!runner)}</p>;',
        after: 'todos.forEach(show);\nreturn <p>{todos.length}</p>;',
        setup: 'class Runner {\n  constructor(public visit: (todo: Todo) => void) {}\n}\nfunction show(todo: Todo) {\n  console.log(todo.text);\n}\n' +
          'export function Page() {\n  const todos = startQuery().todos({ limit: 2 });\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1019: {
    title: 'A string where a field name goes names no field, and is near one',
    rule: 'Write the field name as the schema spells it',
    explanation:
      'A library that reads rows by key (lodash\'s `sortBy(todos, \'text\')`, a chart\'s `dataKey="text"`) reads the field ' +
      'the string names, and the compiler selects it. A string there that names no field of the rows is fetched as nothing: ' +
      'the library reads undefined at run time. When a field differs from it only by case or by a letter or two, it is ' +
      'most likely a misspelling of that field, and the diagnostic names it, with a suggested fix that writes it. The fix ' +
      'is a guess, so `tactiql check --fix` lists it and leaves it to you. A string that names a property the code gave ' +
      'the rows itself, or that may be a value rather than a name (the value of lodash\'s `[key, value]` pair), is not said.',
    recipes: [
      {
        id: 'nearest-field',
        when: 'A string at a key of the rows is one or two letters off a field of their type',
        title: 'Write the field it is near',
        before: "const todos = startQuery().todos({ limit: 10 });\n  return <p>{sortBy(todos, 'txet').length}</p>;",
        after: "const todos = startQuery().todos({ limit: 10 });\n  return <p>{sortBy(todos, 'text').length}</p>;",
        setup: 'type Iteratee<T> = ((row: T) => unknown) | string;\n' +
          'declare function sortBy<T>(rows: readonly T[], iteratee: Iteratee<T>): T[];\n' +
          'export function Page() {\n  {{recipe}}\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1020: {
    title: 'A function\'s reads land in no query',
    rule: 'Call the function by its name where the data is',
    explanation:
      'A function that reads schema data gets a fragment, which the places that hand it data spread into their query. ' +
      'When the function is handed on in a way the compiler does not follow back to the data (a wrapper that calls it ' +
      'through a rest parameter, a registry or event bus that keeps it and calls it later, an object of callbacks called by ' +
      'key), nothing spreads the fragment: what it reads is in no query and would be undefined at run time. The compiler ' +
      'finds such functions once every query of the project is linked, and says it where the function is written: ' +
      '`tactiql check` of the whole project and `tactiql codegen --snapshot` say it; a module compiled alone (a dev server, ' +
      'the editor) does not.',
    recipes: [
      {
        id: 'call-by-name',
        when: 'Data from a query reaches the function through code the compiler does not follow',
        title: 'Call the function by its name where the data is',
        before: 'const summary = wrap((t: Todo) => t.text);\n  return <p>{summary(todo)}</p>;',
        after: 'const summary = (t: Todo) => t.text;\n  return <p>{summary(todo)}</p>;',
        setup: 'function wrap<A extends unknown[], R>(f: (...a: A) => R) {\n  return (...a: A) => f(...a);\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' })!;\n  {{recipe}}\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'plain-parameter',
        when: 'The function has to be handed on to a wrapper whose type comes from the function (a debounce, a memo). Not to a bus, ' +
          'registry or object of callbacks that names the data\'s type: there it is read as that data, whatever its parameter says',
        title: 'Type its parameter as the plain values it reads',
        before: 'const summary = wrap((t: Todo) => t.text);',
        after: 'const summary = wrap((t: { text: string }) => t.text);',
        setup: 'function wrap<A extends unknown[], R>(f: (...a: A) => R) {\n  return (...a: A) => f(...a);\n}\n' +
          "export function Page() {\n  const todo = startQuery().todo({ id: '1' })!;\n  {{recipe}}\n  return <p>{summary(todo)}</p>;\n}",
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1030: {
    title: 'Mutation or subscription field is picked by a key the compiler cannot read',
    topic: 'mutations',
    rule: 'Call the field by name',
    explanation:
      'The field after `mutation` / `subscription` decides which operation is compiled at that call. A computed key only ' +
      'works when its type is one string literal; anything else could name a different field at runtime than the one compiled.',
    recipes: [
      {
        id: 'call-by-name',
        title: 'Call each field by its name, and choose between the calls',
        before: "const field: string = pickField();\nreturn mutation[field as 'deleteTodo']({ id });",
        after: 'return archive ? mutation.pin({ id }) : mutation.deleteTodo({ id });',
        setup: "declare function pickField(): 'deleteTodo' | 'pin';\n" +
          'export async function remove(id: string, archive: boolean) {\n  const mutation = startMutation();\n  {{recipe}}\n}',
        reads: ['Mutation.deleteTodo'],
      },
    ],
  },
  TACTIQL1031: {
    title: 'Subscription reducer cannot be followed',
    rule: 'Pass a subscription one reducer, inline or declared in the project',
    explanation:
      'What a reducer reads from each event decides which fields the subscription selects. The compiler has to see the ' +
      'reducer function itself: written inline, or a function declared in the project and passed by name.',
    recipes: [
      {
        id: 'one-reducer',
        title: 'Pass one reducer function, not an expression that picks one',
        before: 'startSubscription().todoAdded({}, reducers[kind]!)',
        after: "startSubscription().todoAdded({}, (all: string[] = [], todo) => (kind === 'first' ? [todo.text, ...all] : [...all, todo.text]))",
        setup: 'declare const reducers: Record<string, (all: string[] | undefined, todo: Todo) => string[]>;\n' +
          'export function Feed({ kind }: { kind: string }) {\n  const texts = {{recipe}};\n  return <p>{texts?.join()}</p>;\n}',
        reads: ['Todo.text'],
      },
    ],
  },
  TACTIQL1032: {
    title: 'A mutation or subscription call does not have its arguments and options where they go',
    topic: 'mutations',
    rule: 'Pass the arguments object, then one options object',
    explanation:
      'The compiler rewrites the call: a mutation takes its arguments object (when the field has arguments) and then its ' +
      'options, `addTodo({ text }, { optimistic })`; a mutation without arguments takes only the options, ' +
      '`markAllRead({ optimistic })`; a subscription takes its arguments, a reducer and options. The compiler reads the ' +
      'options where the runtime does, so a call with more values than that, options written where the arguments go, an ' +
      'option the runtime does not have (`context`, `optimistic`, `patch`, `refetch`, `remove` and `insert` are the options), or ' +
      'spread arguments, whose values could go anywhere, is an error.',
    recipes: [
      {
        id: 'spread',
        when: 'The arguments are spread from an array or tuple',
        title: 'Pass the arguments object and the options explicitly',
        before: 'const args = [{ text }, { refetch: false }] as const;\nmutation.addTodo(...args)',
        after: 'mutation.addTodo({ text }, { refetch: false })',
      },
      {
        id: 'none',
        when: 'A mutation without arguments is given an arguments object before its options',
        title: 'Pass only the options to a mutation without arguments',
        before: "mutation.markAllRead({}, { optimistic: unread.map((n) => ({ __typename: 'Notification' as const, id: n.id, read: true })) })",
        after: "mutation.markAllRead({ optimistic: unread.map((n) => ({ __typename: 'Notification' as const, id: n.id, read: true })) })",
      },
      {
        id: 'arity',
        when: 'The call has more values than the arguments object and one options object',
        title: 'Pass the arguments object, then one options object',
        before: 'mutation.addTodo({ text }, { refetch: false }, { context: {} })',
        after: 'mutation.addTodo({ text }, { refetch: false, context: {} })',
      },
      {
        id: 'order',
        when: 'Options are written into the arguments object',
        title: 'Pass the options second, after the arguments',
        before: 'mutation.toggleTodo({ id: todo.id, optimistic: { id: todo.id, done: !todo.done } })',
        after: 'mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, done: !todo.done } })',
      },
      {
        id: 'option',
        when: 'An option the runtime does not have',
        title: 'Use the options the runtime has',
        before: "mutation.addTodo({ text }, { refetchQueries: ['Todo'] })",
        after: "mutation.addTodo({ text }, { refetch: ['Todo'] })",
      },
    ],
  },
  TACTIQL1033: {
    title: 'Two rewrites of the same code overlap',
    rule: 'Give each call its own statement',
    explanation:
      'The compiler rewrites calls of fields with arguments, startQuery() and mutation/subscription calls in place. Two ' +
      'rewrites that only partly overlap cannot both be applied. Rewrites are made inside out, so this is a bug in the ' +
      'compiler: please report it with the code. Until it is fixed, moving the inner call into a statement of its own ' +
      'gives each call a rewrite of its own.',
    recipes: [
      {
        id: 'report-it',
        title: 'Report it with the code, and meanwhile give the inner call a statement of its own',
        before: 'const text = (await mutation.addTodo({ text: query.todos({ limit })[0].text })).text;',
        after: 'const first = query.todos({ limit })[0];\nconst added = await mutation.addTodo({ text: first.text });',
      },
    ],
  },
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
