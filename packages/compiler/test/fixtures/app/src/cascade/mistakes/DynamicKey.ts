import { startQuery } from '../../graphql';
export function DynamicKey(key: string) {
  const t = startQuery().todo({ id: 'x' })!;
  return t[key]; // mistake
}
