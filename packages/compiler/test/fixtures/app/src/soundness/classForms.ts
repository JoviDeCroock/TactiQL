import { startQuery, type Todo } from '../graphql';

// Static methods: an override is what `typeof Base` may run, through a const picking a class, or
// through `this` in an inherited static method.
class Format {
  static format(todo: Todo): unknown {
    return todo.text;
  }
  static both(todo: Todo) {
    return this.format(todo);
  }
}
class DoneFormat extends Format {
  static override format(todo: Todo) {
    return todo.done;
  }
}
export function Static(done: boolean) {
  const F: typeof Format = done ? DoneFormat : Format;
  return F.format(startQuery().todos({ limit: 2 })[0]!);
}
export function StaticThis() {
  return DoneFormat.both(startQuery().todos({ limit: 3 })[0]!);
}

// A mixin's class, a class expression and a named class expression, passed where the base is expected.
type Ctor<T = object> = new (...args: any[]) => T;
class Painter {
  paint(todo: Todo): unknown {
    return todo.text;
  }
}
function WithDone<B extends Ctor<Painter>>(base: B) {
  return class extends base {
    override paint(todo: Todo): unknown {
      return [super.paint(todo), todo.done];
    }
  };
}
const DonePainter = WithDone(Painter);
const AuthorPainter = class extends Painter {
  override paint(todo: Todo): unknown {
    return todo.author?.name;
  }
};
const NamedPainter = class Named extends Painter {
  override paint(todo: Todo): unknown {
    return todo.done;
  }
};
function show(painter: Painter, todo: Todo) {
  return painter.paint(todo);
}
export function Mixed() {
  const painter = new DonePainter();
  return startQuery().todos({ limit: 1 }).map((todo) => painter.paint(todo));
}
export function MixedParameter() {
  return startQuery().todos({ limit: 1 }).map((todo) => show(new DonePainter(), todo));
}
export function Expression() {
  return startQuery().todos({ limit: 1 }).map((todo) => show(new AuthorPainter(), todo));
}
export function NamedExpression() {
  return startQuery().todos({ limit: 1 }).map((todo) => show(new NamedPainter(), todo));
}

// A mixin adding an interface's method.
interface Cell {
  cellOf(todo: Todo): unknown;
}
class Plain {}
function Celled<B extends Ctor>(base: B) {
  return class extends base implements Cell {
    cellOf(todo: Todo): unknown {
      return todo.done;
    }
  };
}
class TextCell implements Cell {
  cellOf(todo: Todo): unknown {
    return todo.text;
  }
}
const DoneCell = Celled(Plain);
function showCell(cell: Cell, todo: Todo) {
  return cell.cellOf(todo);
}
export function MixinInterface(done: boolean) {
  const cell: Cell = done ? new DoneCell() : new TextCell();
  return startQuery().todos({ limit: 1 }).map((todo) => showCell(cell, todo));
}
