import { useSyncExternalStore } from "react";
import {
  flushDiffPanelPersistence,
  getDiffPanelPersistenceStatus,
  subscribeDiffPanelPersistence,
} from "../../diffPanelStore";
import {
  flushRightPanelPersistence,
  getRightPanelPersistenceStatus,
  subscribeRightPanelPersistence,
} from "../../rightPanelStore";
import {
  flushTimelinePositionPersistence,
  getTimelinePositionPersistenceStatus,
  subscribeTimelinePositionPersistence,
} from "./timelineScrollAnchoring";

function subscribe(listener: () => void) {
  const releases = [
    subscribeRightPanelPersistence(listener),
    subscribeDiffPanelPersistence(listener),
    subscribeTimelinePositionPersistence(listener),
  ];
  return () => {
    for (const release of releases) release();
  };
}

function readFailure() {
  for (const panel of [getRightPanelPersistenceStatus(), getDiffPanelPersistenceStatus()]) {
    if (panel.reason) return panel.reason;
    if (!panel.durable || panel.failed) return "failed";
  }
  const position = getTimelinePositionPersistenceStatus();
  if (position.incompatible) return "incompatible";
  return !position.durable || position.failed ? "failed" : null;
}

export function useWorkspaceSaveFailure() {
  return useSyncExternalStore(subscribe, readFailure, readFailure);
}

export function flushWorkspace() {
  const tabs = flushRightPanelPersistence();
  const changes = flushDiffPanelPersistence();
  const position = flushTimelinePositionPersistence();
  return tabs.ok && changes.ok && position.ok && readFailure() === null;
}
