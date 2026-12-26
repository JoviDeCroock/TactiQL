import { defineQuery } from '../../graphql';
export function InlineDefinition() {
  return defineQuery((q) => q.viewer); // mistake
}
