import { startQuery, type Todo } from '../graphql';
import {
  type ItemColumn,
  boxed,
  declaredHere,
  inLoop,
  inForEach,
  found,
  named,
  held,
  atAssigned,
  bracketPushed,
  destructured,
  objectDestructured,
  entriesLoop,
  filtered,
  mapped,
  someAssigned,
  reduced,
  sliced,
  spreadCopy,
  protoPushed,
  applyPushed,
  inList,
  helperPushed,
  helperSet,
  returned,
  commaPushed,
} from './registryItemColumns';

// Each registry is changed elsewhere (registryItemPlugin.ts, or below): reading it with data is TACTIQL1055.
const first = () => startQuery().todos({ limit: 1 })[0]!;
export function InLoop() {
  const todo = first();
  return inLoop.map((column) => column.cell(todo));
}
export function InForEach() {
  const todo = first();
  return inForEach.map((column) => column.cell(todo));
}
export function Found() {
  const todo = first();
  return found.map((column) => column.cell(todo));
}
export function Named() {
  const todo = first();
  return named.map((column) => column.cell(todo));
}
export function Held() {
  const todo = first();
  return held.map((column) => column.cell(todo));
}
export function AtAssigned() {
  const todo = first();
  return atAssigned.map((column) => column.cell(todo));
}
export function BracketPushed() {
  const todo = first();
  return bracketPushed.map((column) => column.cell(todo));
}
export function Destructured() {
  const todo = first();
  return destructured.map((column) => column.cell(todo));
}
export function ObjectDestructured() {
  const todo = first();
  return objectDestructured.map((column) => column.cell(todo));
}
export function EntriesLoop() {
  const todo = first();
  return entriesLoop.map((column) => column.cell(todo));
}
export function Filtered() {
  const todo = first();
  return filtered.map((column) => column.cell(todo));
}
export function Mapped() {
  const todo = first();
  return mapped.map((column) => column.cell(todo));
}
export function SomeAssigned() {
  const todo = first();
  return someAssigned.map((column) => column.cell(todo));
}
export function Reduced() {
  const todo = first();
  return reduced.map((column) => column.cell(todo));
}
export function Sliced() {
  const todo = first();
  return sliced.map((column) => column.cell(todo));
}
export function SpreadCopy() {
  const todo = first();
  return spreadCopy.map((column) => column.cell(todo));
}
export function ProtoPushed() {
  const todo = first();
  return protoPushed.map((column) => column.cell(todo));
}
export function ApplyPushed() {
  const todo = first();
  return applyPushed.map((column) => column.cell(todo));
}
export function InList() {
  const todo = first();
  return inList.map((column) => column.cell(todo));
}
export function HelperPushed() {
  const todo = first();
  return helperPushed.map((column) => column.cell(todo));
}
export function HelperSet() {
  const todo = first();
  return helperSet.map((column) => column.cell(todo));
}
export function Returned() {
  const todo = first();
  return returned.map((column) => column.cell(todo));
}
export function CommaPushed() {
  const todo = first();
  return commaPushed.map((column) => column.cell(todo));
}
export function Boxed() {
  return boxed.text(first());
}
export function DeclaredHere() {
  const todo = first();
  return declaredHere.map((column) => column.cell(todo));
}

const doneCell = (todo: Todo): unknown => todo.done;
const local: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
for (const column of local) column.cell = doneCell;
export function SameModule() {
  const todo = first();
  return local.map((column) => column.cell(todo));
}
export function InFunction() {
  const mine: ItemColumn[] = [{ title: 'Text', cell: (todo) => todo.text }];
  mine.forEach((column) => {
    column.cell = doneCell;
  });
  const todo = first();
  return mine.map((column) => column.cell(todo));
}
