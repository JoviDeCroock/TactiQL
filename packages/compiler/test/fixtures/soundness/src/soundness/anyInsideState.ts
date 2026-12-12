import { useState } from 'react';
import { startQuery } from '../graphql';

// anyInsideErrors.ts's StateOf with the type argument left out: useState keeps the data's type.
export function StateOf() {
  const [todos] = useState(startQuery().todos({ limit: 2 }));
  return todos.map((todo) => todo.text);
}
