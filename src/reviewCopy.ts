import type { Locale } from "./types";

const reviewCopy = {
  en: {
    files: "Files", changes: "Changes", save: "Save", reload: "Reload from disk", refresh: "Refresh",
    cancel: "Cancel", parent: "Parent folder", noFiles: "This folder is empty.", noChanges: "No Git changes.",
    noRepository: "This workspace isn’t in a Git repository.", openFile: "Select a file to edit.",
    saved: "Saved", unsaved: "Unsaved changes", readOnly: "Read only", editor: "Workspace text editor",
    replaceDraft: "Replace your unsaved edits with the file on disk?", quote: "Quote selection in composer",
    truncated: "The visible result reached the display limit.", loading: "Loading…",
    unavailableSourceLine: "The linked range is unavailable in the current file.",
    unsavedSourceRange: "This file has unsaved edits. The indexed range follows the saved file.",
    staged: "Staged", unstaged: "Worktree", unified: "Unified", split: "Split", ignore: "Ignore whitespace",
    stageFile: "Stage file", unstageFile: "Unstage file", stageHunk: "Stage hunk", unstageHunk: "Unstage hunk",
    binary: "Binary change", conflict: "Merge conflict", metaOnly: "This change affects file metadata.",
    selectChange: "Select a changed file.", diff: "Git diff", comment: "Line comment",
    addComment: "Save comment", removeComment: "Remove comment", comments: "Review comments",
    previousRevision: "Earlier diff revision", composer: "Add review to composer", oldLine: "Old line", newLine: "New line",
  },
  zh: {
    files: "文件", changes: "改动", save: "保存", reload: "从磁盘重新读取", refresh: "刷新",
    cancel: "取消", parent: "上级目录", noFiles: "此目录为空。", noChanges: "没有 Git 改动。",
    noRepository: "当前工作区不在 Git 仓库中。", openFile: "选择要编辑的文件。",
    saved: "已保存", unsaved: "未保存", readOnly: "只读", editor: "工作区文本编辑器",
    replaceDraft: "从磁盘重新读取并替换未保存的内容？", quote: "引用所选内容",
    truncated: "当前结果已达到显示上限。", loading: "正在加载…",
    unavailableSourceLine: "链接对应的范围在当前文件中已不可用。",
    unsavedSourceRange: "此文件有未保存的改动。索引范围取自已保存的文件。",
    staged: "已暂存", unstaged: "工作区", unified: "合并显示", split: "左右对比", ignore: "忽略空白",
    stageFile: "暂存文件", unstageFile: "取消暂存文件", stageHunk: "暂存改动块", unstageHunk: "取消暂存改动块",
    binary: "二进制改动", conflict: "合并冲突", metaOnly: "此改动涉及文件元数据。",
    selectChange: "选择一个已修改的文件。", diff: "Git 差异", comment: "行级批注",
    addComment: "保存批注", removeComment: "移除批注", comments: "审查批注",
    previousRevision: "较早的差异版本", composer: "将批注加入输入框", oldLine: "旧行", newLine: "新行",
  },
} satisfies Record<Locale, Record<string, string>>;

export type ReviewCopy = typeof reviewCopy.en;
export const reviewText = (locale: Locale): ReviewCopy => reviewCopy[locale];
