import { createContext, useContext } from 'react';
import { startQuery, type User } from '../../graphql';

// unfollowed.tsx with the advice applied: the types changed to ones the compiler follows.
const Mixed = createContext<{ viewer: User | null } | null>(null);
const Deep = createContext<{ viewer: User | null } | null>(null);

function Readers() {
  return <i>{useContext(Mixed)?.viewer?.name}{useContext(Deep)?.viewer?.name}</i>;
}

export function Followed() {
  const query = startQuery();
  return (
    <Mixed value={{ viewer: query.viewer }}>
      <Deep value={{ viewer: query.viewer }}>
        <Readers />
      </Deep>
    </Mixed>
  );
}
