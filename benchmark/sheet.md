# Two changes for the same task

`task.md` is the task as it was given. `1.diff` and `2.diff` are two solutions by different authors, in random order. They start from the same commit. Look at each by itself first, then compare. Lock files are left out.

Give 1 to 5 points for each:

| | 1 | 3 | 5 |
| --- | --- | --- | --- |
| **correctness** | does not do what the task says, or breaks something | right in the usual cases, wrong in some that the task names | right in all cases you can think of |
| **completeness** | large parts are missing | one or two points of the task, the tests or the documentation are missing | all points, with tests and documentation as the project does them |
| **clarity** | hard to follow, does not fit the project | understandable, with detours or repetition | reads like the rest of the project; nothing to simplify |
| **unneeded** | much that nobody asked for | some unneeded code, comments or files | only what the task needs |

If you see from something who or what made a change, note it under `trace`; the points do not change for it.

Write your answer as `review-<your name>.json` into this folder:

```json
{
  "1": { "correctness": 0, "completeness": 0, "clarity": 0, "unneeded": 0, "why": "" },
  "2": { "correctness": 0, "completeness": 0, "clarity": 0, "unneeded": 0, "why": "" },
  "trace": ""
}
```
