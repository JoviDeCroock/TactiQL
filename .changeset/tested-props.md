---
'@tactiql/compiler': patch
---

A test of an element's props no longer counts as a read of everything in them: `typeof child.props === 'object'`, `child.props !== null` and `'onClick' in child.props` were TACTIQL1001 in any project that hands schema data to some component. The note of a guard on a list made from the pages of a feed (`nodes.length === 0`) says that it is query data, and no longer that it is the component's own state.
