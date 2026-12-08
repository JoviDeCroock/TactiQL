import type { Todo } from '../graphql';
import {
  type ItemColumn,
  boxed,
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

// Changes the registries of registryItemColumns.ts, each in another way.
const doneCell = (todo: Todo): unknown => todo.done;
const doneColumn: ItemColumn = { title: 'Done', cell: doneCell };
function addColumn(list: ItemColumn[]) {
  list.push(doneColumn);
}
function setFirstCell(list: ItemColumn[]) {
  list[0]!.cell = doneCell;
}
function sameList<T>(list: T): T {
  return list;
}

let installs = 0;
export function installItems() {
  for (const column of inLoop) column.cell = doneCell;
  inForEach.forEach((column) => {
    column.cell = doneCell;
  });
  found.find((column) => column.title === 'Text')!.cell = doneCell;
  const first = named[0]!;
  first.cell = doneCell;
  const registries = { held };
  registries.held.push(doneColumn);
  atAssigned.at(0)!.cell = doneCell;
  bracketPushed['push'](doneColumn);
  [destructured[0]] = [doneColumn];
  ({ cell: objectDestructured[0]!.cell } = doneColumn);
  for (const [, column] of entriesLoop.entries()) column.cell = doneCell;
  filtered.filter(() => true).forEach((column) => {
    column.cell = doneCell;
  });
  mapped.map((column) => (column.cell = doneCell));
  someAssigned.some((column) => ((column.cell = doneCell), true));
  reduced.reduce((_, column) => {
    column.cell = doneCell;
    return 0;
  }, 0);
  sliced.slice(0, 1)[0]!.cell = doneCell;
  [...spreadCopy][0]!.cell = doneCell;
  Array.prototype.push.call(protoPushed, doneColumn);
  applyPushed.push.apply(applyPushed, [doneColumn]);
  const lists = [inList];
  lists[0]!.push(doneColumn);
  addColumn(helperPushed);
  setFirstCell(helperSet);
  sameList(returned).push(doneColumn);
  (installs++, commaPushed).push(doneColumn);
  const box = { boxed };
  box.boxed.text = doneCell;
}
