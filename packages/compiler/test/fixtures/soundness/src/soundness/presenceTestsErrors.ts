import { startQuery } from '../graphql';

export function InAnyKey(key: string) {
  return startQuery().search({ text: 'x' }).filter((hit) => key in hit).length;
}
