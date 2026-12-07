import type { Client } from '@urql/core';
import { connect } from './graphql';

/** Every todo's text, outside React: one `api.query` per page, each after the cursor of the one before. */
export async function allTexts(client: Client): Promise<string[]> {
  const api = connect(client);
  const texts: string[] = [];
  let after: string | null = null;
  for (;;) {
    const page = await api.query((query) => {
      const { edges, pageInfo } = query.todoPages({ first: 2, after });
      return { texts: edges.map((edge) => edge.node.text), more: pageInfo.hasNextPage, next: pageInfo.endCursor };
    });
    texts.push(...page.texts);
    if (!page.more) return texts;
    after = page.next;
  }
}
