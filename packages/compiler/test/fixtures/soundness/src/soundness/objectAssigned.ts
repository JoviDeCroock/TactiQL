import { startQuery, type Todo } from '../graphql';

// An object a library function makes (`Object.assign`), handed where an interface is expected:
// the method it holds is what the call runs.
interface AssignedRenderer {
  renderAssigned(todo: Todo): unknown;
}
const assigned = Object.assign({ n: 1 }, { renderAssigned: (todo: Todo) => todo.done });
const assignedRenderer = () => assigned;
function showAssigned(renderer: AssignedRenderer) {
  const todo = startQuery().todos({ limit: 1 })[0]!;
  return renderer.renderAssigned(todo);
}
export function Assigned() {
  return showAssigned(assignedRenderer());
}
