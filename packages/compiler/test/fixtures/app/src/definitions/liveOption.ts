import { connect, type Client } from '../graphql';
import { todo } from './queries';

declare const client: Client;

// The generated module has live() only with signals: true in the config.
// @ts-expect-error
export const current = connect(client).live(todo, '1');
