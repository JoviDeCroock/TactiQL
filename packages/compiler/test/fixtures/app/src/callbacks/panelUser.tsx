import { Panel } from './Panel';

declare function log(value: unknown): void;

export function PanelUser() {
  return <Panel title="Pick one" onPick={(todo) => log(todo.comments({ first: 2 }).length)} />;
}
