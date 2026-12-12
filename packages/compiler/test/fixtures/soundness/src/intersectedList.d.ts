// A library whose result is a list intersected with more (TanStack Table 9 types its columns
// `ColumnDef<TFeatures, TData, any>[] & [...TColumns]`): a list to the compiler, and no type reference
// the checker can give type arguments of.
declare module 'intersected-list' {
  export function withTotal<T>(rows: readonly T[]): T[] & { total: number };
}
