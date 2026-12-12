import { Bar, BarChart, Pie, XAxis } from 'recharts';
import { startQuery, type Todo } from '../graphql';

// The chart's data, read by its children: recharts types each child with a type parameter of its own, which nothing
// ties to the chart's, so the keys they name are not the data's to the compiler. TACTIQL1352, naming each key.
export function ChartOfTodos() {
  return (
    <BarChart data={startQuery().todos({ limit: 5 })}>
      <XAxis dataKey="text" />
      <Bar dataKey="done" />
    </BarChart>
  );
}

export function KeyFunction() {
  return (
    <BarChart data={startQuery().todos({ limit: 5 })}>
      <Bar dataKey={(todo: Todo) => todo.tags.length} />
    </BarChart>
  );
}

// A key known only when the program runs.
export function PieByKey({ field }: { field: string }) {
  return <Pie data={startQuery().todos({ limit: 5 })} dataKey="done" nameKey={field} />;
}
