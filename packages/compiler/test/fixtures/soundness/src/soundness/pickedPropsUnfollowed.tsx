import { Component, memo } from 'react';
import { chain, get, omit } from 'lodash-es';
import { createColumnHelper, getCoreRowModel, useReactTable, type ColumnDef } from 'tanstack-table-v8';
import { startQuery, type Todo } from '../graphql';

// A prop typed with some of a schema type's fields, whose object field the component gets a fragment for
// (pickedProps.tsx), where that field is reached by code the compiler does not follow: a library given the prop and a
// path (a string, an array, after omit, under memo, through a chain after the props are spread), a table's column (a
// key that is a path, a cell reading the row through a library, an accessor that does), memo's comparator, a class
// component's field. Each is refused, as it was before such a prop had a fragment: the field's fragment holds only
// what the component reads of it itself.
type Picked = { todo: Pick<Todo, 'author' | 'done'> };

const GetByString = ({ todo }: Picked) => <output>{String(get(todo, 'author.name'))}</output>;
export function PickedGetString() {
  const todo = startQuery().todos({ limit: 41 })[0]!;
  return <GetByString todo={todo} />;
}

const GetByArray = ({ todo }: Picked) => <output>{String(get(todo, ['author', 'name']))}</output>;
export function PickedGetArray() {
  const todo = startQuery().todos({ limit: 42 })[0]!;
  return <GetByArray todo={todo} />;
}

const GetAfterOmit = ({ todo }: Picked) => <output>{String(get(omit(todo, ['done']), 'author.name'))}</output>;
export function PickedOmitGet() {
  const todo = startQuery().todos({ limit: 43 })[0]!;
  return <GetAfterOmit todo={todo} />;
}

const GetUnderMemo = memo(({ todo }: Picked) => <output>{String(get(todo, 'author.name'))}</output>);
export function PickedMemoGet() {
  const todo = startQuery().todos({ limit: 44 })[0]!;
  return <GetUnderMemo todo={todo} />;
}

const GetByChain = ({ todo }: Picked) => <output>{String(chain(todo).get('author.name').value())}</output>;
function SpreadToChain(props: Picked) {
  return <GetByChain {...props} />;
}
export function PickedSpreadChain() {
  const todo = startQuery().todos({ limit: 45 })[0]!;
  return <SpreadToChain todo={todo} />;
}

type Row = Pick<Todo, 'author' | 'done'>;
const keyColumns: ColumnDef<Row>[] = [{ accessorKey: 'author.name', cell: (info) => String(info.getValue()) }];
function KeyTable({ row }: { row: Row }) {
  const table = useReactTable({ data: [row], columns: keyColumns, getCoreRowModel: getCoreRowModel() });
  return <output>{table.getRowModel().rows.map((entry) => entry.getVisibleCells().map((cell) => String(cell.getValue())).join()).join()}</output>;
}
export function PickedColumnKey() {
  const todo = startQuery().todos({ limit: 46 })[0]!;
  return <KeyTable row={todo} />;
}

const originalColumns: ColumnDef<Row>[] = [{ id: 'name', cell: ({ row }) => String(get(row.original, ['author', 'name'])) }];
function OriginalTable({ row }: { row: Row }) {
  const table = useReactTable({ data: [row], columns: originalColumns, getCoreRowModel: getCoreRowModel() });
  return <output>{table.getRowModel().rows.length}</output>;
}
export function PickedColumnOriginal() {
  const todo = startQuery().todos({ limit: 47 })[0]!;
  return <OriginalTable row={todo} />;
}

const helper = createColumnHelper<Row>();
const accessorColumns = [helper.accessor((row) => get(row, 'author.name'), { id: 'name', cell: (info) => String(info.getValue()) })];
function AccessorTable({ row }: { row: Row }) {
  const table = useReactTable({ data: [row], columns: accessorColumns, getCoreRowModel: getCoreRowModel() });
  return <output>{table.getRowModel().rows.length}</output>;
}
export function PickedColumnAccessor() {
  const todo = startQuery().todos({ limit: 48 })[0]!;
  return <AccessorTable row={todo} />;
}

type Authored = { todo: Pick<Todo, 'author'> };
function sameAuthor(previous: Authored, next: Authored) {
  return previous.todo.author?.id === next.todo.author?.id;
}
const ComparedRow = memo(({ todo }: Authored) => <output>{String(todo.author?.name)}</output>, sameAuthor);
export function PickedComparator() {
  const todo = startQuery().todos({ limit: 49 })[0]!;
  return <ComparedRow todo={todo} />;
}

function FieldShow({ todo }: Authored) {
  return <output>{String(todo.author?.name)}</output>;
}
class FieldRelay extends Component<Authored> {
  renderContent = () => <FieldShow {...this.props} />;
  render() {
    return this.renderContent();
  }
}
export function PickedClassField() {
  const todo = startQuery().todos({ limit: 50 })[0]!;
  return <FieldRelay todo={todo} />;
}

// The prop handed on by a class component, from this.props, to a component that reads it out of sight: the class is
// where it is said (TACTIQL1001), as for a prop that is the schema type itself.
const RelayedGet = ({ todo }: Picked) => <output>{String(get(todo, 'author.name'))}</output>;
class GetRelay extends Component<Picked> {
  view = () => {
    const { todo } = this.props;
    return <RelayedGet todo={todo} />;
  };
  render() {
    return this.view();
  }
}
export function PickedClassRelayGet() {
  const todo = startQuery().todos({ limit: 51 })[0]!;
  return <GetRelay todo={todo} />;
}

type Kept = { todo: Omit<Todo, 'note'> };
const SerializedTodo = ({ todo }: Kept) => <output>{JSON.stringify(todo)}</output>;
class SerializeRelay extends Component<Kept> {
  render() {
    return <SerializedTodo todo={this.props.todo} />;
  }
}
export function PickedClassRelaySerialized() {
  const todo = startQuery().todos({ limit: 52 })[0]!;
  return <SerializeRelay todo={todo} />;
}

// A class component reading the prop from this.props through code the compiler does not follow (a library given a path,
// a table whose column key is a path): TACTIQL1001 where this.props' data is handed, as for a prop that is the schema
// type itself.
class ClassGet extends Component<Picked> {
  view = () => {
    const { todo } = this.props;
    return <output>{String(get(todo, 'author.name'))}</output>;
  };
  render() {
    return this.view();
  }
}
export function PickedClassGet() {
  const todo = startQuery().todos({ limit: 53 })[0]!;
  return <ClassGet todo={todo} />;
}

class ClassKeyTable extends Component<{ row: Row }> {
  render() {
    const table = useReactTable({ data: [this.props.row], columns: keyColumns, getCoreRowModel: getCoreRowModel() });
    return <output>{table.getRowModel().rows.map((entry) => entry.getVisibleCells().map((cell) => String(cell.getValue())).join()).join()}</output>;
  }
}
export function PickedClassColumnKey() {
  const todo = startQuery().todos({ limit: 54 })[0]!;
  return <ClassKeyTable row={todo} />;
}
