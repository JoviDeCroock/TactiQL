import { startQuery } from './graphql';

/**
 * The signed-in user. Each component that calls it reads the same query; what each
 * one reads is merged into it, and they share one request.
 */
export function useViewer() {
  return startQuery().viewer;
}

export function Greeting() {
  const viewer = useViewer();
  return <p>Hello, {viewer.name}.</p>;
}

export function Avatar() {
  const viewer = useViewer();
  return <img src={viewer.avatar({ size: 32 })} alt={viewer.name} width={32} height={32} />;
}
