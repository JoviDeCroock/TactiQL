import _ from 'lodash';
import { clone, keys, pick, toPairs, values } from 'ramda';
import { startQuery } from '../graphql';

// A library function that lists every key of what it is handed is TACTIQL1351, as Object.keys is.
export function Keys() {
  return keys(startQuery().todo({ id: '1' })!).length;
}

export function Values() {
  return values(startQuery().todo({ id: '1' })!).length;
}

export function Pairs() {
  return toPairs(startQuery().todo({ id: '1' })!).length;
}

export function MapValues() {
  return Object.keys(_.mapValues(startQuery().todo({ id: '1' })!, (value) => String(value))).length;
}

export function ForOwn() {
  let count = 0;
  _.forOwn(startQuery().todo({ id: '1' })!, () => count++);
  return count;
}

// Not one: a copy is followed where it is read, and named keys or a path select what they name.
export function Clone() {
  return clone(startQuery().todo({ id: '1' })!).text;
}

export function Pick() {
  return pick(['text'], startQuery().todo({ id: '1' })!).text;
}

export function Get() {
  return _.get(startQuery().todo({ id: '1' })!, 'author.name');
}
