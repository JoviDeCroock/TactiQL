import { defineQuery, startQuery, type Todo } from '../graphql';
import { Comments, Note } from './Note';
import { LocaleContext } from './session';
import { Themed } from './Themed';

// TACTIQL1135: Themed reads a signal its module does not export.
export function OtherModule() {
  return startQuery().todos({ limit: 1 }).map((todo) => <Themed todo={todo} />);
}

// TACTIQL1136: a context the compiler cannot name.
export function Picked({ todo, context }: { todo: Todo; context: typeof LocaleContext }) {
  return todo.note({ locale: useContext(context).locale });
}

// TACTIQL1137: a provider between the query and the component reading the context.
export function Provided() {
  const todos = startQuery().todos({ limit: 1 });
  return (
    <LocaleContext value={{ locale: 'fr', detailed: true }}>
      {todos.map((todo) => <Comments todo={todo} />)}
    </LocaleContext>
  );
}

// TACTIQL1138: a definition runs outside components, where no context can be read.
export const first = defineQuery((query, after: string) => query.todoPages({ first: 1, after }).edges);
export function FromDefinition({ after }: { after: string }) {
  return startQuery(first, after).map((edge) => <Comments todo={edge.node} />);
}

// A signal is fine there.
export function SignalFromDefinition({ after }: { after: string }) {
  return startQuery(first, after).map((edge) => <Note todo={edge.node} />);
}

// TACTIQL1005: a call is neither a prop nor a value every query can compute.
export function Random({ todo }: { todo: Todo }) {
  return todo.note({ locale: String(Math.random()) });
}
