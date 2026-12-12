import { Table, type ColumnsType } from 'antd-like';
import { DataGrid, type GridColDef } from 'mui-like';
import { Bar, BarChart } from 'recharts';
import { startQuery, type Todo } from '../graphql';
import { importedColumns } from './libraryGridsColumns';

// Grids and charts given the rows whole. Each form either selects the field it names or says it cannot.

const antdColumns: ColumnsType<Todo> = [{ dataIndex: 'text', title: 'Text' }];
const muiColumns: GridColDef<Todo>[] = [{ field: 'text', headerName: 'Text' }];
const series = [{ key: 'text' }];
declare function makeColumns(): ColumnsType<Todo>;

// A const of columns the walk does not open (the grid may write the list): what its functions read is not seen.
export function AntdConst() {
  return <Table dataSource={startQuery().todos({ limit: 2 })} columns={antdColumns} rowKey="id" />;
}

export function AntdInline() {
  return <Table dataSource={startQuery().todos({ limit: 2 })} columns={[{ dataIndex: 'text', title: 'Text' }]} rowKey="id" />;
}

export function AntdMade() {
  return <Table dataSource={startQuery().todos({ limit: 2 })} columns={makeColumns()} rowKey="id" />;
}

export function AntdImported() {
  return <Table dataSource={startQuery().todos({ limit: 2 })} columns={importedColumns} rowKey="id" />;
}

// Columns written empty: nothing is read.
export function AntdEmpty() {
  return <Table dataSource={startQuery().todos({ limit: 2 })} columns={[]} rowKey="id" />;
}

export function MuiInline() {
  return <DataGrid rows={startQuery().todos({ limit: 2 })} columns={[{ field: 'text', headerName: 'Text' }]} />;
}

export function MuiConst() {
  return <DataGrid rows={startQuery().todos({ limit: 2 })} columns={muiColumns} />;
}

export function MuiDynamic({ name }: { name: string }) {
  return <DataGrid rows={startQuery().todos({ limit: 2 })} columns={[{ field: name }]} />;
}

export function MuiMixed({ name }: { name: string }) {
  return <DataGrid rows={startQuery().todos({ limit: 2 })} columns={[{ field: 'text' }, { field: name }]} />;
}

// A header that happens to be a field's name selects it: fetched and not read, at worst.
export function MuiHeader() {
  return <DataGrid rows={startQuery().todos({ limit: 2 })} columns={[{ field: 'id', headerName: 'done' }]} />;
}

export function ChartsMapped() {
  return <BarChart data={startQuery().todos({ limit: 2 })}>{series.map((each) => <Bar key={each.key} dataKey={each.key} />)}</BarChart>;
}

// A chart given the rows alone may read any of their fields.
export function ChartsAlone() {
  return <BarChart data={startQuery().todos({ limit: 2 })} />;
}
