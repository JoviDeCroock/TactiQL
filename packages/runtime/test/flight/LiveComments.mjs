'use client';
// A client component under <Hydrate> that reads the query the server component page fetched
// and preloaded (see server-later.mjs): its first part, then the part, from what the server sent.
import { createElement } from 'react';
import { Later, startQuery } from '../../src/react.ts';
import { todoPage } from './definitions.mjs';

function List({ todo }) {
  return createElement('b', null, todo.comments.map((comment) => comment.body).join(','));
}

export function LiveComments({ id }) {
  const data = startQuery(todoPage.artifact, { id });
  return createElement(
    'section',
    null,
    `live ${data.todo.text};`,
    createElement(Later, {
      pending: createElement('i', null, 'live pending'),
      fallback: (error) => `live failed: ${error.message}`,
      $parts: [
        {
          label: 'TodoPage_Comments',
          of: data.todo,
          has: [
            ['comments', '*', 'body'],
            ['comments', '*', 'id'],
          ],
        },
      ],
      children: createElement(List, { todo: data.todo }),
    }),
  );
}
