import { startQuery } from '../graphql';
import { qaLoose } from './qa8ProtoLoose';

export function Loose() {
  return qaLoose.showLoose(startQuery().todos({ limit: 1 })[0]!);
}
