// Another module's function: the compiler does not open what it returns where it is handed.
export function pickFor(field: string) {
  return { field, descending: false };
}
