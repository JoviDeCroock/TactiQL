/**
 * Development: an event that moves a link on screen to an object it does not bring a field of that
 * a mounted query reads there, and an optimistic value that names no object.
 */
import type { OperationArtifact } from '../index.ts';
import { feedOf } from '../views.ts';
import { asArray, listsPart } from './mutations.ts';
import { applicable, apply, contains, merge, patchWith, shapesOf } from './patching.ts';
import { isObject } from './entities.ts';
import type { Entity, Overlay, Store } from './model.ts';

/**
 * Development, while `warnUnbrought` applies an event: each link `build` could not show for a
 * field the event does not have of the object it now points at (`assignee` moved to a user whose
 * `name` it did not bring), by the path with its members.
 */
export let unbuilt: { path: string; typename: string; field: string }[] | undefined;

/** The subscriptions and paths `warnUnbrought` has warned of: once each. */
const warnedUnbrought = new Set<string>();

/**
 * Development: where an event moves a link on screen to an object it does not bring a field of
 * that the mounted query reads there (`tactiql print` lists what an event cannot bring), the screen
 * keeps the former object, and nothing asks: said once per subscription and path, with the way out.
 */
export function warnUnbrought(store: Store, overlay: Overlay, artifact: OperationArtifact): void {
  const name = artifact.name;
  const found: NonNullable<typeof unbuilt> = [];
  // The event's own key fields: the store learns them once its overlays are next rebuilt.
  const typenames = new Map(store.typenames);
  for (const [typename, entity] of Object.entries(artifact.entities ?? {})) if (!typenames.has(typename) && entity.keys.length) typenames.set(typename, entity.keys);
  unbuilt = found;
  try {
    for (const view of store.views) for (const [key, data] of view.shown()) apply(data, merge([overlay]), typenames, shapesOf(store, key), [], key, store.variables.get(key));
  } finally {
    unbuilt = undefined;
  }
  for (const { path, typename, field } of found) {
    const id = `${name} ${path}`;
    if (warnedUnbrought.has(id)) continue;
    warnedUnbrought.add(id);
    console.warn(
      `tactiql: an event of ${name} moves ${path} to a ${typename} without its ${field}, which a mounted query reads there: the screen keeps ` +
        `the former value, and an event asks nothing again. Give the subscription refetch: ['${typename}'] to ask the queries that hold a ${typename} on each event.`,
    );
  }
}

export function warnUnmatched(store: Store, overlay: Overlay): void {
  // A condition's arm that is nothing (`c ? { ... } : null`) and an empty list name no object on purpose.
  if (asArray(overlay.literal).some(isObject) && !overlay.own.size) {
    console.warn(
      `tactiql: the optimistic value of ${overlay.name} names no object: each object in it needs its key fields ` +
        '(and __typename when the field returns an interface or union, or the mutation returns a scalar), with values that are not null.',
    );
  }
  if (asArray(overlay.patch).some(isObject) && !overlay.patched.size) {
    console.warn(
      `tactiql: the patch of ${overlay.name} names no object: each object in it needs its __typename and key fields, with values ` +
        'that are not null.',
    );
  }
  const shown = [...store.views].flatMap((view) => [...view.shown()]);
  const describe = (entities: Iterable<Entity>) => [...entities].map((entity) => `${entity.typename} ${JSON.stringify(entity.keys)}`).join(', ');
  // On screen is what the data has, or what the other overlays show of it: an object an earlier insert shows can be changed
  // or removed, and one a running remove hides is still the data's (the remove may fail).
  const matches = (entities: ReadonlyMap<string, Entity>) => shown.some(([key, data]) =>
    contains(data, entities, store.typenames) || contains(patchWith(store, key, data, applicable(store, key, overlay)), entities, store.typenames));
  if (overlay.own.size && !matches(overlay.own)) {
    console.warn(
      `tactiql: the optimistic value of ${overlay.name} matched nothing on screen (${describe(overlay.own.values())}). Optimistic ` +
        'values change objects that mounted queries show, found by their key fields; an object being created has no id yet: show it ' +
        'with insert: { into, value }.',
    );
  }
  if (overlay.patched.size && !matches(overlay.patched)) {
    console.warn(
      `tactiql: the patch of ${overlay.name} matched nothing on screen (${describe(overlay.patched.values())}). A patch changes ` +
        'objects that mounted queries show, found by their key fields (the root by the fields it writes).',
    );
  }
  if (overlay.removed.size && !matches(overlay.removed)) {
    console.warn(`tactiql: remove in ${overlay.name} matched nothing on screen (${describe(overlay.removed.values())}).`);
  }
  for (const inserted of overlay.inserts) {
    for (const [key, data] of shown) apply(data, merge([overlay]), store.typenames, shapesOf(store, key), [], key, store.variables.get(key));
    // The end of a feed with more pages to load is not on screen yet: it shows when it loads.
    if (inserted.shown || (inserted.feed !== undefined && listsPart().pageOf(inserted) === undefined && feedOf(inserted.feed))) continue;
    console.warn(
      inserted.missing
        ? `tactiql: the object ${overlay.name} inserts is shown in no list: the list's items select "${inserted.missing}", which ` +
            'insert.value does not have. Write every field the list\'s items read (a nested object may be query data, like the viewer).'
        : inserted.unshaped !== undefined
          ? `tactiql: the object ${overlay.name} inserts is shown in no list: the list is empty and the query has no shape of its items ` +
              `under "${inserted.unshaped}" to build the object to. This is a bug in tactiql: please report it with the query.`
          : `tactiql: insert in ${overlay.name} found its list in nothing on screen: the list is shown by no mounted query.`,
    );
  }
}
