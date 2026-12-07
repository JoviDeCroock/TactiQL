import { createContext, useContext } from 'react';
import { startQuery, type User } from '../../graphql';

// The value types the compiler does not take apart: a union with a string, members four levels down.
const Mixed = createContext<{ viewer: User | null } | string>('');
const Deep = createContext<{ a: { b: { c: { viewer: User | null } } } } | null>(null);

function Readers() {
  const mixed = useContext(Mixed);
  return <i>{typeof mixed === 'string' ? mixed : mixed.viewer?.name}{useContext(Deep)?.a.b.c.viewer?.name}</i>;
}

export function Unfollowed() {
  const query = startQuery();
  return (
    <Mixed value={{ viewer: query.viewer }}>
      <Deep value={{ a: { b: { c: { viewer: query.viewer } } } }}>
        <Readers />
      </Deep>
    </Mixed>
  );
}
