import { Column, DataTable } from 'column-table';
import { Bar, BarChart } from 'recharts';
import { startQuery, type Todo } from '../graphql';

// A function handed to a package's element or to one of its children, which the library types any (PrimeReact's `body`,
// recharts' `dataKey`), whose parameter the app types as a row of what the element is given: followed as if the library
// called it with a row, so what it reads is selected.
export function Body() {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()}>
      <Column field="text" />
      <Column header="Tags" body={(todo: Todo) => todo.tags.length} />
    </DataTable>
  );
}

// Held in a const of the component.
export function BodyConst() {
  const done = (todo: Todo) => (todo.done ? 'yes' : 'no');
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()}>
      <Column field="text" />
      <Column header="Done" body={done} />
    </DataTable>
  );
}

// Typed by the fields it reads.
export function BodyPicked() {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()}>
      <Column field="text" />
      <Column header="Done" body={(todo: Pick<Todo, 'done'>) => String(todo.done)} />
    </DataTable>
  );
}

// A row a member of the parameter holds (`event.data`), on the element itself.
export function RowEvent() {
  return (
    // @ts-expect-error: the generated Todo is an interface, which TypeScript does not let stand for DataTableValue's index signature; the annotated row is the form under test
    <DataTable value={startQuery().todos({ limit: 5 }).slice()} onRowClick={(event: { data: Todo }) => console.log(event.data.author?.name)}>
      <Column field="text" />
    </DataTable>
  );
}

// A chart's child.
export function ChartKey() {
  return (
    <BarChart data={startQuery().todos({ limit: 5 })}>
      <Bar dataKey={(todo: Todo) => todo.tags.length} />
    </BarChart>
  );
}
