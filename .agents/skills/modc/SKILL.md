---
name: modc
description: Use when working in a My Own Data Center checkout and about to run git status, git diff, git log, gh pr view, or node --test, or when reading a large source file, or when looking for dead code, duplicate code, or a file that is expensive to parse.
user-invocable: true
---

# My Own Data Center tools

Run `node scripts/modc.mjs` in the checkout. Use its output. A second git, gh, full test log, or whole-file read for the same fact spends the tokens it just saved.

| Ask | Args |
| --- | --- |
| Where a symbol is | `where NAME` |
| Branch, dirty files, last commits | `status` |
| Patch size, or a short patch | `diff` or `diff PATH` |
| One test file, failures only | `test FILE` |
| One pull request | `pr NUMBER` |
| Largest files | `hot` |
| Files and functions nothing calls | `dead` |
| Copied blocks | `dup` |
| Those three together | `slim` |

`hot` is the file to avoid reading whole and the file most worth shrinking. `dead` and `dup` are candidates. Open the named lines before deleting or merging. Flags are `--help`.
