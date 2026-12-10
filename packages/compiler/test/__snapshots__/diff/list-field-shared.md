**nogql diff against origin/main (merge base 012345678)**: 2 operations changed.

<details>
<summary><code>ListQuery</code>: + done   per item of todos(limit: 50)</summary>

```text
ListQuery   src/List.tsx:9
  + done   per item of todos(limit: 50)
      read at src/List.tsx:5 · from src/List.tsx:13 `todo`
  persisted id  7a918b8689e8 → c7946e22edb5
```
</details>

<details>
<summary><code>Add_addTodoMutation</code>: + done   in the response: src/List.tsx:5 reads Todo.done (mutationResults: 'shared')</summary>

```text
Add_addTodoMutation (mutation)   src/Add.tsx:5
  + done   in the response: src/List.tsx:5 reads Todo.done (mutationResults: 'shared')
  persisted id  54dfb0e75906 → abb70a4d1f63
```
</details>
