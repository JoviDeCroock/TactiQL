import type { Todo } from '../graphql';
import { Picker } from './Picker';

// Hands the callback on to the component that calls it.
export function Panel(props: { title: string; onPick: (todo: Todo) => void }) {
  return <section><h2>{props.title}</h2><Picker onPick={props.onPick} /></section>;
}
