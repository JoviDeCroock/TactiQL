import _ from 'lodash';
import { startQuery } from '../graphql';

// Spread into an object written in the call, the data hands every field it has, as itself would: TACTIQL1352.
export function SpreadEqual() {
  return _.isEqual({ ...startQuery().todo({ id: '1' })! }, {});
}

export function Equal() {
  return _.isEqual(startQuery().todo({ id: '1' })!, {});
}
