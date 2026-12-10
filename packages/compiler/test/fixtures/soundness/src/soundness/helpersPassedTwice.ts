import { startQuery } from '../graphql';

// An object of plain helpers handed to several calls that give its functions no schema data
// (as the runtime's refetch rule does with `refOf`): nothing to select, nothing to report.
class Ref {
  readonly entity: string;
  constructor(entity: string) {
    this.entity = entity;
  }
}
interface Result {
  readonly objects: Map<string, unknown>;
  refOf(value: unknown): string | undefined;
  keyOf(object: unknown): string | undefined;
}
function decidable(result: Result): boolean {
  return result.objects.size >= 0 && result.keyOf(null) === undefined;
}
function decide(result: Result, places: readonly unknown[]): (string | undefined)[] {
  return places.map((place) => result.refOf(place) ?? result.keyOf(place));
}
export function Decide(places: readonly unknown[]) {
  const result: Result = {
    objects: new Map(),
    refOf: (value) => (value instanceof Ref ? value.entity : undefined),
    keyOf: (object) => (typeof object === 'string' ? object : undefined),
  };
  if (!decidable(result)) return [];
  return decide(result, places);
}

// The same next to a query's data.
export function DecideTodos() {
  const todos = startQuery().todos({ limit: 1 });
  return Decide([new Ref('a'), ...todos.map((todo) => todo.id)]);
}
