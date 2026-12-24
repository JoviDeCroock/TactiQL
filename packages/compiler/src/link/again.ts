/**
 * `startQuery(todo)`: how a type is asked again by its key, in the words TACTIQL1342's note and
 * TACTIQL1348 use. The way is the config's `refetch` field for the type, else `node(id:)` when
 * the type implements Node; when there is none, the config line that would make one (a Query
 * field that returns the type and takes only fields of it), or none at all.
 */
import { getNamedType } from 'graphql';
import { refetchProblem, type SchemaModel } from '../schema/schema.ts';

export type AskedAgain =
  | { readonly by: string }
  | { readonly config: string }
  | { readonly none: true };

export function askedAgain(schema: SchemaModel, type: string, configured: string | undefined): AskedAgain {
  if (configured !== undefined) return { by: configured };
  const query = schema.schema.getQueryType();
  const node = query?.getFields()['node'];
  if (node && !refetchProblem(schema, type, 'node') && schema.possibleTypes(getNamedType(node.type).name).includes(type)) return { by: 'node' };
  const candidate = Object.values(query?.getFields() ?? {}).find((field) =>
    field.args.length > 0 && getNamedType(field.type).name === type && field.args.every((arg) => schema.field(type, arg.name)));
  return candidate ? { config: `refetch: { ${type}: '${candidate.name}' }` } : { none: true };
}
