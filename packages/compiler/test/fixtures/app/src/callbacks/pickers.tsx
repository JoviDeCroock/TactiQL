import { Picker } from './Picker';

declare function log(value: unknown): void;

export function PickDone() {
  return <Picker onPick={(todo) => log(todo.done)} />;
}

export function PickAuthor() {
  return <Picker onPick={(todo) => log(todo.author?.name)} />;
}
