import { startQuery, type Todo } from '../graphql';
import { DoneWidget, TextWidget } from './pickedWidgets';
import { doneOnly, passOn, passOnLast, textOnly } from './returnedParameterHelpers';

// A component a function of another module returns as it is given: what that component reads.
export function TagPassedOn() {
  const Widget = passOn<typeof TextWidget>(DoneWidget);
  return startQuery().todos({ limit: 1 }).map((todo) => <Widget todo={todo} />);
}

// One it may replace with another argument: what each may be reads, or an error naming it.
export function TagPassedOnLast() {
  const Widget = passOnLast<typeof TextWidget>(TextWidget, DoneWidget);
  return startQuery().todos({ limit: 2 }).map((todo) => <Widget todo={todo} />);
}

export function PassedOnLast() {
  const cell = passOnLast<(todo: Todo) => unknown>(textOnly, doneOnly);
  return cell(startQuery().todos({ limit: 3 })[0]!);
}
