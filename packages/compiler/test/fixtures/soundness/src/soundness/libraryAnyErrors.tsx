import { BarChart } from 'any-chart';
import { startQuery } from '../graphql';

// A chart whose data is typed any[]: the fields it reads by dataKey are not known to the
// compiler, so the data is refused and the fix names the field the element writes out.
export function Chart() {
  const todos = startQuery().todos({ limit: 2 });
  return <BarChart data={[...todos]} dataKey="text" width={400} />;
}

export function ChartAdvised() {
  const todos = startQuery().todos({ limit: 2 });
  return <BarChart data={todos.map((todo) => ({ text: todo.text }))} dataKey="text" width={400} />;
}
