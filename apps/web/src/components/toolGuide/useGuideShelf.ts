import { useGT } from "gt-react";
import { useRef, useState } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { randomUUID } from "../../lib/utils";
import { announce } from "../../lib/announce";
import { savedName } from "./GuideArtifacts.logic";
import { extractExcerpt } from "./GuideHandoff.logic";
import {
  GUIDE_SHELF,
  NO_SHELVES,
  Shelves,
  sameSource,
  selectedArtifact as selectSavedArtifact,
  saveShelf,
  withDraft,
  restoredArtifacts,
} from "./guideShelf.logic";
import { useGuideArtifacts } from "./useGuideArtifacts";
import { useGuideSend } from "./useGuideSend";
import type { GuideView, GuideDraft, GuideArtifact } from "./guide";

export function useGuideShelf({
  ref,
  shell,
  thread,
  agent,
  activities,
  openTab,
  showDetail,
  selectedItem,
}: Pick<
  GuideView,
  "ref" | "shell" | "thread" | "agent" | "activities" | "openTab" | "showDetail"
> & { selectedItem: string | undefined }) {
  const gt = useGT();
  const [shelves] = useLocalStorage(GUIDE_SHELF, NO_SHELVES, Shelves);
  const shelf = shelves.find((item) => sameSource(item, ref));
  const {
    artifacts: originals,
    loading: previewsLoading,
    error: previewsError,
    refresh: refreshPreviews,
  } = useGuideArtifacts(ref, thread, agent);
  const artifacts = restoredArtifacts(originals, shelf?.restores ?? []);
  const [draftId, setDraft] = useState<string | null>(null);
  const [edits, setEdits] = useState<readonly GuideDraft[]>([]);
  const [sending, setSending] = useState(false);
  const dispatching = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const { recipients, allowed, send } = useGuideSend(ref, shell);
  const saved = shelf?.drafts ?? [];
  const drafts = [
    ...edits.filter((d) => !saved.some((s) => s.id === d.id && s.sentThreadId)),
    ...saved.filter((s) => s.sentThreadId || !edits.some((d) => d.id === s.id)),
  ];
  const draft =
    drafts.find((d) => d.id === draftId) ??
    drafts.find((d) => !d.sentThreadId) ??
    drafts[0] ??
    null;
  const draftDirty = draft !== null && edits.includes(draft);
  const artifact = selectSavedArtifact(artifacts, selectedItem);
  const saveError = gt`Couldn’t save on this device. Check your available storage or remove older drafts.`;
  function selectArtifact(id: string) {
    setError(null);
    openTab("artifacts", id);
    showDetail();
  }
  function restoreArtifact(item: GuideArtifact) {
    const source = item.originalId ?? item.id;
    if (!originals.some((a) => a.id === source)) return;
    const version =
      1 + Math.max(...artifacts.filter((a) => a.group === item.group).map((a) => a.version));
    const restore = {
      id: "restore:" + randomUUID(),
      source,
      version,
      at: new Date().toISOString(),
    };
    if (!saveShelf(ref, (current) => ({ ...current, restores: [restore, ...current.restores] }))) {
      setError(saveError);
      return;
    }
    selectArtifact(restore.id);
    announce(
      gt`Restored as ${{ name: savedName({ previewId: item.previewId, version }, gt) }} on this device. Your files stay unchanged.`,
      "guide-restore",
    );
  }
  function selectDraft(id: string) {
    setDraft(id);
    setError(null);
    openTab("handoffs");
    showDetail();
  }
  function edit(item: GuideDraft) {
    setEdits((prev) => [item, ...prev.filter((d) => d.id !== item.id)]);
  }
  function createDraft(selectedArtifact?: string, selectedActivity?: string) {
    const activity = activities.find((a) => a.id === selectedActivity);
    const excerpt = activity?.result ? extractExcerpt(activity.result) : "";
    const id = randomUUID();
    edit({
      id,
      at: new Date().toISOString(),
      recipientId: recipients[0]?.id ?? "",
      instruction: "",
      artifactId: selectedArtifact ?? null,
      activityId: activity?.id ?? null,
      excerpt,
      includeArtifact: !!selectedArtifact,
      includeExcerpt: !!excerpt,
      sentThreadId: null,
    });
    selectDraft(id);
  }
  function updateDraft(item: GuideDraft) {
    if (!draft || draft.sentThreadId || draft.id !== item.id || sending) return;
    setError(null);
    edit({ ...item, at: draft.at, sentThreadId: null });
  }
  function discardDraft() {
    if (!draft || draft.sentThreadId || sending) return;
    if (
      !draftDirty &&
      !saveShelf(ref, (current) => ({
        ...current,
        drafts: current.drafts.filter((d) => d.id !== draft.id || d.sentThreadId !== null),
      }))
    ) {
      setError(saveError);
      return;
    }
    setEdits((prev) => prev.filter((d) => d.id !== draft.id));
    setError(null);
  }
  function saveDraft() {
    if (!draft || draft.sentThreadId || sending) return;
    const next = { ...draft, at: new Date().toISOString() };
    if (!saveShelf(ref, (current) => withDraft(current, next))) {
      setError(saveError);
      return;
    }
    setDraft(draft.id);
    setEdits((prev) => prev.filter((d) => d.id !== draft.id));
    setError(null);
  }
  async function sendDraft() {
    if (!draft || draft.sentThreadId || !allowed || dispatching.current) return;
    const selected = draft.includeArtifact
      ? (artifacts.find((a) => a.id === draft.artifactId) ?? null)
      : null;
    if (draft.includeArtifact && !selected) {
      setError(gt`Choose an available artifact or remove it before sending.`);
      return;
    }
    dispatching.current = true;
    setSending(true);
    setError(null);
    try {
      const sentThreadId = await send(draft, selected);
      const receipt = { ...draft, sentThreadId, at: new Date().toISOString() };
      if (saveShelf(ref, (current) => withDraft(current, receipt))) {
        setEdits((prev) => prev.filter((d) => d.id !== draft.id));
      } else {
        edit(receipt);
        setError(gt`Handoff sent. This device couldn’t save the link to the new conversation.`);
      }
      announce(gt`Handoff sent to a new conversation.`, "guide-send");
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : gt`Couldn’t send this handoff. Your draft is still here.`,
      );
    }
    dispatching.current = false;
    setSending(false);
  }
  return {
    previewsLoading,
    previewsError,
    refreshPreviews,
    sending,
    shelfError: error,
    clearShelfError: () => setError(null),
    artifacts,
    artifact,
    selectArtifact,
    restoreArtifact,
    drafts,
    draft,
    recipients,
    selectDraft,
    createDraft,
    updateDraft,
    discardDraft,
    saveDraft,
    sendDraft,
    canSend: allowed,
    draftDirty,
    hasUnsavedDrafts: edits.some((item) => !item.sentThreadId),
  };
}
