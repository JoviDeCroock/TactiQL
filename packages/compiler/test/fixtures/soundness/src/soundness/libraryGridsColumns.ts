import type { ColumnsType } from 'antd-like';
import type { Todo } from '../graphql';

export const importedColumns: ColumnsType<Todo> = [{ dataIndex: 'text', title: 'Text' }];
