import { type Todo } from '../graphql';

// A tag the compiler cannot follow to its functions (a parameter): what it returns is said, with the advice to call the
// function by its name.
export function Given(tag: (strings: TemplateStringsArray) => Todo) {
  return tag`1`.text;
}
