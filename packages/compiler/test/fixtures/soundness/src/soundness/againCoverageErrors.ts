import { startQuery, type Todo } from '../graphql';

// An object a call or an await gives: not schema data the function was given (TACTIQL1348).

export function useOptional(holder: { read(): Todo } | null) {
  return startQuery(holder?.read()!).text;
}

export async function useAwaited(source: Promise<Todo>) {
  return startQuery(await source).text;
}
