import { startQuery, type Todo } from '../graphql';

// Each function hands an object holding a todo under some key to a place whose type
// only an index signature (or a union) types; the caller (out of sight) reads `text`
// under that key. Table: how the key is written x where the object comes from.
type Text = { text: string };
type Items = { [key: `item-${number}`]: Text };
const KEY = 'item-42';

function boxNamed(t: Todo) {
  return { item: t };
}

async function loadNamed(t: Todo) {
  return { item: t };
}

export function NamedInline(): Record<string, Text> {
  const t = startQuery().todo({ id: '1' })!;
  const object = { item: t };
  return object;
}

export function NamedHelper(): Record<string, Text> {
  return boxNamed(startQuery().todo({ id: '1' })!);
}

export async function NamedAwaited(): Promise<Record<string, Text>> {
  return await loadNamed(startQuery().todo({ id: '1' })!);
}

export function NamedSpread(): Record<string, Text> {
  const t = startQuery().todo({ id: '1' })!;
  return { ...{ item: t } };
}

function boxNumeric(t: Todo) {
  return { 42: t };
}

async function loadNumeric(t: Todo) {
  return { 42: t };
}

export function NumericInline(): Record<number, Text> {
  const t = startQuery().todo({ id: '1' })!;
  const object = { 42: t };
  return object;
}

export function NumericHelper(): Record<number, Text> {
  return boxNumeric(startQuery().todo({ id: '1' })!);
}

export async function NumericAwaited(): Promise<Record<number, Text>> {
  return await loadNumeric(startQuery().todo({ id: '1' })!);
}

export function NumericSpread(): Record<number, Text> {
  const t = startQuery().todo({ id: '1' })!;
  return { ...{ 42: t } };
}

function boxPattern(t: Todo) {
  return { 'item-42': t };
}

async function loadPattern(t: Todo) {
  return { 'item-42': t };
}

export function PatternInline(): Items {
  const t = startQuery().todo({ id: '1' })!;
  const object = { 'item-42': t };
  return object;
}

export function PatternHelper(): Items {
  return boxPattern(startQuery().todo({ id: '1' })!);
}

export async function PatternAwaited(): Promise<Items> {
  return await loadPattern(startQuery().todo({ id: '1' })!);
}

export function PatternSpread(): Items {
  const t = startQuery().todo({ id: '1' })!;
  return { ...{ 'item-42': t } };
}

function boxComputedConst(t: Todo) {
  return { [KEY]: t };
}

async function loadComputedConst(t: Todo) {
  return { [KEY]: t };
}

export function ComputedConstInline(): Items {
  const t = startQuery().todo({ id: '1' })!;
  const object = { [KEY]: t };
  return object;
}

export function ComputedConstHelper(): Items {
  return boxComputedConst(startQuery().todo({ id: '1' })!);
}

export async function ComputedConstAwaited(): Promise<Items> {
  return await loadComputedConst(startQuery().todo({ id: '1' })!);
}

export function ComputedConstSpread(): Items {
  const t = startQuery().todo({ id: '1' })!;
  return { ...{ [KEY]: t } };
}

function boxComputedParam(t: Todo, key: `item-${number}`) {
  return { [key]: t };
}

async function loadComputedParam(t: Todo, key: `item-${number}`) {
  return { [key]: t };
}

export function ComputedParamInline(key: `item-${number}`): Items {
  const t = startQuery().todo({ id: '1' })!;
  const object = { [key]: t };
  return object;
}

export function ComputedParamHelper(key: `item-${number}`): Items {
  return boxComputedParam(startQuery().todo({ id: '1' })!, key);
}

export async function ComputedParamAwaited(key: `item-${number}`): Promise<Items> {
  return await loadComputedParam(startQuery().todo({ id: '1' })!, key);
}

export function ComputedParamSpread(key: `item-${number}`): Items {
  const t = startQuery().todo({ id: '1' })!;
  return { ...{ [key]: t } };
}

function boxSigned(t: Todo) {
  return { [-2]: t };
}

async function loadSigned(t: Todo) {
  return { [-2]: t };
}

export function SignedInline(): Record<number, Text> {
  const t = startQuery().todo({ id: '1' })!;
  const object = { [-2]: t };
  return object;
}

export function SignedHelper(): Record<number, Text> {
  return boxSigned(startQuery().todo({ id: '1' })!);
}

export async function SignedAwaited(): Promise<Record<number, Text>> {
  return await loadSigned(startQuery().todo({ id: '1' })!);
}

export function SignedSpread(): Record<number, Text> {
  const t = startQuery().todo({ id: '1' })!;
  return { ...{ [-2]: t } };
}

function boxNotANumber(t: Todo) {
  return { [NaN]: t };
}

async function loadNotANumber(t: Todo) {
  return { [NaN]: t };
}

export function NotANumberInline(): Record<number, Text> {
  const t = startQuery().todo({ id: '1' })!;
  const object = { [NaN]: t };
  return object;
}

export function NotANumberHelper(): Record<number, Text> {
  return boxNotANumber(startQuery().todo({ id: '1' })!);
}

export async function NotANumberAwaited(): Promise<Record<number, Text>> {
  return await loadNotANumber(startQuery().todo({ id: '1' })!);
}

export function NotANumberSpread(): Record<number, Text> {
  const t = startQuery().todo({ id: '1' })!;
  return { ...{ [NaN]: t } };
}

type Either = { kind: 'a'; a: Text } | { kind: 'b'; b: { done: boolean } };

function either(t: Todo, flag: boolean) {
  return flag ? { kind: 'a' as const, a: t } : { kind: 'b' as const, b: t };
}

async function eitherLater(t: Todo, flag: boolean) {
  return either(t, flag);
}

export function UnionInline(flag: boolean): Either {
  const t = startQuery().todo({ id: '1' })!;
  const object = flag ? { kind: 'a' as const, a: t } : { kind: 'b' as const, b: t };
  return object;
}

export function UnionHelper(flag: boolean): Either {
  return either(startQuery().todo({ id: '1' })!, flag);
}

export async function UnionAwaited(flag: boolean): Promise<Either> {
  return await eitherLater(startQuery().todo({ id: '1' })!, flag);
}

export function UnionSpread(flag: boolean): Either {
  return { ...either(startQuery().todo({ id: '1' })!, flag) };
}
