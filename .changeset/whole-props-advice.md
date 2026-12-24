---
'@tactiql/compiler': patch
---

TACTIQL1012 for props handed on whole (`<Face {...props} />`) names the prop that carries the field's argument (`look` of `user.avatar({ size: look.size })`) and the component by its name, and says to pass each prop by name, where it named the argument (`size`) and suggested a line without the component's other props.
