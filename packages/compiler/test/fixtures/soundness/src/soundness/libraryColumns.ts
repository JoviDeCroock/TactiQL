import type { ColumnDef } from '@tanstack/react-table';
import type { Todo } from '../graphql';

// Columns declared in a module of their own, handed with the data to one call elsewhere (libraryKeysErrors.ts).
export const todoColumns: ColumnDef<Todo>[] = [{ accessorKey: 'done', header: 'Done' }];
