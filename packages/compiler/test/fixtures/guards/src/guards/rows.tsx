import { startQuery } from '../graphql';
import { Details, OwnState, Toggled, summary, useNote } from './Details';

declare function isAdmin(): boolean;

// 1. A prop of the component that starts the query: @include(if: $open).
export function PropBefore({ open }: { open: boolean }) {
  const query = startQuery();
  const todo = query.todo({ id: '1' });
  return todo && <div>{open && <Details todo={todo} />}</div>;
}

// 1b. State declared before startQuery(): @include.
export function StateBefore() {
  const [open] = useState(false);
  const query = startQuery();
  const todo = query.todo({ id: '1' });
  return todo && <div>{open && <Details todo={todo} />}</div>;
}

// 2. State declared after startQuery(): unconditional.
export function StateAfter() {
  const query = startQuery();
  const [open] = useState(false);
  const todo = query.todo({ id: '1' });
  return todo && <div>{open && <Details todo={todo} />}</div>;
}

// 3. A call: unconditional.
export function Called() {
  const query = startQuery();
  return (
    <ul>
      {query.todos({ limit: 20 }).map((todo) => (
        <li key={todo.id}>{isAdmin() && <Details todo={todo} />}</li>
      ))}
    </ul>
  );
}

// 4. Data of the same query: unconditional, for every item.
export function OfData() {
  const query = startQuery();
  return (
    <ul>
      {query.todos({ limit: 20 }).map((todo) => {
        if (todo.done) return <li key={todo.id}><Details todo={todo} /></li>;
        return <li key={todo.id}>{todo.text}</li>;
      })}
    </ul>
  );
}

// 4b. `selected === todo.id`: state compared with data is data.
export function Selected() {
  const [selected] = useState('');
  const query = startQuery();
  return (
    <ul>
      {query.todos({ limit: 20 }).map((todo) => (
        <li key={todo.id}>{selected === todo.id && <Details todo={todo} />}</li>
      ))}
    </ul>
  );
}

// 5. A fragment's prop given the parent's prop, or a literal: @include.
export function ArgFromProp({ open }: { open: boolean }) {
  const query = startQuery();
  const todo = query.todo({ id: '1' });
  return todo && <div><Toggled todo={todo} detailed={open} /></div>;
}

// 6. A fragment's prop given query data: unconditional.
export function ArgFromData() {
  const query = startQuery();
  return (
    <ul>
      {query.todos({ limit: 20 }).map((todo) => (
        <li key={todo.id}><Toggled todo={todo} detailed={todo.done} /></li>
      ))}
    </ul>
  );
}

// 7. A fragment's own state: unconditional.
export function FragmentState() {
  const query = startQuery();
  const todo = query.todo({ id: '1' });
  return todo && <OwnState todo={todo} />;
}

// A hook and a function given the object, under a guard of query data.
export function HookAndFunction() {
  const query = startQuery();
  return (
    <ul>
      {query.todos({ limit: 20 }).map((todo) => (
        <li key={todo.id}>{todo.done ? summary(todo) : null}</li>
      ))}
    </ul>
  );
}

// A list read directly under a dropped guard.
export function ListUnderState() {
  const query = startQuery();
  const [open] = useState(false);
  const todo = query.todo({ id: '1' });
  return todo && <ul>{open && todo.comments({ first: 5 }).map((comment) => <li key={comment.id}>{comment.body}</li>)}</ul>;
}

// A guard on whether the object is there: no note.
export function Exists() {
  const query = startQuery();
  const todo = query.todo({ id: '1' });
  return <div>{todo && <Details todo={todo} />}</div>;
}
