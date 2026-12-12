import { Later, startQuery, type Todo } from '../graphql';

// startQuery(todo) asks by todo's key: the child needs it to start its request, so it is in the first part under any
// keyFields setting, as a key field is (QA13 #14).
function AskedAgain({ todo }: { todo: Todo }) {
  return <b>{startQuery(todo).text}</b>;
}

function Done({ todo }: { todo: Todo }) {
  return <i>{String(todo.done)}</i>;
}

// The part would bring only the key: it is none, and TACTIQL1345 says why.
export function AskedOnly() {
  const todo = startQuery().todo({ id: '1' })!;
  return <Later pending="pending"><AskedAgain todo={todo} /></Later>;
}

// The part brings done too: it stays.
export function AskedAndDone() {
  const todo = startQuery().todo({ id: '1' })!;
  return <Later pending="pending"><AskedAgain todo={todo} /><Done todo={todo} /></Later>;
}
