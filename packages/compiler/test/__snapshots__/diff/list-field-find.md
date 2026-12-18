**tactiql diff against origin/main (merge base 012345678)**: 1 operation changed.

<details>
<summary><code>ListQuery</code>: + comments(first: 5) { body id }   up to 5 · per item of todos(limit: 50) · at most 250</summary>

```text
ListQuery   src/List.tsx:9
  + comments(first: 5) { body id }   up to 5 · per item of todos(limit: 50) · at most 250
      read at src/Details.tsx:5 · from src/List.tsx:14 `todos.find((todo) => todo.id === selected)`
      why every item: the object comes out of the list, so each item may be the one. When the schema fetches one item by id, pass the id instead (`<TodoDetails id={id} />`) and start a query there.
  persisted id  7a918b8689e8 → cf6411874d27
```
</details>
