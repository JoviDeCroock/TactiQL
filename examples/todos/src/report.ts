import type { Client } from '@urql/core';
import { allTodos } from './feeds';
import { connect } from './graphql';

/**
 * Every todo's text, outside React (the server entry runs it): `api.pages()` asks for each
 * page after the one before, and what the loop reads is part of the definition's operation.
 */
export async function allTexts(client: Client): Promise<string[]> {
  const texts: string[] = [];
  for await (const page of connect(client).pages(allTodos)) texts.push(...page.edges.map((edge) => edge.node.text));
  return texts;
}
