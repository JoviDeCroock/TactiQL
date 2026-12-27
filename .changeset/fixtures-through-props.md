---
'@tactiql/cli': patch
'@tactiql/compiler': patch
---

`tactiql print --fixture` answers what a screen loads through a hook or component it hands on: as a prop (`<Shell use={useProfile} />`), in an object or a condition, or as a default (`function Shell({ use = useProfile })`). The fixture left those queries out, and the screen stayed on its loading state in the test.
