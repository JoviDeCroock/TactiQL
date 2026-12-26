---
'@tactiql/compiler': patch
---

Data read through the props of a JSX element is TACTIQL1001 also where the code types the element `any`: `tabs.map((tab: any) => tab.props.todo.text)`, `const tab: any = tabs[0]`, `(tabs[0] as any).props.todo`. It said nothing there, and the field was not fetched.
