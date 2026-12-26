import { startQuery } from '../../graphql';
export function RequiredMethodPlain() {
  return startQuery().viewer?.avatar; // mistake
}
