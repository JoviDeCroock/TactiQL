import { defineQuery, startQuery } from '../graphql';
import { locale, LocaleContext } from './session';

export function useTodos() {
  return startQuery().todos({ limit: 3 });
}

// A caller of a hook with its own query reads with values every query computes.
export function Caller() {
  const { detailed } = useContext(LocaleContext);
  return useTodos().map((todo) => [todo.note({ locale: locale.value }), detailed ? todo.tags : null]);
}

export const page = defineQuery((query, after: string) => query.todoPages({ first: 2, after }).edges);

// A reader of a definition: a signal is fine, a context is not (TACTIQL1138).
export function DefinitionReader({ after }: { after: string }) {
  const settings = useContext(LocaleContext);
  return startQuery(page, after).map(({ node }) => [node.note({ locale: locale.value }), node.comments({ first: settings.detailed ? 3 : 1 }).length]);
}
