export function cell<T, K extends keyof T>(row: T, column: K) {
  return String(row[column]);
}
