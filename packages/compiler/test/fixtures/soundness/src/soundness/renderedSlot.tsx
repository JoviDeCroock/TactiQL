import { Column, DataTable } from 'column-table';
import { startQuery } from '../graphql';

// What React renders at a prop that also takes a function of the rows (PrimeReact's DataTable `header` and `footer`,
// typed `ReactNode | ((options: Options<TValue>) => ReactNode)`): a string or an element written there, in place or in a
// const, a template string too, is shown, no key and no function the table calls. The columns name what is selected.
export function FooterTemplate() {
  const todos = startQuery().todos({ limit: 5 }).slice();
  return (
    <DataTable value={todos} footer={`In total there are ${todos.length} todos.`}>
      <Column field="text" />
    </DataTable>
  );
}

export function FooterConst() {
  const todos = startQuery().todos({ limit: 5 }).slice();
  const footer = `In total there are ${todos.length} todos.`;
  return (
    <DataTable value={todos} footer={footer}>
      <Column field="text" />
    </DataTable>
  );
}

export function HeaderElement() {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()} header={<span className="title">Todos</span>}>
      <Column field="text" />
    </DataTable>
  );
}

// (A string that names a field is shown too: `done` is not selected.)
export function HeaderConst() {
  const header = <b>Todos</b>;
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()} header={header} footer="done">
      <Column field="text" />
    </DataTable>
  );
}

// A const that may hold a function (the table calls it with its options, not a row): walked as any other value.
export function FooterEither({ wide }: { wide: boolean }) {
  const todos = startQuery().todos({ limit: 5 }).slice();
  const footer = wide ? (options: { props: { value?: unknown } }) => <b>{String(options.props.value)}</b> : 'Todos';
  return (
    <DataTable value={todos} footer={footer}>
      <Column field="text" />
    </DataTable>
  );
}
