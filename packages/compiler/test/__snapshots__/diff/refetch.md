**tactiql diff against origin/main (merge base 012345678)**: 2 operations changed.

<details>
<summary><code>PageQuery</code>: + comments(first: 2) { id }   up to 2 · in todo(id: $id)</summary>

```text
PageQuery   src/Page.tsx:4
  + comments(first: 2) { id }   up to 2 · in todo(id: $id)
      read at src/Page.tsx:5
  persisted id  6c18d37f5a1c → 6ba4ab55faec
```
</details>

<details>
<summary><code>Add_addTodoMutation</code>: ~ PageQuery is asked again after it: when it holds the todo: reads Todo.comments(first:), reads Todo.text (was patched) (and 1 more change)</summary>

```text
Add_addTodoMutation (mutation)   src/Add.tsx:5
  ~ PageQuery is asked again after it: when it holds the todo: reads Todo.comments(first:), reads Todo.text (was patched)
  - text   in addTodo(text: "x")
  persisted id  54dfb0e75906 → 1230720abd89
```
</details>
