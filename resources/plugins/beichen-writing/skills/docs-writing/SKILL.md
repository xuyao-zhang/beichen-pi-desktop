---
name: docs-writing
description: Write or revise READMEs, user guides, API references and changelogs so they are accurate, scannable and bilingual-friendly. Use when the task is documentation (README, docs/*.md, CHANGELOG, guides) rather than code.
---

# Documentation writing / 文档写作

Use this skill when you write or revise documentation: a README, a guide, a reference page or a changelog.

## Before writing
1. Read the code or feature you are documenting. Never describe behaviour you have not confirmed in the source or by running it.
2. Identify the reader (new user, contributor, operator) and the one task they came to do.
3. Check the existing docs for tone, language (中文 / English / both) and terms, and keep them consistent.

## Structure
- **README**: one-sentence purpose → screenshot or example (optional) → install → quick start (copy-pasteable) → configuration → where to go next. Keep it short; link to deeper docs.
- **Guide**: goal → prerequisites → numbered steps, each with the exact command or click path and the expected result → troubleshooting.
- **Reference**: one entry per item with name, type, default, description and an example; sort the way readers look things up.
- **Changelog**: newest first; group under Added / Changed / Fixed / Removed; write what changed for the user, not the commit log.

## Style
- Sentence-case headings; short paragraphs; one idea per sentence.
- Imperative steps ("Run…", "Open…" / 「运行…」「打开…」).
- Code, paths, commands and UI labels in `code` formatting; every code block names its language.
- Chinese copy is written, not translated: natural word order, full-width punctuation in Chinese sentences, a space between Chinese and Latin words or numbers.
- Prefer concrete examples over adjectives. Remove filler ("simply", "just", "非常").

## Before finishing
- Every command and path in the doc exists and works.
- Links resolve; headings form a sensible outline.
- State what you could not verify instead of guessing.
