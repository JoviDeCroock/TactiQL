import { Bar, BarChart, Pie } from 'recharts';
import { startQuery, type Todo } from '../graphql';

// The chart's data, read by its children. A key that is a function the chart calls with each row is typed by the child's
// own type parameter, which nothing ties to the chart's data: its parameter typed as a row, it is followed as called with
// one (annotatedRows.tsx; was TACTIQL1352). (Keys written as strings select: childColumns.tsx.)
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
