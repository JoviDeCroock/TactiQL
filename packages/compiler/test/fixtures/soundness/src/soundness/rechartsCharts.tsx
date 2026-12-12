import { Bar, BarChart, Pie, XAxis } from 'recharts';
import { startQuery } from '../graphql';

// recharts 3 ties a series' keys to the data handed to the same element (`<Pie data dataKey nameKey>`, each typed by
// the element's own `DataPointType`): those name fields, as a library's keys do.
export function PieOfTodos() {
  return <Pie data={startQuery().todos({ limit: 5 })} dataKey="done" nameKey="text" />;
}

export function BarOfTodos() {
  return <Bar data={startQuery().todos({ limit: 5 })} dataKey={(todo) => todo.tags.length} />;
}

// Handed as plain rows of the fields the chart's children name: nothing of the schema's goes into the chart.
export function Rows() {
  const rows = startQuery().todos({ limit: 5 }).map((todo) => ({ text: todo.text, done: todo.done }));
  return (
    <BarChart data={rows}>
      <XAxis dataKey="text" />
      <Bar dataKey="done" />
    </BarChart>
  );
}
