import { Exporter, Gotten, Holder, Maybe, Optional, Picker, Printer, exportRows, feedOf } from 'row-classes';
import { startQuery } from '../graphql';

// Said: a class that keeps nothing of the rows it is given and reads them in its methods. Was: silent.
export function Exported() {
  const todos = startQuery().todos();
  return <a href={new Exporter(todos).toCsv()}>csv</a>;
}
// Said: the same class under another name, and a function that hands it back. Was: silent.
const Export = Exporter;
export function Renamed() {
  const todos = startQuery().todos();
  return <a href={new Export(todos).toCsv()}>csv</a>;
}
export function Returned() {
  const todos = startQuery().todos();
  return <a href={exportRows(todos).toCsv()}>csv</a>;
}
// Said: a method that returns a string built from the row. Was: silent.
export function Printed() {
  const todo = startQuery().todos()[0]!;
  return <p>{new Printer(todo).line()}</p>;
}
// Quiet: a method gives a row back, read where it is read.
export function Picked() {
  const todos = startQuery().todos();
  return <p>{new Picker(todos).first()?.text}</p>;
}
// Quiet: a public member holds the rows.
export function Held() {
  const todos = startQuery().todos();
  return <p>{new Holder(todos).rows.map((todo) => (todo.done ? 'y' : 'n')).join()}</p>;
}
// Quiet: an interface that calls back with the rows.
export function Fed() {
  const todos = startQuery().todos();
  const texts: string[] = [];
  feedOf(todos).each((todo) => {
    texts.push(todo.text);
  });
  return <p>{texts.join()}</p>;
}
// Quiet: an optional method, an optional member and a getter give the rows back as a required one does.
export function OptionalPicked() {
  const todos = startQuery().todos();
  return <p>{new Optional(todos).first?.()?.text}</p>;
}
export function OptionalHeld() {
  const todos = startQuery().todos();
  return <p>{new Maybe(todos).rows?.map((todo) => (todo.done ? 'y' : 'n')).join()}</p>;
}
export function GetterPicked() {
  const todos = startQuery().todos();
  return <p>{new Gotten(todos).first?.text}</p>;
}
