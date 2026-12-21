import { startQuery, type Todo } from '../graphql';
import { Component, forwardRef, type FC } from 'react';

// A class component's this.props handed to a function of the project generic in it (`<T>`): the class's props are not
// followed, so what the function reads of them is said in the class (TACTIQL1001), as where the function takes `Todo`.
// (The first is the oracle's generated program of seed 50, which compiled clean without its fields.)
type ClassHelpedRow = Todo & { extra?: number };
type ClassHelpedProps = { todo: ClassHelpedRow; flag: boolean };
function classHelpedView<T>(make: () => T) {
  return JSON.stringify(make());
}
function classHelpedKeys<T>(row: T) {
  let keys = '';
  for (const key in row) keys += key;
  return keys;
}
function classHelpedText<T>(row: T) {
  return String((row as { text?: unknown }).text);
}

const ClassHelpedStep1: FC<ClassHelpedProps> = ({ todo, flag }) => <ClassHelpedStep2 todo={todo} flag={flag} />;
const ClassHelpedStep2 = forwardRef<HTMLSpanElement, ClassHelpedProps>(({ todo, flag }, ref) => <span ref={ref}>{<ClassHelpedStep3 todo={todo} flag={flag} />}</span>);
class ClassHelpedStep3 extends Component<ClassHelpedProps> {
  view = () => {
    const { todo } = this.props;
    return <span>{classHelpedView(() => todo)}</span>;
  };
  render() {
    return this.view();
  }
}
class ClassHelpedKeys extends Component<{ todo: Todo }> {
  render() {
    const { todo } = this.props;
    return <span>{classHelpedKeys(todo)}</span>;
  }
}
class ClassHelpedText extends Component<{ todo: Todo }> {
  render() {
    return <span>{classHelpedText(this.props.todo)}</span>;
  }
}

export function ClassHelpedMade({ flag }: { flag: boolean }) {
  const todos = startQuery().viewer!.todos;
  const todo = todos[0]!;
  return <ClassHelpedStep1 todo={flag ? { ...todo, id: 'mine' } : todo} flag={flag} />;
}
export function ClassHelpedGiven() {
  return <ClassHelpedKeys todo={startQuery().todos({ limit: 94 })[0]!} />;
}
export function ClassHelpedCast() {
  return <ClassHelpedText todo={startQuery().todos({ limit: 95 })[0]!} />;
}
