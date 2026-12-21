import { Component } from 'react';
import { get, pick } from 'lodash-es';
import { getCoreRowModel, useReactTable, type ColumnDef } from 'tanstack-table-v8';
import { startQuery, type Todo, type User } from '../graphql';

// A parameter whose schema objects the function gets as fragments of their own (typed with some of a schema type's fields,
// or an object holding schema data), handed whole to a package that reads it by a path or a key: what the package reads
// below the member is in no fragment. Each is said (TACTIQL1007), in the function itself, or at the caller's data where a
// generic function of the project hands it on. A key that names no such member reads what the type names, and is quiet.
type MemberPathRow = Pick<Todo, 'text' | 'author'>;

function memberPathName(row: MemberPathRow) {
  return String(get(row, 'author.name'));
}
function memberPathPicked(row: MemberPathRow) {
  return JSON.stringify(pick(row, ['author.name']));
}
function memberPathKeyed(row: MemberPathRow, key: string) {
  return String(get(row, key));
}
function memberPathHeld(holder: { author: User | null; label: string }) {
  return `${holder.label} ${String(get(holder, 'author.name'))}`;
}
function memberPathProps(props: { todo: Todo }) {
  return String(get(props, 'todo.text'));
}
function memberPathText(row: MemberPathRow) {
  return String(get(row, 'text'));
}
function memberPathOf<T extends object>(row: T) {
  return String(get(row, 'author.name'));
}
const memberPathColumns: ColumnDef<MemberPathRow>[] = [{ accessorKey: 'author.name' }];
function memberPathTable(row: MemberPathRow) {
  const table = useReactTable({ data: [row], columns: memberPathColumns, getCoreRowModel: getCoreRowModel() });
  return table.getRowModel().rows.map((entry) => entry.getVisibleCells().map((cell) => String(cell.getValue())).join()).join();
}

function MemberPathTyped({ todo }: { todo: MemberPathRow }) {
  return <p>{memberPathName(todo)}</p>;
}
function MemberPathGeneric({ todo }: { todo: MemberPathRow }) {
  return <p>{memberPathOf(todo)}</p>;
}

export function MemberPathGet() {
  return <p>{memberPathName(startQuery().todos({ limit: 101 })[0]!)}</p>;
}
export function MemberPathPick() {
  return <p>{memberPathPicked(startQuery().todos({ limit: 102 })[0]!)}</p>;
}
export function MemberPathKey() {
  return <p>{memberPathKeyed(startQuery().todos({ limit: 103 })[0]!, 'author.name')}</p>;
}
export function MemberPathHolder() {
  const todo = startQuery().todos({ limit: 104 })[0]!;
  return <p>{memberPathHeld({ author: todo.author, label: todo.text })}</p>;
}
export function MemberPathPropsObject() {
  return <p>{memberPathProps({ todo: startQuery().todos({ limit: 105 })[0]! })}</p>;
}
export function MemberPathProp() {
  return <MemberPathTyped todo={startQuery().todos({ limit: 106 })[0]!} />;
}
export function MemberPathGenericProp() {
  return <MemberPathGeneric todo={startQuery().todos({ limit: 107 })[0]!} />;
}
export function MemberPathRows() {
  return <p>{memberPathTable(startQuery().todos({ limit: 108 })[0]!)}</p>;
}
export function MemberPathQuiet() {
  return <p>{memberPathText(startQuery().todos({ limit: 109 })[0]!)}</p>;
}

// A class component's props typed with some of a schema type's fields, which the compiler does not trace, handed to a
// generic function of the project: refused in the class (TACTIQL1001) where the function reads into an object field;
// where it reads only fields the type names, those are selected where the data is passed.
type MemberPathClassProps = { todo: Omit<Todo, 'note' | 'comments'> };
function memberPathTexts<T extends object>(row: T) {
  return `${String(get(row, 'text'))} ${String(get(row, 'done'))}`;
}
class MemberPathClassNamed extends Component<MemberPathClassProps> {
  render() {
    const { todo } = this.props;
    return <p>{memberPathOf(todo)}</p>;
  }
}
class MemberPathClassTexts extends Component<MemberPathClassProps> {
  render() {
    const { todo } = this.props;
    return <p>{memberPathTexts(todo)}</p>;
  }
}
export function MemberPathClass() {
  return <MemberPathClassNamed todo={startQuery().todos({ limit: 110 })[0]!} />;
}
export function MemberPathClassText() {
  return <MemberPathClassTexts todo={startQuery().todos({ limit: 111 })[0]!} />;
}
