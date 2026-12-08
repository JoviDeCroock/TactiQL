import type { Todo } from '../graphql';
import { assigned, keyed, merged } from './changedRegistries';
import * as again from './changedRegistriesReexport';

// Changes what the objects of changedRegistries.ts hold, each in another way.
assigned.text = (todo) => todo.author?.name;
Object.assign(merged, { text: (todo: Todo) => todo.done });
const key = 'text' as const;
keyed[key] = (todo) => todo.id;
again.reexported.text = (todo) => todo.author?.id;
void import('./changedRegistries').then((module) => {
  module.loaded.text = (todo) => todo.done;
});
