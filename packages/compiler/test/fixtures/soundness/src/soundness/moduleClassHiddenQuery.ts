import { startQuery } from '../graphql';
import { hiddenAvatar } from './moduleClassHidden';

export function Hidden() {
  return startQuery().todos({ limit: 1 }).map((todo) => hiddenAvatar(todo.author!));
}
