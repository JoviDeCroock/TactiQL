/**
 * The codes from TACTIQL1000 to TACTIQL1007, reads the compiler follows and the arguments a query starts with:
 * what each means and the recipes that fix it.
 */
import type { CodeInfo } from './diagnostics.ts';
import { onTodo, onUser, page } from './registry-setups.ts';

/**
 * The registry's entries for TACTIQL1000 to TACTIQL1007, in the registry's order (6 codes): what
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
        id: 'read-before-the-spread',
        when: 'The data is read of an object that a helper makes by spreading the props into one of several objects',
        title: 'Read the data from the props, and only what the helper adds from its result',
        before: 'const { todo, label } = withLabel(props);',
        after: 'const { todo } = props;\nconst { label } = withLabel(props);',
        setup: 'type Props = { todo: Todo; plain?: boolean };\nfunction withLabel(props: Props) {\n' +
          "  if (props.plain) return { ...props, label: '' };\n  return { ...props, label: props.todo.text };\n}\n" +
          'function Item(props: Props) {\n  {{recipe}}\n  return <li>{label} {String(todo.done)}</li>;\n}' + page('Item', 'todo', "todo({ id: '1' })"),
        reads: ['Todo.text', 'Todo.done'],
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
        id: 'call-on-data',
        when: 'It is taken out of its object first, in braces or in a const, or handed on as a value',
        title: 'Call it on its object, where it is read',
        before: 'const { comments } = todo;\n  return <p>{comments({ first: 2 }).length}</p>;',
        after: 'return <p>{todo.comments({ first: 2 }).length}</p>;',
        setup: onTodo('{{recipe}}'),
        reads: ['Todo.comments'],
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
      {
        id: 'one-call-per-value',
        when: 'An argument is each item of a list in a loop',
        title: 'Write one call for each value the loop takes',
        before: 'return SIZES.map((size) => viewer?.avatar({ size }));',
        after: 'return [viewer?.avatar({ size: 24 }), viewer?.avatar({ size: 48 })];',
        setup: 'const SIZES = [24, 48] as const;\nexport function Avatars() {\n  const viewer = startQuery().viewer;\n  {{recipe}}\n}',
        reads: ['Query.viewer', 'User.avatar'],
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
      {
        id: 'one-call-per-value',
        when: 'A field argument is each item of a list in a loop',
        title: 'Write one call for each value the loop takes',
        before: 'return SIZES.map((size) => <img key={size} src={user.avatar({ size }) ?? undefined} />);',
        after: 'return [<img key={24} src={user.avatar({ size: 24 }) ?? undefined} />, <img key={48} src={user.avatar({ size: 48 }) ?? undefined} />];',
        setup: 'const SIZES = [24, 48] as const;\nfunction Avatars({ user }: { user: User }) {\n  {{recipe}}\n}\n' +
          'export function Page() {\n  const viewer = startQuery().viewer;\n  return viewer && <Avatars user={viewer} />;\n}',
        reads: ['Query.viewer', 'User.avatar'],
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
        id: 'type-the-list',
        when: 'Data is put into an empty list without a type, or typed any[], that is read in another function than the one that fills it',
        title: 'Give the list the type of what is put in it',
        before: 'function shown(todo: { id: string; text?: string }) {\n  const rows: any[] = [];\n  [1, 2].forEach(() => { rows.push(todo); });\n  return rows.map((row) => row.text).join();\n}',
        after: 'function shown(todo: { id: string; text?: string }) {\n  const rows: { id: string; text?: string }[] = [];\n  [1, 2].forEach(() => { rows.push(todo); });\n  return rows.map((row) => row.text).join();\n}',
        setup: "{{recipe}}\nexport function Page() {\n  const todo = startQuery().todo({ id: '1' });\n  return todo && <p>{shown(todo)}</p>;\n}",
        reads: ['Todo.text'],
      },
      {
        id: 'type-the-member',
        when: 'Data is put into a member typed `unknown` (the state of a location, what a class or a store keeps), and other code takes it out with a cast or a guard',
        title: 'Type the member with the data that is put in it',
        before: 'type Place = { path: string; state?: unknown };',
        after: 'type Place = { path: string; state?: Todo };',
        setup: "{{recipe}}\nconst labelOf = (place: Place) => (place.state as { text?: string } | undefined)?.text;\nexport function Open() {\n  const [todo] = startQuery().todos({ limit: 1 });\n  const place: Place = { path: `/${todo?.id}`, state: todo };\n  return <p>{labelOf(place)}</p>;\n}",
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
} as const satisfies Record<string, CodeInfo>;
