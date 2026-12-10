import { startQuery } from '../graphql';
import { cell } from './genericCell';

export function ObjectCell() {
  return startQuery().todos({ limit: 2 }).map((todo) => cell(todo, 'author'));
}

function reassigned<T, K extends keyof T>(row: T, column: K, replacement: K) {
  column = replacement;
  return row[column];
}

export function ChangedColumn() {
  return startQuery().todos({ limit: 2 }).map((todo) => reassigned(todo, 'text', 'done'));
}

function value<T, K extends keyof T>(row: T, key: K) {
  return row[key];
}

export function CallPickedField() {
  return startQuery().todos({ limit: 2 }).map((todo) => value(todo, 'note')({ locale: 'nl' }));
}

function forwarded<T, K extends keyof T>(row: T, key: K) {
  return cell(row, key);
}

export function ForwardedColumn() {
  return startQuery().todos({ limit: 2 }).map((todo) => forwarded(todo, 'done'));
}

function aliased<T, K extends keyof T>(row: T, key: K) {
  const local = row;
  return local[key];
}

export function AliasedColumn() {
  return startQuery().todos({ limit: 2 }).map((todo) => aliased(todo, 'done'));
}
