import { Column, DataTable, type ColumnProps } from 'column-table';
import { Bar, BarChart } from 'recharts';
import { startQuery } from '../graphql';

// 2. A key known only when the program runs: TACTIQL1013 at it.
export function ColumnByName({ name }: { name: string }) {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()}>
      <Column field="text" />
      <Column field={name} />
    </DataTable>
  );
}

export function SeriesByName({ name }: { name: string }) {
  return <BarChart data={startQuery().todos({ limit: 5 })}>{[{ key: 'done' }, { key: name }].map((series) => <Bar key={series.key} dataKey={series.key} />)}</BarChart>;
}

// The rest keep the table's TACTIQL1352, naming the prop that keeps it.
// 3., 4. A string known only when the program runs, at a prop that is no key.
export function SortByName({ by }: { by: string }) {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()} sortField={by}>
      <Column field="text" />
    </DataTable>
  );
}

// 5. A list of strings handed in.
export function FilterFields({ fields }: { fields: string[] }) {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()} globalFilterFields={fields}>
      <Column field="text" />
    </DataTable>
  );
}

// 6. An object handed in whose type has strings in it.
export function StyleHandedIn({ style }: { style: { minWidth?: string } }) {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()} tableStyle={style}>
      <Column field="text" />
    </DataTable>
  );
}

// 7. A function the table calls with a row that reads of it.
export function ColumnBody() {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()}>
      <Column field="text" />
      <Column field="done" body={(row) => row.tags.length} />
    </DataTable>
  );
}

export function RowClick() {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()} onRowClick={(event) => console.log(event.data.text)}>
      <Column field="done" />
    </DataTable>
  );
}

// 8. A string known only when the program runs, at a prop the DOM does not take.
export function ExportName({ name }: { name: string }) {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()} exportFilename={name}>
      <Column field="text" />
    </DataTable>
  );
}

// Columns from a list the compiler cannot see (a parameter), and a component of this project among the columns.
export function ColumnsHandedIn({ list }: { list: ColumnProps[] }) {
  return <DataTable value={startQuery().todos({ limit: 5 }).slice()}>{list.map((column) => <Column key={column.field} {...column} />)}</DataTable>;
}

function DoneColumn() {
  return <Column field="done" />;
}

export function ProjectColumn() {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()}>
      <Column field="text" />
      <DoneColumn />
    </DataTable>
  );
}
