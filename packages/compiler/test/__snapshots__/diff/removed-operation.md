**tactiql diff against origin/main (merge base 012345678)**: 1 operation changed, 1 request removed.

<details>
<summary><code>Add_addTodoMutation</code>: - text   in addTodo(text: "x")</summary>

```text
Add_addTodoMutation (mutation)   src/Add.tsx:5
  - text   in addTodo(text: "x")
  persisted id  54dfb0e75906 → 1230720abd89
```
</details>

<details>
<summary><code>PageQuery</code>: request removed: todo(id: $id) { id text }</summary>

```text
PageQuery   src/Page.tsx › Page
  request removed: todo(id: $id) { id text }
```
</details>
