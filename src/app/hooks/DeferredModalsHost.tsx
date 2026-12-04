import { lazy, Suspense } from "react";
import {
  CommandCenterLoading, DeferredAuthPromptModal, DeferredExtensionModal, DeferredForkDialog,
  DeferredManagedSessionDialog, DeferredSecurityNoticeModal, DeferredShortcutSheet, DialogLoading,
} from "../deferredUi";
import type { Translate } from "../../App";
import type { MessageMenuRequest } from "../../WorkbenchMessageMenu";
import type { SnapshotSelection } from "../../workspaceLifecycleTypes";
import type { WorkbenchText } from "../../workbenchCopy";
import type { AuthPromptRequest, ExtensionDialog, Locale, WorkbenchSession } from "../../types";
import { SHORTCUTS_TITLE } from "./appHelpers";

const WorkbenchSessionEditor = lazy(() => import("../../WorkbenchSessionEditor").then((module) => ({ default: module.WorkbenchSessionEditor })));
const WorkbenchMessageMenu = lazy(() => import("../../WorkbenchMessageMenu").then((module) => ({ default: module.WorkbenchMessageMenu })));

export function DeferredModalsHost({
  workbench,
  locale,
  t,
  wb,
  macKeys,
  shortcutSheetOpen,
  setShortcutSheetOpen,
  messageMenu,
  canShowFork,
  requestWorkbenchFork,
  copyMessageText,
  closeMessageMenu,
  workbenchSessionEditor,
  setWorkbenchSessionEditor,
  bumpWorkbenchRevision,
  workbenchFork,
  setWorkbenchFork,
  forkFromNode,
  clearForkCommand,
  managedDialogOpen,
  setManagedDialogOpen,
  lifecycleApi,
  newManagedSession,
  authPrompt,
  setAuthPrompt,
  securityNoticeAccepted,
  setSecurityNoticeAccepted,
  setLocale,
  extensionDialog,
  dockedApproval,
  planDialog,
  respondToExtension,
}: {
  workbench: boolean;
  locale: Locale;
  t: Translate;
  wb: WorkbenchText;
  macKeys: boolean;
  shortcutSheetOpen: boolean;
  setShortcutSheetOpen: (open: boolean) => void;
  messageMenu: MessageMenuRequest | null;
  canShowFork: boolean;
  requestWorkbenchFork: (entryId: string) => Promise<void>;
  copyMessageText: (value: string) => void;
  closeMessageMenu: () => void;
  workbenchSessionEditor: WorkbenchSession | null;
  setWorkbenchSessionEditor: (session: WorkbenchSession | null) => void;
  bumpWorkbenchRevision: () => void;
  workbenchFork: { entryId: string; clearInput: boolean | string } | null;
  setWorkbenchFork: (fork: { entryId: string; clearInput: boolean | string } | null) => void;
  forkFromNode: (entryId: string, useWorktree?: boolean, snapshot?: SnapshotSelection) => Promise<boolean>;
  clearForkCommand: (command: boolean | string) => void;
  managedDialogOpen: boolean;
  setManagedDialogOpen: (open: boolean) => void;
  lifecycleApi?: typeof window.beichen.workspaceLifecycle;
  newManagedSession: (snapshot?: SnapshotSelection) => Promise<boolean>;
  authPrompt: AuthPromptRequest | null;
  setAuthPrompt: (request: AuthPromptRequest | null) => void;
  securityNoticeAccepted: boolean;
  setSecurityNoticeAccepted: (accepted: boolean) => void;
  setLocale: (next: Locale) => void;
  extensionDialog: ExtensionDialog | null;
  dockedApproval: ExtensionDialog | null;
  planDialog: ExtensionDialog | null;
  respondToExtension: (response: Record<string, unknown>) => Promise<void>;
}) {
  return <>
    {workbench && shortcutSheetOpen ? (
      <Suspense fallback={<CommandCenterLoading label={SHORTCUTS_TITLE[locale]} locale={locale} close={() => setShortcutSheetOpen(false)} />}>
        <DeferredShortcutSheet locale={locale} mac={macKeys} close={() => setShortcutSheetOpen(false)} />
      </Suspense>
    ) : null}
    {messageMenu ? <Suspense fallback={null}><WorkbenchMessageMenu request={messageMenu} locale={locale} canFork={canShowFork}
      onFork={(entryId) => void requestWorkbenchFork(entryId)} onCopy={copyMessageText} onClose={closeMessageMenu} /></Suspense> : null}
    {workbench && workbenchSessionEditor && window.beichen.updateWorkbenchSession ? (
      <Suspense fallback={null}><WorkbenchSessionEditor key={workbenchSessionEditor.id} session={workbenchSessionEditor} text={wb}
        close={() => setWorkbenchSessionEditor(null)}
        save={async (patch) => {
          await window.beichen.updateWorkbenchSession?.(workbenchSessionEditor.id, patch);
          bumpWorkbenchRevision();
        }} /></Suspense>
    ) : null}
    {workbench && workbenchFork ? (
      <Suspense fallback={<DialogLoading locale={locale} />}><DeferredForkDialog text={wb} locale={locale} snapshotPreview={lifecycleApi?.snapshotPreview}
        close={() => setWorkbenchFork(null)} fork={async (useWorktree, snapshot) => {
        const success = await forkFromNode(workbenchFork.entryId, useWorktree, snapshot);
        if (success) clearForkCommand(workbenchFork.clearInput);
        return success;
      }} /></Suspense>
    ) : null}
    {workbench && managedDialogOpen && lifecycleApi ? (
      <Suspense fallback={<DialogLoading locale={locale} />}><DeferredManagedSessionDialog text={wb} locale={locale} snapshotPreview={lifecycleApi.snapshotPreview}
        close={() => setManagedDialogOpen(false)} create={newManagedSession} /></Suspense>
    ) : null}
    {authPrompt ? (
      <Suspense fallback={<DialogLoading locale={locale} />}><DeferredAuthPromptModal
        request={authPrompt}
        t={t}
        locale={locale}
        onSubmit={(value) => {
          void window.beichen.replyAuth(authPrompt.id, value);
          setAuthPrompt(null);
        }}
        onCancel={() => {
          void window.beichen.cancelAuth(authPrompt.id);
          setAuthPrompt(null);
        }}
      /></Suspense>
    ) : null}
    {!securityNoticeAccepted ? (
      <Suspense fallback={<DialogLoading locale={locale} />}><DeferredSecurityNoticeModal
        locale={locale}
        onLocale={setLocale}
        onAccept={() => {
          void window.beichen.acceptSecurityNotice().then(() => setSecurityNoticeAccepted(true));
        }}
      /></Suspense>
    ) : null}
    {extensionDialog && !dockedApproval && !planDialog ? (
      <Suspense fallback={<DialogLoading locale={locale} />}><DeferredExtensionModal
        key={extensionDialog.id}
        dialog={extensionDialog}
        t={t}
        locale={locale}
        onRespond={respondToExtension}
      /></Suspense>
    ) : null}
  </>;
}
