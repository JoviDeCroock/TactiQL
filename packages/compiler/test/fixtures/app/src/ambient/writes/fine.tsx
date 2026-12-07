import { useEffect } from 'react';
import { startQuery, type Todo, type User } from '../../graphql';
import { CFG, currency, show } from './settings';

// Writes that run after rendering, or after the read: the query sends what is read.
function Clicked({ user }: { user: User }) {
  return <button onClick={() => { CFG.size = 10; }}>{user.avatar({ size: CFG.size })}</button>;
}
function Effected({ todo }: { todo: Todo }) {
  useEffect(() => {
    currency.value = 'GBP';
    show.value = true;
  }, []);
  return <i>{show.value && todo.note({ locale: currency.value })}</i>;
}
function After({ todo }: { todo: Todo }) {
  const note = todo.note({ locale: currency.value });
  currency.value = 'CHF';
  return <i>{note}</i>;
}
export function Fine() {
  const query = startQuery();
  const onClick = () => { CFG.size = 20; };
  useEffect(() => { currency.value = 'SEK'; }, []);
  return (
    <div onClick={onClick}>
      {query.viewer && <Clicked user={query.viewer} />}
      {query.todos({ limit: 1 }).map((todo) => (
        <div key={todo.id}>
          <Effected todo={todo} />
          <After todo={todo} />
        </div>
      ))}
    </div>
  );
}
