import type { Todo } from '../graphql';

// Classes the cross-module prototype fixtures (xproto*.ts) make instances of and set prototypes to: one per shape,
// each reading text, of its own type (`kind`), so what one shape's writes put there is not another's. What replaces
// the method reads done (XDone) or the author's name (XAuthor), neither a subclass nor of the type of what it replaces:
// only following the write finds it.
export class XSetProto {
  readonly kind = 'SetProto' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XReflectProto {
  readonly kind = 'ReflectProto' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XDunder {
  readonly kind = 'Dunder' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XDefine {
  readonly kind = 'Define' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XDefines {
  readonly kind = 'Defines' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XAssign {
  readonly kind = 'Assign' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XReexported {
  readonly kind = 'Reexported' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XNamespaced {
  readonly kind = 'Namespaced' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XUnimported {
  readonly kind = 'Unimported' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XUpgraded {
  readonly kind = 'Upgraded' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XPrepared {
  readonly kind = 'Prepared' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XProtoDefine {
  readonly kind = 'ProtoDefine' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XProtoDefines {
  readonly kind = 'ProtoDefines' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XProtoAssign {
  readonly kind = 'ProtoAssign' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XUpgradedElsewhere {
  readonly kind = 'UpgradedElsewhere' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XUnknown {
  readonly kind = 'Unknown' as const;
  render(todo: Todo): unknown {
    return todo.text;
  }
}
export class XDone {
  readonly kind = 'done' as const;
  render(todo: Todo): unknown {
    return todo.done;
  }
}
export class XAuthor {
  readonly kind = 'author' as const;
  render(todo: Todo): unknown {
    return todo.author?.name ?? null;
  }
}
