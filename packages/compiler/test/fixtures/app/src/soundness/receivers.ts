import { startQuery, type Todo } from '../graphql';
import { useMemo, useRef, useState } from './hooks';
import {
  anonymous, BigSquare, current, DoneRenderer, id, makeRenderer, Renderer, renderer, Renderers, setCurrent, Square,
} from './receiversMade';

// Each calls `render` on a `Renderer` that is a `DoneRenderer` where it runs, taken from where the
// compiler does not follow it to its `new`: every override its type admits is selected.
export function ImportedFactory() {
  return makeRenderer().render(startQuery().todos({ limit: 1 })[0]!);
}

export function ImportedSingleton() {
  return renderer.render(startQuery().todos({ limit: 2 })[0]!);
}

export function Reassigned(done: boolean) {
  let r: Renderer = new Renderer();
  if (done) r = new DoneRenderer();
  return r.render(startQuery().todos({ limit: 3 })[0]!);
}

export function Memo(done: boolean) {
  const r: Renderer = useMemo(() => (done ? new DoneRenderer() : new Renderer()), [done]);
  return r.render(startQuery().todos({ limit: 4 })[0]!);
}

export function Ref() {
  const r = useRef<Renderer>(new DoneRenderer());
  return r.current.render(startQuery().todos({ limit: 5 })[0]!);
}

export function State() {
  const [r] = useState<Renderer>(() => new DoneRenderer());
  return r.render(startQuery().todos({ limit: 6 })[0]!);
}

export function InMap(kind: string) {
  const byKind = new Map<string, Renderer>([['text', new Renderer()], ['done', new DoneRenderer()]]);
  return byKind.get(kind)!.render(startQuery().todos({ limit: 7 })[0]!);
}

class Row {
  renderer: Renderer;
  constructor(renderer: Renderer) {
    this.renderer = renderer;
  }
  cell(todo: Todo) {
    return this.renderer.render(todo);
  }
}
export function Field() {
  return new Row(new DoneRenderer()).cell(startQuery().todos({ limit: 8 })[0]!);
}

class Initialized {
  renderer: Renderer = new DoneRenderer();
  cell(todo: Todo) {
    return this.renderer.render(todo);
  }
}
export function FieldInitializer() {
  return new Initialized().cell(startQuery().todos({ limit: 9 })[0]!);
}

export function Fallback(done: boolean) {
  const own: Renderer | undefined = done ? new DoneRenderer() : undefined;
  return (own ?? new Renderer()).render(startQuery().todos({ limit: 10 })[0]!);
}

export function StaticFactory() {
  return Renderers.create().render(startQuery().todos({ limit: 11 })[0]!);
}

export function Getter() {
  return new Renderers().current.render(startQuery().todos({ limit: 12 })[0]!);
}

export function ModuleLet() {
  setCurrent(new DoneRenderer());
  return current.render(startQuery().todos({ limit: 13 })[0]!);
}

export function ConditionalClass(done: boolean) {
  const C = done ? DoneRenderer : Renderer;
  return new C().render(startQuery().todos({ limit: 14 })[0]!);
}

export function Identity() {
  return id<Renderer>(new DoneRenderer()).render(startQuery().todos({ limit: 15 })[0]!);
}

export function Anonymous() {
  return anonymous().render(startQuery().todos({ limit: 16 })[0]!);
}

export function InterfaceSubclass(big: boolean) {
  let shape: Square = new Square();
  if (big) shape = new BigSquare();
  return shape.area(startQuery().todos({ limit: 17 })[0]!);
}

// What such a call returns: what every override may return is read. (Here: the soundness runner compiles this module only.)
class Owners {
  owner(todo: Todo) {
    return todo.author;
  }
}
class CommentOwners extends Owners {
  override owner(todo: Todo) {
    return todo.comments({ first: 1 })[0]?.author ?? null;
  }
}

export function Returned(comments: boolean) {
  let owners: Owners = new Owners();
  if (comments) owners = new CommentOwners();
  return owners.owner(startQuery().todos({ limit: 18 })[0]!)?.name;
}
