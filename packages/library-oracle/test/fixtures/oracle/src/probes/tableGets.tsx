import { get } from 'lodash';
import { createColumnHelper as createColumnHelperV8, flexRender, getCoreRowModel, useReactTable } from 'tanstack-table-v8';
import { createColumnHelper, tableFeatures, useTable } from '@tanstack/react-table';
import { startQuery, type Todo } from '../graphql';
export { __React, __ReactDOM } from './_rt';

// A column helper's function reading the row by lodash's get with a path (QA20a): said at the row. Was: silent, and the
// cell rendered empty.
const helperV8 = createColumnHelperV8<Todo>();
const getColumnsV8 = [helperV8.accessor((row) => get(row, 'author.name'), { id: 'author', cell: (info) => <i>{info.getValue()}</i> })];
export function V8HelperGet() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useReactTable({ data: todos as Todo[], columns: getColumnsV8, getCoreRowModel: getCoreRowModel() });
  return <table><tbody>{table.getRowModel().rows.map((row) => <tr key={row.id}>{row.getVisibleCells().map((cell) => <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}</tr>)}</tbody></table>;
}

const features = tableFeatures({});
const helper = createColumnHelper<typeof features, Todo>();
const getColumns = helper.columns([helper.accessor((row) => get(row, 'author.name'), { id: 'author', header: 'Author' })]);
export function V9HelperGet() {
  const todos = startQuery().todos({ limit: 2 });
  const table = useTable({ features, columns: getColumns, data: todos });
  return <table><tbody>{table.getRowModel().rows.map((row) => <tr key={row.id}>{row.getAllCells().map((cell) => <td key={cell.id}><table.FlexRender cell={cell} /></td>)}</tr>)}</tbody></table>;
}
