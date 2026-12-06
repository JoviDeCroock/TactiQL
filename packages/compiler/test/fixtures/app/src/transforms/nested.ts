import { startQuery } from '../graphql';

export const nested = () => startQuery().todos({ limit: startQuery().todos().length })[0]?.text;
