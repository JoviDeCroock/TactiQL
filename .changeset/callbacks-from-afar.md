---
'@tactiql/compiler': patch
---

A callback or component passed on through more components than the compiler follows is reported as TACTIQL1055 also when it
is run as a member (`actions.onSelect(todo)`), out of a copied list, after a condition, or as a tag. Data written between
the tags of a component your code chooses (`const Tag = wide ? Wide : Narrow; <Tag>{todo}</Tag>`) is followed into each of
the components. Before, the fields read there were not fetched.
