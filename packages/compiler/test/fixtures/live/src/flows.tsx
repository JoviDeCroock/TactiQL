import { useComputed } from '@preact/signals';
import { shown } from './derived';
import { todo } from './queries';

export function Flows() {
  const data = todo.data;
  // A computed in a component, over the live query.
  const count = useComputed(() => todo.data.value?.comments({ first: 10 }).length ?? 0);
  return (
    <p>
      {data.value?.author?.avatar({ size: 64 })} {count.value} {shown.value?.note({ locale: 'en' })}
      {todo.error.value?.message}
    </p>
  );
}
