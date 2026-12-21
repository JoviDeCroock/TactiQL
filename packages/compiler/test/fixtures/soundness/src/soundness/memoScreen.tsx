import { startQuery } from '../graphql';
import { Identity } from './memoIndirect';

// The component's fragment and its memo call belong to different modules.
export function Screen() {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return <Identity todo={todo} flag />;
}
