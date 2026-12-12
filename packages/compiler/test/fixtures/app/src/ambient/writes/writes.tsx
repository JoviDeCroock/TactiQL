import { startQuery, type Todo, type User } from '../../graphql';
import { bump, CFG, currency, labels, show, shown } from './settings';

// Each write runs while the component renders, after its query started and before the
// read: the query would send the value from before it (TACTIQL1004 at the write).
function Priced({ todo }: { todo: Todo }) {
  currency.value = 'USD';
  return <i>{todo.note({ locale: currency.value })}</i>;
}
export function SignalWrite() {
  return startQuery().todos({ limit: 1 }).map((todo) => <Priced key={todo.id} todo={todo} />);
}

function Sized({ user }: { user: User }) {
  CFG.size = 64;
  return <i>{user.avatar({ size: CFG.size })}</i>;
}
export function MemberWrite() {
  const viewer = startQuery().viewer;
  return viewer && <Sized user={viewer} />;
}

function Avatar({ user }: { user: User }) {
  return <i>{user.avatar({ size: CFG.size })}</i>;
}
export function OwnerWrite() {
  const query = startQuery();
  CFG.size = 65;
  return query.viewer && <Avatar user={query.viewer} />;
}

function Aliased({ todo }: { todo: Todo }) {
  const deep = CFG.deep;
  deep.locale = 'fr';
  return <i>{todo.note({ locale: CFG.deep.locale })}</i>;
}
export function AliasWrite() {
  const todo = startQuery().todo({ id: 't1' });
  return todo && <Aliased todo={todo} />;
}

function Helped({ todo }: { todo: Todo }) {
  bump();
  return <i>{todo.note({ locale: currency.peek() })}</i>;
}
export function HelperWrite() {
  return startQuery().todos({ limit: 1 }).map((todo) => <Helped key={todo.id} todo={todo} />);
}

function Counted({ user }: { user: User }) {
  CFG.size++;
  return <i>{user.avatar({ size: CFG.size })}</i>;
}
export function UpdateWrite() {
  const viewer = startQuery().viewer;
  return viewer && <Counted user={viewer} />;
}

function Assigned({ user }: { user: User }) {
  Object.assign(CFG, { size: 16 });
  return <i>{user.avatar({ size: CFG.size })}</i>;
}
export function AssignWrite() {
  const viewer = startQuery().viewer;
  return viewer && <Assigned user={viewer} />;
}

function Deleted({ todo }: { todo: Todo }) {
  delete labels.locale;
  return <i>{todo.note({ locale: labels.locale })}</i>;
}
export function DeleteWrite() {
  const todo = startQuery().todo({ id: 't1' });
  return todo && <Deleted todo={todo} />;
}

function Middle({ user }: { user: User }) {
  CFG.size = 128;
  return <Avatar user={user} />;
}
export function PathWrite() {
  const viewer = startQuery().viewer;
  return viewer && <Middle user={viewer} />;
}

// Guards: the @include is computed where the query starts, too.
function Shown({ todo }: { todo: Todo }) {
  show.value = true;
  return <i>{show.value && todo.text}</i>;
}
export function SignalGuardWrite() {
  return startQuery().todos({ limit: 1 }).map((todo) => <Shown key={todo.id} todo={todo} />);
}

function Named({ user }: { user: User }) {
  shown.on = true;
  return <i>{shown.on && user.name}</i>;
}
export function MemberGuardWrite() {
  const viewer = startQuery().viewer;
  return viewer && <Named user={viewer} />;
}
