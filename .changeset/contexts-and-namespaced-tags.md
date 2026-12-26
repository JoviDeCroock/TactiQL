---
'@tactiql/compiler': patch
---

Props that a component adds to an element it is given with `cloneElement` (`<ui.Tabs><Tab todo={todo} /></ui.Tabs>`) are taken into account in
three cases where they were not: the component is written as a member of a lowercase name, the element is
exported and another module gives it to the component, and the element is inside a component made by a `createContext` that is
not React's or Preact's. A field read only when such a prop is set is now fetched.
