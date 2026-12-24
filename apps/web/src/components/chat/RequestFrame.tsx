import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Clock3,
  Link2,
  LockKeyhole,
  MessageCircleQuestion,
  ShieldCheck,
  Workflow,
} from "lucide-react";
import { createContext, use, useState, type ReactNode } from "react";

import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { HandledRequest } from "./RequestTray.logic";

type Kind = HandledRequest["kind"] | "private" | "machine";

const glyphs = {
  question: MessageCircleQuestion,
  approval: ShieldCheck,
  async: Clock3,
  child: Workflow,
  secret: LockKeyhole,
  private: LockKeyhole,
  link: Link2,
  machine: Link2,
};

export function RequestGlyph({ kind, done = false }: { kind: Kind; done?: boolean }) {
  const Glyph = done ? Check : glyphs[kind];
  return (
    <span
      className="cq-rq-glyph"
      data-tone={done || kind === "private" ? "secret" : kind === "machine" ? "link" : kind}
    >
      <Glyph size={16} aria-hidden />
    </span>
  );
}

export function RequestHeader({
  kind,
  onCollapse,
  children,
}: {
  kind: Kind;
  onCollapse?: (() => void) | undefined;
  children?: ReactNode;
}) {
  const gt = useGT();
  const title = {
    question: gt`Your input`,
    approval: gt`Approval`,
    async: gt`Async question`,
    child: gt`Child agent`,
    secret: gt`Private value`,
    private: gt`Private value`,
    link: gt`Machine link`,
    machine: gt`Machine link`,
  }[kind];
  return (
    <div className="cq-rq-header">
      <span className="cq-rq-label">
        <RequestGlyph kind={kind} />
        {title}
      </span>
      {children}
      {onCollapse && (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                className="cq-rq-fold"
                aria-expanded="true"
                aria-label={gt`Collapse request`}
                onClick={onCollapse}
              />
            }
          >
            <ChevronDown size={16} aria-hidden />
          </TooltipTrigger>
          <TooltipPopup>{gt`Collapse request`}</TooltipPopup>
        </Tooltip>
      )}
    </div>
  );
}

export function RequestCollapsed({
  kind,
  title,
  onExpand,
}: {
  kind: Kind;
  title: ReactNode;
  onExpand: () => void;
}) {
  const gt = useGT();
  return (
    <button type="button" className="cq-rq-mini" aria-expanded="false" onClick={onExpand}>
      <RequestGlyph kind={kind} />
      <span className="cq-rq-mini-title">{title}</span>
      <span className="sr-only">{gt`Expand request`}</span>
      <ChevronUp size={16} aria-hidden />
    </button>
  );
}

type Completed = { thread: ScopedThreadRef; requestId: string; kind: HandledRequest["kind"] };
const Handled = createContext<readonly HandledRequest[]>([]);
const RecordHandled = createContext<(item: Completed) => void>(() => {});
export const useRequestHandled = () => use(RecordHandled);
export const useHandledRequests = () => use(Handled);

// Keep only routing metadata. In particular, private fields and answer text must never enter this list.
export function RequestHistory({ children }: { children: ReactNode }) {
  const [records, setRecords] = useState<readonly HandledRequest[]>([]);
  const record = ({ thread, requestId, kind }: Completed) => {
    const entry = {
      thread: { environmentId: thread.environmentId, threadId: thread.threadId },
      requestId,
      kind,
      timestamp: new Date().toISOString(),
    };
    setRecords((rows) =>
      [
        entry,
        ...rows.filter(
          (row) =>
            row.requestId !== requestId ||
            row.thread.environmentId !== thread.environmentId ||
            row.thread.threadId !== thread.threadId,
        ),
      ].slice(0, 100),
    );
  };
  return (
    <RecordHandled value={record}>
      <Handled value={records}>{children}</Handled>
    </RecordHandled>
  );
}
