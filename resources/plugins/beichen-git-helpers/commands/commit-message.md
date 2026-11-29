Write a commit message for the staged changes in this repository.
为本仓库中已暂存的改动撰写一条提交说明。

1. Run `git diff --staged` (if nothing is staged, use `git diff` and say so).
2. Follow Conventional Commits: `type(scope): summary` — the summary is imperative, at most 72 characters, no trailing period.
3. Add a body only when it helps: what changed and why, wrapped at 72 columns; mention breaking changes with `BREAKING CHANGE:`.
4. Match the language and style of recent commits (`git log --oneline -10`).
5. Output the message in one fenced code block, then one line explaining the type you chose. Do not run `git commit`.

Extra context / 补充说明: $ARGUMENTS
