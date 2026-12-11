import { startMutation } from '../graphql';
import { Promise } from './mutationPromiseLocal';

// A `Promise` imported from a module of the project is not the global (QA13 #17): its `all` gives what it returns.
export function ImportedPromise(text: string) {
  const mutation = startMutation();
  return Promise.all([mutation.addTodo({ text })]).author;
}
