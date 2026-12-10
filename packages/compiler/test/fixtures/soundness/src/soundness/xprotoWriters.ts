import type { Todo } from '../graphql';
import { XDone, XProtoAssign, XProtoDefine, XProtoDefines } from './xprotoDefs';
import { xAssign, xDefine, xDefines, xDunder, xReflectProto, xSetProto } from './xprotoInstances';
import { xReexported } from './xprotoBarrel';
import * as instances from './xprotoInstances';
import { upgradeElsewhere } from './xprotoUpgrade';

// Another module than the readers' changes what the instances, or every instance of a class, run, when it is loaded.
Object.setPrototypeOf(xSetProto, XDone.prototype);
Reflect.setPrototypeOf(xReflectProto, XDone.prototype);
(xDunder as unknown as { __proto__: object }).__proto__ = XDone.prototype;
Object.defineProperty(xDefine, 'render', { value: (todo: Todo) => todo.author?.name ?? null });
Object.defineProperties(xDefines, { render: { value: (todo: Todo) => todo.author?.name ?? null } });
Object.assign(xAssign, { render: (todo: Todo) => todo.author?.name ?? null });
// Through a re-export, and a namespace import.
Object.setPrototypeOf(xReexported, XDone.prototype);
Object.setPrototypeOf(instances.xNamespaced, XDone.prototype);
// Onto a class's prototype.
Object.defineProperty(XProtoDefine.prototype, 'render', { value: (todo: Todo) => todo.author?.name ?? null });
Object.defineProperties(XProtoDefines.prototype, { render: { value: (todo: Todo) => todo.author?.name ?? null } });
Object.assign(XProtoAssign.prototype, { render: (todo: Todo) => todo.author?.name ?? null });
// A function of a third module given the instance.
upgradeElsewhere(instances.xUpgradedElsewhere);
