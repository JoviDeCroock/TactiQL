import { Bar, BarChart, Pie } from 'recharts';
import { startQuery, type Todo } from '../graphql';

// The chart's data, read by its children: a key that is a function the chart calls with each row (typed by the child's
// own type parameter, which nothing ties to the chart's data) reads fields the compiler does not see. TACTIQL1352. (Keys
// written as strings select: childColumns.tsx.)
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
