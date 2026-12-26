---
'@tactiql/compiler': patch
---

Styles, event handlers and refs that an app's shared components hand on to a component made by a library
(`<Box {...{ name, onBlur, ...props }} />` with ``const Box = styled.div`...` ``) are no longer taken for query data. Each
was an error (TACTIQL1055 or TACTIQL1007), also in an app where the component is never given any, and blocked its whole
check.
