// A write in a ring of methods, and one in a parameter's default in a ring: each TACTIQL1004 (QA12, which passed).
import { startQuery } from '../graphql';

type Box = { n: number };

class Writer {
  head(box: Box, depth: number) {
    box.n++;
    if (depth > 0) this.member(box, depth - 1);
  }

  member(box: Box, depth: number) {
    this.head(box, depth);
  }
}

function callBoth(writer: Writer, first: Box, second: Box) {
  writer.head(first, 0);
  writer.member(second, 1);
}

export function MethodWrites(first: Box, second: Box) {
  const query = startQuery();
  callBoth(new Writer(), first, second);
  return query.todos({ limit: second.n }).length;
}

function head(box: Box, depth: number): void {
  if (depth >= 0) member(box, depth);
}

function member(box: Box, depth: number, _value = ++box.n): void {
  head(box, depth - 1);
}

export function DefaultWrites(box: Box) {
  const query = startQuery();
  head(box, 1);
  return query.todos({ limit: box.n }).length;
}
