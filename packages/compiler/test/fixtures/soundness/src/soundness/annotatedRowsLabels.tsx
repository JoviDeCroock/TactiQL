import { Column, DataTable } from 'column-table';
import { LabelGrid, sortRows } from 'label-grid';
import { startQuery, type Todo } from '../graphql';

declare function t(key: string): string;

// A row function the app types, beside a label known only when the program runs (libraryKeysLabels.tsx): each rule says
// what it says alone. The label at a member typed plain `string` is said; what the typed function reads is selected.
export function GridTyped() {
  return <LabelGrid rows={startQuery().todos({ limit: 1 })} columns={[{ field: 'text', headerName: t('title'), renderCell: (todo: Todo) => todo.done }]} />;
}
export function SortTyped() {
  return sortRows(startQuery().todos({ limit: 2 }), { field: 'done', label: t('done'), by: (todo: Todo) => todo.text }).map((todo) => todo.id);
}
// Nothing said: a label written in place, and a label where the library takes what React renders (PrimeReact's
// `header`), beside a function typed any by the library that the app types as a row.
export function GridWritten() {
  return <LabelGrid rows={startQuery().todos({ limit: 3 })} columns={[{ field: 'text', headerName: 'Title', renderCell: (todo: Todo) => todo.tags.length }]} />;
}
export function TableTyped({ title }: { title: string }) {
  return (
    <DataTable value={startQuery().todos({ limit: 4 }).slice()}>
      <Column field="text" header={title} />
      <Column header={t('tags')} body={(todo: Todo) => todo.tags.length} />
    </DataTable>
  );
}
