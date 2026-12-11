import { startQuery, type Todo } from '../graphql';

// A guard that ran before the call that starts the query held when it started: no condition of the query, read once (QA13 #16).
export function usePreviousGuard(todo: Todo, settings: { open: boolean }) {
  if (!settings.open) return null;
  return startQuery(todo).text;
}

export function useTernaryGuard(todo: Todo, settings: { open: boolean }) {
  return settings.open ? startQuery(todo).text : null;
}

export function usePlainGuard(settings: { open: boolean }) {
  if (!settings.open) return null;
  return startQuery().todo({ id: '1' })?.text;
}

// A guard after the call is written into it as a variable and tested again where the code is: a getter would run
// twice and could answer otherwise. One the compiler can see is no variable: what it guards is fetched.
export class Toggle {
  #answers: boolean[] = [];
  get open(): boolean {
    return this.#answers.shift() ?? false;
  }
}

export function useGetterAfterStart(toggle: Toggle) {
  const query = startQuery();
  if (!toggle.open) return null;
  return query.todo({ id: '1' })?.text;
}

// One typed as a plain property is taken as one: the development check reports the read the request left out.
export function usePropertyAfterStart(settings: { open: boolean }) {
  const query = startQuery();
  if (!settings.open) return null;
  return query.todo({ id: '1' })?.text;
}

// A value passed to a function whose fragment takes it as a field argument is copied into the call. One that runs a
// getter that may throw is evaluated there only where its guards hold, unless they held when the query started.
export class Page {
  #first = 5;
  get first(): number {
    if (this.#first < 0) throw new Error('no page');
    return this.#first;
  }
}

function countComments(todo: Todo, first: number) {
  return todo.comments({ first }).length;
}

export function usePassedUnderHeldGuard(settings: { ready: boolean; page: Page }) {
  if (settings.ready) {
    const query = startQuery();
    return countComments(query.todo({ id: '1' })!, settings.page.first);
  }
  return 0;
}

export function usePassedUnderLaterGuard(settings: { ready: boolean; page: Page }) {
  const query = startQuery();
  if (settings.ready) return countComments(query.todo({ id: '1' })!, settings.page.first);
  return 0;
}
