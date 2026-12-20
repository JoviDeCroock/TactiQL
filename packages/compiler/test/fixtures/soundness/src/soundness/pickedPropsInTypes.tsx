import type { TodoCardProps } from 'acme-cards';
import type { RowProps } from 'acme-table';
import { startQuery, type Todo } from '../graphql';
import type { DeclaredProps } from './pickedPropsDeclared';

// A prop typed with some of a schema type's fields (pickedProps.tsx) where that type is declared outside the module: in
// a package's props type (a workspace package linked into node_modules and read through its declarations, an installed
// package's generic given the app's type) or in the app's own declaration file. Each is followed; a check that took one
// of these types for a library's, which cannot hold the app's data, would leave author.name out of the query.
// (pickedPropsInTypesRefused.tsx has the shapes the compiler refuses.)
type Picked = Pick<Todo, 'text' | 'author'>;

function WorkspaceCard({ todo }: TodoCardProps) {
  return <li>{todo.text}{todo.author?.name}</li>;
}
export function Workspace() {
  const todo = startQuery().todos({ limit: 31 })[0]!;
  return <WorkspaceCard todo={todo} />;
}

function InstalledRow({ row }: RowProps<Picked>) {
  return <li>{row.text}{row.author?.name}</li>;
}
export function Installed() {
  const todo = startQuery().todos({ limit: 32 })[0]!;
  return <InstalledRow row={todo} index={0} />;
}

function DeclaredRow({ todo }: DeclaredProps) {
  return <li>{todo.text}{todo.author?.name}</li>;
}
export function Declared() {
  const todo = startQuery().todos({ limit: 33 })[0]!;
  return <DeclaredRow todo={todo} />;
}
