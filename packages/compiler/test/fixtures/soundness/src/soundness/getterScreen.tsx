import { startQuery } from '../graphql';
import { Label } from './getterReader';

export function Page() {
  const todo = startQuery().todo({ id: '1' })!;
  return <Label get={() => todo} />;
}
