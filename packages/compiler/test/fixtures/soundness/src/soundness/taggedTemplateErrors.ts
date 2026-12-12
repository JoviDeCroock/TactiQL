import { startQuery, type Todo } from '../graphql';

// Tagged templates whose tag the compiler cannot follow, handed schema data: TACTIQL1055 at the tag
// (taggedTemplateCalls.ts follows the others). Was (QA12 #1): compiled, with nothing of what the tag reads fetched.

type Tag = (strings: TemplateStringsArray, value: Todo) => string;
const tags = new Map<string, Tag>();

// A tag kept in a Map that is changed.
export function FromMap(key: string) {
  const todo = startQuery().todo({ id: '1' })!;
  return tags.get(key)!`${todo}`;
}
export function register(key: string, tag: Tag) {
  tags.set(key, tag);
}

// A tag a function returns that the compiler does not follow to every function it may return.
declare function pick(key: string): Tag;
export function Returned(key: string) {
  const todo = startQuery().todo({ id: '1' })!;
  return pick(key)`${todo}`;
}
