import { connect } from '../../graphql';
import { Island } from '../island/Island';
import { Shared } from '../island/Shared';
import { LiveTitle } from './LiveTitle';

/** One client for every request this server handles: TACTIQL1186. */
export const api = connect({ url: 'http://localhost/graphql' });

export default function Page() {
  return <main><LiveTitle id="1" /><Island id="1" /><Shared id="1" /></main>;
}
