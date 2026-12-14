import { Column, DataTable } from 'column-table';
import { startQuery, type Board } from '../graphql';

// A function handed to a child of a package's element whose parameter takes a row the compiler cannot tie to the rows
// (annotatedRows.tsx for those it can): left untyped (typed any by the library), typed so no row fits, typed unknown.
// The table's TACTIQL1352 stands, naming it; untyped, it says to type it as a row.
export function Untyped() {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()}>
      <Column field="text" />
      <Column header="Tags" body={(todo) => todo.tags.length} />
    </DataTable>
  );
}

export function Unfit() {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()}>
      <Column field="text" />
      <Column header="Board" body={(board: Board) => board.name} />
    </DataTable>
  );
}

export function Unknown() {
  return (
    <DataTable value={startQuery().todos({ limit: 5 }).slice()}>
      <Column field="text" />
      <Column header="Tags" body={(todo: unknown) => (todo as { tags: string[] }).tags.length} />
    </DataTable>
  );
}
