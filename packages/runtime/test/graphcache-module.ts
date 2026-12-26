import { stripTypeScriptTypes } from 'node:module';
import { generateGraphcacheModule, SchemaModel } from '../../compiler/src/index.ts';

/** The options `graphql.cache.ts` exports for `schema` (its SDL or its model), evaluated. */
export async function graphcacheModule(
  schema: string | SchemaModel,
  keyFields = ['id'],
  withSchema = false,
): Promise<Record<string, any>> {
  const model = typeof schema === 'string' ? SchemaModel.fromSDL(schema) : schema;
  const code = stripTypeScriptTypes(generateGraphcacheModule(model, { keyFields, schema: withSchema }));
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)).graphcache;
}
