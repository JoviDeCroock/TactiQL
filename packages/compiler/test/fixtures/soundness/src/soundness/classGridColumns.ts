import type { ColDef } from 'class-grid';
import type { Todo } from '../graphql';

// Columns of a grid held in another module (classGrid.tsx): read through `importedRegistry`.
export const importedColumns: ColDef<Todo>[] = [{ field: 'text' }, { headerName: 'Done', valueGetter: (params) => params.data?.done }];
// A renderer typed any in another module's list, whose parameter does not carry the row (classGridErrors.tsx).
export const untypedColumns: ColDef<Todo>[] = [{ headerName: 'Done', cellRenderer: (params: any) => String(params.data.done) }];
