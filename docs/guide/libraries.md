# Tables, charts and lodash

Hand query data to a table, a grid, a chart or lodash, and fetch only the fields it shows.

On this page:

- [Tables](#tables), such as TanStack Table
- [Grids](#grids), such as AG Grid
- [Charts and tables with child elements](#charts-and-tables-with-child-elements), such as recharts
- [Libraries that read fields by name](#libraries-that-read-fields-by-name), such as lodash

One rule explains most of this page. The compiler has to see which query an object came from and
which fields are read of it. Where it can't, hand over plain objects:

```tsx fragment
todos.map((todo) => ({ id: todo.id, text: todo.text }))
```

## Tables

Install `@tanstack/react-table`. The samples are for version 9; [version 8](#tanstack-table-8) is below. A table takes the
query's data as it is, and each column selects what its `accessorKey` names or its functions read. A dotted name is a path:

```tsx
// src/TodoTable.tsx
import { tableFeatures, useTable, type ColumnDef } from '@tanstack/react-table';
import { useMemo } from 'react';
import { startQuery, type Todo } from './graphql';

const features = tableFeatures({});
const columns: ColumnDef<typeof features, Todo>[] = [
  { accessorKey: 'text', header: 'Text' },
  { accessorKey: 'author.name', header: 'Author' },
];

export function TodoTable() {
  const todos = startQuery().todos({ limit: 20 });
  const data = useMemo(() => [...todos], [todos]);
  const table = useTable({ features, data, columns });
  return (
    <table>
      <tbody>
        {table.getRowModel().rows.map((row) => (
          <tr key={row.id}>
            {row.getAllCells().map((cell) => <td key={cell.id}><table.FlexRender cell={cell} /></td>)}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
```

Keep `data` in `useMemo`. TanStack Table resets its state when it gets a new array, so with pagination a
new one on every render can loop.

### Tables with a column helper

Type `createColumnHelper` with a row of the fields you show, not with `Todo`. The helper's types work out every dotted path
of the row type, and schema types that name each other (`author.todos.author…`) have no last path: on a large schema the
type check of your editor and `tsc` may never finish. TactiQL also refuses a function given to `helper.accessor()` on `Todo`
rows (TACTIQL1001). Make the rows from the query's data:

```tsx
// src/TodoRowsTable.tsx
import { createColumnHelper, tableFeatures, useTable } from '@tanstack/react-table';
import { useMemo } from 'react';
import { startQuery } from './graphql';

interface Row { id: string; text: string; author: string }

const features = tableFeatures({});
const helper = createColumnHelper<typeof features, Row>();
const columns = helper.columns([
  helper.accessor('text', { header: 'Text' }),
  helper.accessor('author', { header: 'Author' }),
]);

export function TodoRowsTable() {
  const todos = startQuery().todos({ limit: 20 });
  const data = useMemo(() => todos.map((todo): Row => ({ id: todo.id, text: todo.text, author: todo.author.name })), [todos]);
  const table = useTable({ features, data, columns, getRowId: (row) => row.id });
  return (
    <table>
      <tbody>
        {table.getRowModel().rows.map((row) => (
          <tr key={row.id}>
            {row.getAllCells().map((cell) => <td key={cell.id}><table.FlexRender cell={cell} /></td>)}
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

### TanStack Table 8

Version 8 takes the same data and columns under other names, and fetches the same fields:

| Version 9 | Version 8 |
| --- | --- |
| `useTable({ features, data, columns })` | `useReactTable({ data, columns, getCoreRowModel: getCoreRowModel() })` |
| `ColumnDef<typeof features, Todo>` | `ColumnDef<Todo>` |
| `createColumnHelper<typeof features, Row>()` | `createColumnHelper<Row>()` |
| `<table.FlexRender cell={cell} />` | `flexRender(cell.column.columnDef.cell, cell.getContext())` |

## Grids

Some grids take rows and columns as props of one element, such as AG Grid's `<AgGridReact<Todo>>`
and react-data-grid's `<DataGrid>`. Install the grid you use, such as
`npm install ag-grid-react ag-grid-community`. Hand them the query's data directly. Each column selects the
field it names or reads.

```tsx
// src/TodoGrid.tsx
import { AgGridReact } from 'ag-grid-react';
import type { ColDef, ICellRendererParams } from 'ag-grid-community';
import { useMemo } from 'react';
import { startQuery, type Todo } from './graphql';

const columns: ColDef<Todo>[] = [
  { field: 'text' },
  { field: 'author.name', headerName: 'Author' },
  { headerName: 'Open', cellRenderer: (params: ICellRendererParams<Todo>) => (params.data?.status === 'OPEN' ? 'yes' : 'no') },
];

export function TodoGrid() {
  const todos = startQuery().todos({ limit: 20 });
  const rows = useMemo(() => [...todos], [todos]); // a new array makes the grid compare every row
  return <AgGridReact<Todo> rowData={rows} columnDefs={columns} />;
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

## Charts and tables with child elements

Other libraries take columns or series as child elements, such as PrimeReact's `<DataTable>` or a
recharts chart. The children's keys select the fields. Write the children in the same place as the
element that gets the data. A new array on each render only redraws these, so they need no `useMemo`.
Install `primereact` or `recharts` for these samples.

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

Hand schema data straight to a library when its types say what it reads. This works for lodash
(`npm install lodash`, and `npm install -D @types/lodash`):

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
