import { createContext, useContext } from 'react';
import { startQuery, type Todo } from '../graphql';

// A context made inside a function of the project ("safe context"): what its hook gives and what its provider is given
// are not followed, and each names the factory, with createContext() at the module's top level as the fix.
function createSafeContext<V>() {
  const Context = createContext<V | null>(null);
  const use = () => {
    const value = useContext(Context);
    if (value === null) throw new Error('no provider');
    return value;
  };
  return [Context.Provider, use] as const;
}

const [FactoryRowProvider, useFactoryRow] = createSafeContext<Todo>();

function FactoryOwner() {
  return <p>{useFactoryRow().text}</p>;
}

export function FactoryScreen() {
  const todo = startQuery().todo({ id: '1' })!;
  return <FactoryRowProvider value={todo}><FactoryOwner /></FactoryRowProvider>;
}
