import { parse, TypeInfo, visit, visitWithTypeInfo, type GraphQLSchema } from 'graphql';

/** Every `Type.field` the documents select. */
export function selected(schema: GraphQLSchema, documents: readonly string[]): Set<string> {
  const found = new Set<string>();
  for (const document of documents) {
    const info = new TypeInfo(schema);
    visit(
      parse(document),
      visitWithTypeInfo(info, {
        Field(node) {
          const parent = info.getParentType();
          if (parent) found.add(`${parent.name}.${node.name.value}`);
        },
      }),
    );
  }
  return found;
}
