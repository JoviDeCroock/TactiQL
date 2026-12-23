// A reducer of its own module whose state is typed any: useReducer, given it in another module beside schema data, infers
// any for the data (see inferredAnyErrors.tsx).
export function reduceImported(state: any, action: 'keep') {
  return action === 'keep' ? state : null;
}
