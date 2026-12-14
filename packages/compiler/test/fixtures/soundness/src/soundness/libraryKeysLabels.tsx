import { LabelGrid, sortRows } from 'label-grid';
import { startQuery } from '../graphql';

declare function t(key: string): string;

// A member typed plain `string` (`headerName`, `label`) holding a string known only when the program runs, in columns or
// options written in place: the library may read the rows by it, so it is said, beside a field named by a literal too.
export function Translated() {
  return <LabelGrid rows={startQuery().todos({ limit: 1 })} columns={[{ field: 'text', headerName: t('title') }]} />;
}
export function FromProp({ title }: { title: string }) {
  return <LabelGrid rows={startQuery().todos({ limit: 2 })} columns={[{ field: 'text', headerName: title }]} />;
}
export function CallField(name: string) {
  return sortRows(startQuery().todos({ limit: 3 }), { field: name }).map((todo) => todo.id);
}
export function CallLabel() {
  return sortRows(startQuery().todos({ limit: 4 }), { field: 'done', label: t('done') }).map((todo) => todo.id);
}
// Nothing said: a label where the library takes what React renders (`header`, `renderHeader`), a string written there
// that names no field, a value that is no string, and the members of a union of string literals (each field selected).
export function Rendered() {
  return <LabelGrid rows={startQuery().todos({ limit: 5 })} columns={[{ field: 'text', header: t('title'), renderHeader: () => t('title') }]} />;
}
export function Written({ size }: { size: number }) {
  return <LabelGrid rows={startQuery().todos({ limit: 6 })} columns={[{ field: 'text', headerName: 'Title', width: size }]} />;
}
export function Union({ key, kind }: { key: 'text' | 'done'; kind: 'Open' | 'Closed' }) {
  return <LabelGrid rows={startQuery().todos({ limit: 7 })} columns={[{ field: key, headerName: kind }]} />;
}
