import { createContext, type ReactNode, useContext } from 'react';
import { startQuery, type Todo } from '../graphql';

// A provider an interface method places between where the query starts and the reader (m9):
// the value the reader computes its argument from differs from the one the query starts with.
export const MethodDensity = createContext<'compact' | 'comfortable'>('comfortable');
interface MethodRenderer {
  renderByMethod(todo: Todo): unknown;
}
class DensityRenderer implements MethodRenderer {
  renderByMethod(todo: Todo) {
    const density = useContext(MethodDensity);
    return todo.author?.avatar({ size: density === 'compact' ? 16 : 32 });
  }
}
const pickRenderer = (): MethodRenderer => new DensityRenderer();
function MethodRow({ todo }: { todo: Todo }) {
  return <b>{String(pickRenderer().renderByMethod(todo))}</b>;
}
class MethodLayout {
  wrap(children: ReactNode) {
    return <MethodDensity value="compact">{children}</MethodDensity>;
  }
}
interface MethodWrapper {
  wrap(children: ReactNode): unknown;
}
const methodLayout = (): MethodWrapper => new MethodLayout();
export function WrappedByMethod() {
  const todos = startQuery().todos({ limit: 9 });
  return methodLayout().wrap(todos.map((todo) => <MethodRow todo={todo} />));
}
