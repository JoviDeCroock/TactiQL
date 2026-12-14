import { Column, DataTable } from 'column-table';
import { Bar, BarChart, XAxis } from 'recharts';
import { startQuery } from '../graphql';

// A package's element given rows, whose children name fields of the rows by props of their own. Everything handed to
// the element and its children is accounted for, so what they name is selected (children-columns.ts, rules 1-8). The
// table takes a mutable list (`TValue extends Array<...>`): hence `slice()`.

// 2. A key typed by the child's own type parameter (recharts' `dataKey?: DataKey<T>`).
export function ChartOfTodos() {
  return (
    <BarChart data={startQuery().todos({ limit: 5 })}>
      <XAxis dataKey="text" />
      <Bar dataKey="done" />
    </BarChart>
  );
}

// 2. A plain string a sibling of the same component names a field at; a path names a field of a field.
export function TableOfTodos() {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()}>
      <Column field="text" header="Text" />
      <Column field="author.name" header="By" />
    </DataTable>
  );
}

// 3. A string written in any other plain string prop: selected when it names a field (`sortField`, `groupRowsBy`,
// `dataKey`, one column's `field`), inert when it names none (`rowGroupMode`, `exportFilename`). A header is what React
// renders: `header="done"` selects nothing.
export function TableProps() {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()} sortField="done" groupRowsBy="author.name" rowGroupMode="subheader" dataKey="id" exportFilename="todos">
      <Column field="text" header="done" />
    </DataTable>
  );
}

// 4. A union of string literals: each member that names a field.
export function SortByUnion({ by }: { by: 'text' | 'done' }) {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()} sortField={by}>
      <Column field="text" />
    </DataTable>
  );
}

// 5. A list of strings, and the keys of an object for a prop typed with a string index signature.
export function Filtered({ query }: { query: string }) {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()} globalFilterFields={['text', 'author.name']} filters={{ done: { value: query, matchMode: 'equals' } }}>
      <Column field="text" />
    </DataTable>
  );
}

// 6. What cannot carry a field name: a number, a boolean, an object of written strings, an element.
export function Inert({ order }: { order: 1 | -1 }) {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()} sortOrder={order} scrollable tableStyle={{ minWidth: '50rem' }}>
      <Column field="text" header={<b>Text</b>} style={{ width: '25%' }} />
    </DataTable>
  );
}

// 7. Functions that read nothing of a row: formatted, or reading a member of the event that is no row.
export function Functions() {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()} onRowClick={(event) => console.log(event.index)}>
      <Column field="text" body={(row: unknown) => `${String(row)}`} />
    </DataTable>
  );
}

// 8. A value the DOM takes too (`className`, from React's `HTMLAttributes`).
export function DomProps({ styles }: { styles: string }) {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()} className={styles}>
      <Column field="text" />
    </DataTable>
  );
}

// Columns made from a list the compiler sees: each item is a column, its members the column's props.
const columns = [{ field: 'text', header: 'Text' }, { field: 'done', header: 'Done' }];

export function MappedColumns() {
  return <DataTable value={startQuery().todos({ limit: 5 }).slice()}>{columns.map((column) => <Column key={column.field} {...column} />)}</DataTable>;
}

export function MappedSeries() {
  return (
    <BarChart data={startQuery().todos({ limit: 5 })}>
      {[{ key: 'tags' }, { key: 'done' }].map((series) => <Bar key={series.key} dataKey={series.key} />)}
    </BarChart>
  );
}
