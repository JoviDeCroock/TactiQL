import type { Todo } from '../graphql';

// A helper whose parameter says nothing (`any`) writes onto the prototype of what it is given (#12's neighbour):
// the compiler cannot tell which class's, so a call of the member is TACTIQL1055 naming the write.
export class QaLoose { showLoose(todo: Todo) { return todo.text; } }
export const qaLoose = new QaLoose();
function setLoose(C: any) {
  C.prototype.showLoose = (todo: Todo) => String(todo.done);
}
setLoose(QaLoose);
