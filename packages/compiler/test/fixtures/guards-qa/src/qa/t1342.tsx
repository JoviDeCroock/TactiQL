import { startQuery } from '../graphql';

// The guard reads the list it guards: no items, nothing fetched for them.
export function SameList() {
  const q = startQuery();
  return <>{q.todos && q.todos.length > 0 && <ul>{q.todos.map((todo) => <li key={todo.id}>{todo.comments({ first: 2 }).length}</li>)}</ul>}</>;
}

// The list is read with no guard too, and the guard tests its size; a fallback on data of the same object.
export function ReadAround() {
  const q = startQuery();
  const first = q.todos.find((todo) => todo.done) ?? q.todos[0];
  return (
    <>
      {first?.text}
      {q.todos.length > 1 && (
        <select>
          {q.todos.map((todo) => <option key={todo.id}>{todo.comments({ first: 2 }).map((comment) => comment.text).join(' / ') || todo.summary}</option>)}
        </select>
      )}
    </>
  );
}

// A guard on the items' data: deciding it first could leave out every item's comments.
export function OnItems() {
  const q = startQuery();
  return <>{q.todos.some((todo) => todo.done) && <ul>{q.todos.map((todo) => <li key={todo.id}>{todo.comments({ first: 3 }).length}</li>)}</ul>}</>;
}

// A fallback whose left side is data of another object: the right side's list could be left out.
export function OtherObject() {
  const q = startQuery();
  return <>{q.viewer.todoCount > 0 || q.todo.comments({ first: 4 }).map((comment) => comment.text).join()}</>;
}
