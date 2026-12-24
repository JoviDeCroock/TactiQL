# State, tables and libraries

How to keep a selection in state, use a store or signals, and hand query data to a table, a chart or
lodash.

On this page:

- [State, stores and class components](#state-stores-and-class-components)
- [Preact signals](#preact-signals)
- [Tables](#tables), [grids](#grids-given-the-rows-and-the-columns-together) and
  [charts](#columns-and-series-given-as-children)
- [Libraries that read fields by name](#libraries-that-read-fields-by-name), such as lodash

One rule explains most of this page. The compiler has to see which query an object came from and
which fields are read of it. Where it can't, hand over ids or plain objects:

```tsx fragment
todos.map((todo) => ({ id: todo.id, text: todo.text }))
```

## State, stores and class components

| Where the data goes | What to do |
| --- | --- |
| `useState`, `useReducer` or `useRef` that only this component sets | Schema objects are fine |
| State whose setter a child gets | Keep the id, and look the object up in the query's data |
| A store such as zustand | Put in ids or plain objects |
| A class component | Rewrite it as a function |

### Keep the id

This is the default choice. The lookup finds the current object, also after a refetch. [Pattern
3](patterns.md#patterns) shows it for a selection. Here it is for a list the user reorders:

```tsx
// src/Reorder.tsx
import { useState } from 'react';
import { startQuery } from './graphql';
export function Reorder() {
  const todos = startQuery().todos({ limit: 20 });
  const [order, setOrder] = useState(() => todos.map((todo) => todo.id));
  const rows = order.flatMap((id) => todos.filter((todo) => todo.id === id));
  return (
    <ul>
      {rows.map((todo) => <li key={todo.id}>{todo.text}</li>)}
      <button onClick={() => setOrder([...order].reverse())}>Reverse</button>
    </ul>
  );
}
```

A todo that the query brings later is not in `order` until you add its id. One the query no longer
returns drops out of the rows.

### Keep the object in local state

State that only its own component sets may hold a schema object. Reads through the state are fetched
like reads of the list.

```tsx
// src/Selected.tsx
import { useState } from 'react';
import { startQuery, type Todo } from './graphql';
export function Selected() {
  const todos = startQuery().todos({ limit: 20 });
  const [selected, setSelected] = useState<Todo | null>(null);
  return (
    <div>
      {todos.map((todo) => (
        <button key={todo.id} onClick={() => setSelected((previous) => (previous?.id === todo.id ? null : todo))}>{todo.text}</button>
      ))}
      {selected && <p>{selected.status}</p>}
    </div>
  );
}
```

The state keeps the object it was given. After a refetch it shows the old values until it is set
again, and the console says so once in development. Keep the id if that matters.

A ref and a reducer work the same way:

```tsx
// src/Picked.tsx
import { useRef } from 'react';
import { startQuery, type Todo } from './graphql';
export function Picked() {
  const todos = startQuery().todos({ limit: 20 });
  const picked = useRef<Todo | null>(null);
  return (
    <div>
      {todos.map((todo) => (
        <button key={todo.id} onClick={() => { picked.current = todo; }}>{todo.text}</button>
      ))}
      <button onClick={() => alert(picked.current?.status)}>Show</button>
    </div>
  );
}
```

```tsx
// src/Chosen.tsx
import { useReducer } from 'react';
import { startQuery, type Todo } from './graphql';
type Choice = { chosen: Todo | null };
type Choose = { type: 'choose'; todo: Todo } | { type: 'clear' };
function choose(state: Choice, action: Choose): Choice {
  return action.type === 'choose' ? { chosen: action.todo } : { ...state, chosen: null };
}
export function Chosen() {
  const todos = startQuery().todos({ limit: 20 });
  const [state, dispatch] = useReducer(choose, { chosen: null });
  return (
    <div>
      {todos.map((todo) => (
        <button key={todo.id} onClick={() => dispatch({ type: 'choose', todo })}>{todo.text}</button>
      ))}
      {state.chosen && <p>{state.chosen.status}</p>}
    </div>
  );
}
```

The compiler follows these under three conditions (TACTIQL1001 otherwise):

- **The setter, `dispatch` or ref stays in the component.** To let a child choose, hand it a
  function that calls `dispatch`.
- **The value is replaced, never changed in place.** Write `ref.current = [...ref.current, todo]`
  rather than `ref.current.push(todo)`. The same goes for a list in state or in a reducer.
- **The reducer is a function of the same module**, not exported and used by one `useReducer`.

### Stores

The compiler sees the query and it sees the component that reads the store, but not that the store
connects them. Put in plain objects with the fields the readers need, made where the query's data
is:

```tsx
// src/rows.ts
import { create } from 'zustand';
export interface Row { id: string; text: string }
export const useRows = create<{ rows: Row[]; setRows: (rows: Row[]) => void }>()((set) => ({
  rows: [],
  setRows: (rows) => set({ rows }),
}));

// src/RowLoader.tsx
import { useEffect } from 'react';
import { startQuery } from './graphql';
import { useRows } from './rows';
export function RowLoader() {
  const todos = startQuery().todos({ limit: 20 });
  const setRows = useRows((state) => state.setRows);
  useEffect(() => setRows(todos.map((todo) => ({ id: todo.id, text: todo.text }))), [todos, setRows]);
  return null;
}

// src/RowList.tsx
import { useRows } from './rows';
export function RowList() {
  const rows = useRows((state) => state.rows);
  return <ul>{rows.map((row) => <li key={row.id}>{row.text}</li>)}</ul>;
}
```

### Class components

Reading `this.props` of schema data is reported once per class (TACTIQL1001). Write the component as
a function: state goes to `useState`, and `componentDidMount` to `useEffect`. A class that gets no
schema data, such as an error boundary, is fine.

## Preact signals

Signals from `@preact/signals` work in arguments and conditions like other state. Set `.value` in an
event handler or an effect, and the query starts again with the new value.

```tsx
// src/TodoSearch.tsx
import { useSignal } from '@preact/signals';
import { startQuery } from './graphql';

export function TodoSearch() {
  const limit = useSignal(10);
  const details = useSignal(false);
  const todos = startQuery().todos({ limit: limit.value });           // $limit
  return (
    <div>
      <button onClick={() => (limit.value += 10)}>More</button>
      <button onClick={() => (details.value = !details.value)}>Details</button>
      {todos.map((todo) => <p key={todo.id}>{todo.text} {details.value && todo.status}</p>)}  {/* @include(if: $details) */}
    </div>
  );
}
```

```graphql
query TodoSearchQuery($limit: Int, $details: Boolean!) {
  todos_10fafee0: todos(limit: $limit) {
    id
    status @include(if: $details)
    text
  }
}
```

Setting a signal while rendering, before the read, is an error (TACTIQL1004). To hold a query's
result in signals, see [Queries as signals](signals.md).

## Tables

TanStack Table takes the query's data as it is when every column has an `accessorKey`. A dotted name
is a path:

```tsx
// src/TodoTable.tsx
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
import { useMemo } from 'react';
import { startQuery, type Todo } from './graphql';

const columns: ColumnDef<Todo>[] = [
  { accessorKey: 'text', header: 'Text' },
  { accessorKey: 'author.name', header: 'Author' },
];

export function TodoTable() {
  const todos = startQuery().todos({ limit: 20 });
  const data = useMemo(() => [...todos], [todos]);
  const table = useReactTable({ data, columns, getCoreRowModel: getCoreRowModel() });
  return (
    <table>
      <tbody>
        {table.getRowModel().rows.map((row) => (
          <tr key={row.id}>
            {row.getVisibleCells().map((cell) => <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
```

Keep `data` in `useMemo`. TanStack Table resets its state when it gets a new array, so with pagination a
new one on every render can loop.

With `createColumnHelper()` or an `accessorFn`, `Todo` rows are refused (TACTIQL1001), because the
compiler can't tell which query the rows came from. Make plain rows from the query's data, and type
the columns by that row:

```tsx
// src/TodoRowsTable.tsx
import { createColumnHelper, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table';
import { useMemo } from 'react';
import { startQuery } from './graphql';

interface Row { id: string; text: string; author: string }

const helper = createColumnHelper<Row>();
const columns = [
  helper.accessor('text', { header: 'Text' }),
  helper.accessor('author', { header: 'Author' }),
];

export function TodoRowsTable() {
  const todos = startQuery().todos({ limit: 20 });
  const data = useMemo(() => todos.map((todo): Row => ({ id: todo.id, text: todo.text, author: todo.author.name })), [todos]);
  const table = useReactTable({ data, columns, getCoreRowModel: getCoreRowModel(), getRowId: (row) => row.id });
  return (
    <table>
      <tbody>
        {table.getRowModel().rows.map((row) => (
          <tr key={row.id}>
            {row.getVisibleCells().map((cell) => <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
```

```graphql
query TodoTableQuery { todos_eae30699: todos(limit: 20) { author { id name } id text } }
query TodoRowsTableQuery { todos_eae30699: todos(limit: 20) { author { id name } id text } }
```

Every field a row takes is fetched. Do the same for a virtual list's item renderer, or any library
that calls you back with data it was given.

### Grids given the rows and the columns together

Some grids take rows and columns as props of one element, such as AG Grid's `<AgGridReact<Todo>>`
and react-data-grid's `<DataGrid>`. Hand them the query's data directly. Each column selects the
field it names or reads.

```tsx
// src/TodoGrid.tsx
import { AgGridReact } from 'ag-grid-react';
import type { ColDef, ICellRendererParams } from 'ag-grid-community';
import { startQuery, type Todo } from './graphql';

const columns: ColDef<Todo>[] = [
  { field: 'text' },
  { field: 'author.name', headerName: 'Author' },
  { headerName: 'Open', cellRenderer: (params: ICellRendererParams<Todo>) => (params.data?.status === 'OPEN' ? 'yes' : 'no') },
];

export function TodoGrid() {
  const todos = startQuery().todos({ limit: 20 });
  return <AgGridReact<Todo> rowData={[...todos]} columnDefs={columns} />;
}

// src/TodoDataGrid.tsx
import { DataGrid, type Column } from 'react-data-grid';
import { startQuery, type Todo } from './graphql';

const columns: readonly Column<Todo>[] = [{ key: 'text', name: 'Text', renderCell: ({ row }) => row.text }];

export function TodoDataGrid() {
  const todos = startQuery().todos({ limit: 20 });
  return <DataGrid columns={columns} rows={todos} />;
}
```

```graphql
query TodoGridQuery { todos_eae30699: todos(limit: 20) { author { id name } id status text } }
query TodoDataGridQuery { todos_eae30699: todos(limit: 20) { id text } }
```

Keep the columns where the compiler can read them:

- Write them in the element or in a module-level `const`, here or in another module. Columns that
  arrive as a prop are refused (TACTIQL1352).
- Type a cell function's parameter by the row: `(params: ICellRendererParams<Todo>) => ...`.
  Untyped, it is refused (TACTIQL1352).
- Write a column's functions in the module that renders the grid (TACTIQL1055).
- After spreading props, `<AgGridReact {...props} />`, pass the rows explicitly (TACTIQL1007).

A dotted `field`, such as `'author.name'`, is a path.

### Columns and series given as children

Other libraries take columns or series as child elements, such as PrimeReact's `<DataTable>` or a
recharts chart. The children's keys select the fields. Write the children in the same place as the
element that gets the data.

```tsx
// src/TodoColumns.tsx
import { Column } from 'primereact/column';
import { DataTable } from 'primereact/datatable';
import { startQuery, type Todo } from './graphql';

export function TodoColumns() {
  const todos = startQuery().todos({ limit: 20 });
  return (
    <DataTable value={[...todos]}>
      <Column field="text" header="Text" />
      <Column header="Author" body={(todo: Todo) => todo.author.name} />
    </DataTable>
  );
}

// src/TodoChart.tsx
import { Bar, BarChart, XAxis } from 'recharts';
import { startQuery } from './graphql';

export function TodoChart() {
  const todos = startQuery().todos({ limit: 20 });
  return (
    <BarChart data={[...todos]}>
      <XAxis dataKey="text" tickFormatter={(value) => value.toUpperCase()} />
      <Bar dataKey="status" />
    </BarChart>
  );
}
```

```graphql
query TodoColumnsQuery { todos_eae30699: todos(limit: 20) { author { id name } id text } }
query TodoChartQuery { todos_eae30699: todos(limit: 20) { id status text } }
```

Type a function that gets a row. Without the type the compiler can't follow it:

```tsx error TACTIQL1352
// src/AuthorColumn.tsx
import { Column } from 'primereact/column';
import { DataTable } from 'primereact/datatable';
import { startQuery } from './graphql';

export function AuthorColumn() {
  const todos = startQuery().todos({ limit: 20 });
  return (
    <DataTable value={[...todos]}>
      <Column header="Author" body={(todo) => todo.author.name} />
    </DataTable>
  );
}
```

Here `body={(todo: Todo) => todo.author.name}` fixes it.

A function that gets a single value, such as a chart's `tickFormatter`, can format it freely. If you
spread the children's props or wrap a column in a component of your own, hand the element plain rows
instead (TACTIQL1352).

## Libraries that read fields by name

Hand schema data straight to a library when its types say what it reads. This works for lodash:

```tsx
// src/SortedTodos.tsx
import { get, sortBy } from 'lodash';
import { startQuery } from './graphql';
export function SortedTodos() {
  const todos = startQuery().todos({ limit: 20 });
  return <ul>{sortBy(todos, 'text').map((todo) => <li key={todo.id}>{get(todo, 'author.name')}</li>)}</ul>;
}
```

```graphql
query SortedTodosQuery { todos_eae30699: todos(limit: 20) { author { id name } id text } }
```

What the compiler understands:

- **A field name** in the call or in a `const` it is given: `sortBy(todos, 'text')`,
  `accessorKey: 'text'`. A dotted name is a path.
- **A callback** in the same call as the data: `sortBy(todos, (todo) => todo.text)`.
- **Chains and groups**: `_(todos).sortBy('text')`, `groupBy`, `keyBy`, `partition`, and matching
  objects such as `filter(todos, { status: 'OPEN' })`.

What it refuses, with the fix:

| Code | Write instead |
| --- | --- |
| `sortBy(todos, column)` or `todo[column]` with `column: string` (TACTIQL1013) | A union of names, `column: 'text' \| 'status'`. Each is fetched |
| An iteratee made by another call, such as `property(...)` (TACTIQL1055) | The function written out |
| Data for a library typed `any`, `unknown` or `object` (TACTIQL1352) | Plain objects with the fields it needs |

The last one, for a chart whose `data` is typed `any[]`:

```tsx error TACTIQL1352
// src/StatusChart.tsx
import { BarChart } from 'charts'; // your chart library
import { startQuery } from './graphql';
export function StatusChart() {
  const todos = startQuery().todos({ limit: 20 });
  return <BarChart data={[...todos]} dataKey="status" />;
}
```

```tsx
// src/StatusChart.tsx
import { BarChart } from 'charts'; // your chart library
import { startQuery } from './graphql';
export function StatusChart() {
  const todos = startQuery().todos({ limit: 20 });
  return <BarChart data={todos.map((todo) => ({ status: todo.status }))} dataKey="status" />;
}
```

`console.log`, `Array.isArray`, `includes`, a `Set` or a `Map` are fine with schema objects. A log
shows only the fields your code reads (TACTIQL1096 warns when that is none).

---

Next: [Mutations](mutations.md) · [All guides](README.md)
