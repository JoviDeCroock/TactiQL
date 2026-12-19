import { startQuery } from '../graphql';

type Text = { text: string };

declare function Row(props: { item: Text }): React.JSX.Element;
declare function Box(props: { children: Text }): React.JSX.Element;
declare class Holder {
  constructor(item: Text);
}

export function JsxAttribute() {
  return <Row item={startQuery().todo({ id: '1' })!} />;
}

export function JsxSpread() {
  const item = startQuery().todo({ id: '2' })!;
  return <Row {...{ item }} />;
}

export function JsxChild() {
  return <Box>{startQuery().todo({ id: '3' })!}</Box>;
}

export function NewArgument() {
  return new Holder(startQuery().todo({ id: '4' })!);
}
