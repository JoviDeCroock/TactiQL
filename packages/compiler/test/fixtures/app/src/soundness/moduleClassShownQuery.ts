import { startQuery } from '../graphql';
import { shownAvatar } from './moduleClassShown';

export function Shown() {
  return startQuery().todos({ limit: 1 }).map((todo) => shownAvatar(todo.author!));
}
