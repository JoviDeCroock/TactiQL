import { startQuery, type Todo, type User } from '../graphql';
import * as settings from './moduleValues';
import defaults, { Config } from './moduleValues';

// Module values passed as a prop that becomes a fragment argument: every query computes them where it starts.
function Avatar({ user, size = 32 }: { user: User; size?: number }) {
  return <img src={user.avatar({ size }) ?? undefined} />;
}
function NamespaceRow({ todo }: { todo: Todo }) {
  return <Avatar user={todo.author!} size={settings.AVATAR.size} />;
}
function StaticRow({ todo }: { todo: Todo }) {
  return <Avatar user={todo.author!} size={Config.size} />;
}
function DefaultRow({ todo }: { todo: Todo }) {
  return <Avatar user={todo.author!} size={defaults.size} />;
}
export function Namespace() {
  return startQuery().todos({ limit: 1 }).map((todo) => <NamespaceRow key={todo.id} todo={todo} />);
}
export function Static() {
  return startQuery().todos({ limit: 1 }).map((todo) => <StaticRow key={todo.id} todo={todo} />);
}
export function Default() {
  return startQuery().todos({ limit: 1 }).map((todo) => <DefaultRow key={todo.id} todo={todo} />);
}
