import { mergeAll } from 'any-copy';
import { mergeRight } from 'ramda';
import { merge, pick, set } from 'remeda';
import { startQuery } from '../graphql';

// A library's copy of the data, typed by a type it computes from the data's: its fields are the data's.
export function MergeRight() {
  return mergeRight(startQuery().todo({ id: '1' })!, { seen: true }).text;
}

export function Merge() {
  return merge(startQuery().todo({ id: '1' })!, { done: true }).text;
}

export function MergeLater() {
  return merge({ seen: true })(startQuery().todo({ id: '1' })!).text;
}

export function SetField() {
  return set(startQuery().todo({ id: '1' })!, 'done', true).text;
}

// Listing it lists every field of the data (TACTIQL1351).
export function Keys() {
  return Object.keys(mergeRight(startQuery().todo({ id: '1' })!, { seen: true })).length;
}

// Listing a copy of the data's leaf fields lists those fields: they are selected.
export function PickValues() {
  return Object.values(pick(startQuery().todo({ id: '1' })!, ['text'])).join();
}

// Typed so that nothing ties it to the data's fields: TACTIQL1352.
export function Unrelated() {
  return mergeAll(startQuery().todo({ id: '1' })!, { seen: true }).text;
}
