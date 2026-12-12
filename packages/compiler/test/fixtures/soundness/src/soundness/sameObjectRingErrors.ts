import { startQuery, type Todo } from '../graphql';

// A ring of functions that return each other's reader (sameObjectRing.ts hands the object instead): which function
// `chooseFirst(depth)` returns is followed only so many calls deep, TACTIQL1055.

type Reader = (todo: Todo) => string;
const title: Reader = (todo) => todo.text;
const status: Reader = (todo) => String(todo.done);

function chooseFirst(depth: number): Reader {
  return depth === 0 ? title : chooseSecond(depth - 1);
}
function chooseSecond(depth: number): Reader {
  return depth === 0 ? status : chooseFirst(depth - 1);
}

export function Chosen(depth: number) {
  const todo = startQuery().todo({ id: '1' })!;
  return chooseFirst(depth)(todo);
}
