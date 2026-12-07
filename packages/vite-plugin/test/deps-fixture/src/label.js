// The helper's code, which the compiler does not see (it reads `label.d.ts`).
export function label(user) {
  return Object.values(user).join(' ');
}
