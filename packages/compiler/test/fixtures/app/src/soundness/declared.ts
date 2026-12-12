import { startQuery } from '../graphql';
import { passDeclared } from './declaredModule';

// Declared in a `.d.ts` as a global, implemented by a script of the project: the
// checker merges them, and the implementation is what runs.
export function DeclaredGlobal() {
  const t = startQuery().todo({ id: '1' })!;
  return tactiqlPassGlobal(t).text;
}

// Declared by a module's `.d.ts`: whatever implements it is out of sight.
export function DeclaredModule() {
  const t = startQuery().todo({ id: '1' })!;
  return passDeclared(t).text;
}
