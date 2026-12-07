// The helper's code, which the compiler does not see (it reads `format.d.ts`).
export function format(row) {
  return Object.values(row).join(' ');
}
