import { createContext, useContext } from 'react';
import { startQuery, type User } from '../../graphql';

// A value type the compiler does not take apart: members four levels down.
const Deep = createContext<{ a: { b: { c: { viewer: User | null } } } } | null>(null);

function Readers() {
  return <i>{useContext(Deep)?.a.b.c.viewer?.name}</i>;
}

export function Unfollowed() {
  const query = startQuery();
  return (
    <Deep value={{ a: { b: { c: { viewer: query.viewer } } } }}>
      <Readers />
    </Deep>
  );
}
