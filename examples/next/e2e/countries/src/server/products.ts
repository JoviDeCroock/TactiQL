// The countries app's GraphQL server, run by its own route handler (`/graphql`): a product's
// price is in the country the operation's @inContext names. It keeps a log, for the test.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSchema, getOperationAST, graphql, parse, type DocumentNode } from 'graphql';

const schema = buildSchema(readFileSync(join(process.cwd(), 'schema.graphql'), 'utf8'));

export interface Logged {
  operation: string;
  variables: Record<string, unknown>;
  /** The country the operation was sent for, as the server read it. */
  country: string | undefined;
}

const state = { log: [] as Logged[] };

/** What the operation's @inContext(country:) says, a variable or a literal. */
function countryOf(document: DocumentNode, variables: Record<string, unknown>): string | undefined {
  const argument = getOperationAST(document)?.directives?.find((directive) => directive.name.value === 'inContext')?.arguments?.find((each) => each.name.value === 'country');
  if (!argument) return undefined;
  if (argument.value.kind === 'Variable') return variables[argument.value.name.value] as string | undefined;
  return argument.value.kind === 'EnumValue' ? argument.value.value : undefined;
}

const rootValue = {
  product: ({ id }: { id: string }, context: { country: string | undefined }) => ({
    id,
    title: 'Kettle',
    price: `${context.country ?? 'nowhere'} ${Number(id.slice(1)) * 10}`,
  }),
};

export async function execute(body: { query: string; variables?: Record<string, unknown>; operationName?: string }): Promise<unknown> {
  const variables = body.variables ?? {};
  const document = parse(body.query);
  const country = countryOf(document, variables);
  const operation = body.operationName ?? getOperationAST(document)?.name?.value ?? '';
  state.log.push({ operation, variables, country });
  // A little while: two visitors' requests overlap.
  await new Promise((resolve) => setTimeout(resolve, 50));
  return graphql({ schema, source: body.query, rootValue, variableValues: variables, contextValue: { country } });
}

export const log = (): Logged[] => state.log;

export function clearLog(): void {
  state.log.length = 0;
}
