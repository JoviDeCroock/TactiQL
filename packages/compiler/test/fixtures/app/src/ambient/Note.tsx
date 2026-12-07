import type { Todo } from '../graphql';
import { locale, LocaleContext, sizes } from './session';

// Reads the locale where it is used: no prop on the way down.
export function Note({ todo }: { todo: Todo }) {
  return (
    <p>
      {todo.note({ locale: locale.value })}
      {todo.author?.avatar({ size: sizes.avatar })}
    </p>
  );
}

// A context read, destructured, as an argument and as a guard.
export function Comments({ todo }: { todo: Todo }) {
  const { detailed } = useContext(LocaleContext);
  const settings = useContext(LocaleContext);
  return (
    <div>
      {todo.comments({ first: settings.locale === 'en' ? 2 : 3 }).length}
      {detailed && todo.tags}
    </div>
  );
}
