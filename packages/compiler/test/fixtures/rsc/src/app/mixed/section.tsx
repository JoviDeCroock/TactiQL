import { Deep } from './Shared';

/** A helper a server component calls: what it renders runs on the server too. */
export function section(id: string) {
  return <div><Deep id={id} /></div>;
}
