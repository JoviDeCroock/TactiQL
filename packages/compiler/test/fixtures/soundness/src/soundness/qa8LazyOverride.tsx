import type { Todo } from '../graphql';

// What qa8Lazy.tsx loads: a component, and an object a loader spreads that may give another `default` (here it does not).
export function QaPlain({ todo }: { todo: Todo }) {
  return <i>{todo.text}</i>;
}
export const qaOverride: { default?: (props: { todo: Todo }) => React.JSX.Element } = {};
