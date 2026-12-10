**nogql diff against origin/main (merge base 012345678)**: 2 operations changed.

<details>
<summary><code>Add_addTodoMutation</code>: ~ PageQuery is patched by it now (was asked again: when it holds the todo: reads Todo.comments(first:))</summary>

```text
Add_addTodoMutation (mutation)   src/Add.tsx:5
  ~ PageQuery is patched by it now (was asked again: when it holds the todo: reads Todo.comments(first:))
```
</details>

<details>
<summary><code>PageQuery</code>: - comments(first: 2) { id }   in todo(id: $id)</summary>

```text
PageQuery   src/Page.tsx:4
  - comments(first: 2) { id }   in todo(id: $id)
  persisted id  6ba4ab55faec → 6c18d37f5a1c
```
</details>
