Review the uncommitted changes in this repository like a careful senior reviewer.
请像一位严谨的资深评审那样审查本仓库中尚未提交的改动。

1. Run `git status` and `git diff` (and `git diff --staged`) to see every change. Read the surrounding code where a change depends on it.
2. Report, in order of severity:
   - **Bugs** — logic errors, broken edge cases, wrong error handling, race conditions, security issues.
   - **Risks** — behaviour changes callers may not expect, missing migrations, performance traps.
   - **Tests** — what is untested and the one or two tests that would catch a regression.
3. For each finding give the file and line, why it matters, and a concrete fix. Skip style nits unless they hide a bug.
4. End with a one-line verdict: ready to commit, or what must change first.

Do not edit files; this is a review.
请使用与我提问相同的语言作答。

Focus / 重点: $ARGUMENTS
