import type { Column } from 'data-grid';
import type { Todo } from '../graphql';

// Columns of a grid held in another module (dataGrid.tsx, dataGridErrors.tsx).
export const importedColumns: readonly Column<Todo>[] = [{ key: 'text', name: 'Text', renderCell: ({ row }) => row.text }];
declare function keep(value: unknown): string;
export const leakyColumns: readonly Column<Todo>[] = [{ key: 'text', name: 'Text', renderCell: ({ row }) => keep(row) }];
