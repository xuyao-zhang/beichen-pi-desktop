import type { Locale } from "../types.ts";

/** Copy for queued-message actions and undo notices (zh/en parity: tests/composer-actions.test.mjs). */
const COPY = {
  zh: {
    editQueued: "移回输入框编辑这条消息",
    removeQueued: "从队列中移除这条消息",
    queuedRemoved: "已从队列中移除一条消息。",
    queuedTaken: "这条消息已移回输入框，其余消息仍在排队。",
    queueMoved: "这条消息已经送达，队列未改动。",
    queueRestoredToComposer: "回合已结束，移除的消息已放回输入框。",
    attachmentRemoved: (name: string) => `已移除附件 ${name}。`,
    paneClosed: (name: string) => `已关闭面板“${name}”。`,
    requeueFailed: "部分排队消息未能重新排队，已放回输入框。",
  },
  en: {
    editQueued: "Edit this message in the composer",
    removeQueued: "Remove this message from the queue",
    queuedRemoved: "Removed a queued message.",
    queuedTaken: "Moved the message to the composer; the rest stay queued.",
    queueMoved: "That message was already delivered; the queue is unchanged.",
    queueRestoredToComposer: "The turn has ended, so the removed message is back in the composer.",
    attachmentRemoved: (name: string) => `Removed ${name}.`,
    paneClosed: (name: string) => `Closed the ${name} panel.`,
    requeueFailed: "Some queued messages could not be queued again; they are back in the composer.",
  },
} as const;

export type ComposerText = (typeof COPY)[Locale];

export const composerCopy = (locale: Locale): ComposerText => COPY[locale];
