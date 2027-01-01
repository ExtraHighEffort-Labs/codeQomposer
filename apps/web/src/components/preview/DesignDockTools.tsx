import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { Columns2, Palette, PenTool } from "lucide-react";
import { use } from "react";

import { DesignStudioContext } from "../design/designStudio";
import { ApproveButton } from "../GitApprove";
import { designName } from "./designName";
import type { DesignReference } from "./designReference.logic";
import { useAskAboutTokens } from "./LiveTokens";
import { useTokenProject } from "./liveTokenFiles";
import { useCanApproveDesign } from "./openDesign";
import { StudioTool } from "./StudioTool";

/** Preview's ways on from the built page: back to its design, or on to a pull request. */
export function DesignDockTools({
  threadRef,
  reference,
  canAsk,
  onCompare,
  tokens,
  approves,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly reference: DesignReference;
  readonly canAsk: boolean;
  readonly onCompare: () => void;
  /** False where Approve is on screen already. */
  readonly approves: boolean;
  /** The panel that changes the project's own CSS variables. */
  readonly tokens: { readonly id: string; readonly open: boolean; readonly toggle: () => void };
}) {
  const gt = useGT();
  const studio = use(DesignStudioContext);
  const canApprove = useCanApproveDesign();
  const tokenProject = useTokenProject(threadRef);
  const askAboutTokens = useAskAboutTokens();
  const name = designName(gt, reference);
  return (
    <>
      <StudioTool label={gt`Compare with ${{ name }}`} onClick={onCompare}>
        <Columns2 aria-hidden="true" />
        <span>{gt`Compare with ${{ name }}`}</span>
      </StudioTool>
      {tokenProject || tokens.open ? (
        <StudioTool
          label={gt`Tokens`}
          hint={gt`Change the project's colors, fonts and sizes`}
          className="aria-expanded:bg-accent aria-expanded:text-accent-foreground"
          aria-expanded={tokens.open}
          aria-controls={tokens.open ? tokens.id : undefined}
          onClick={tokens.toggle}
        >
          <Palette aria-hidden="true" />
          <span>{gt`Tokens`}</span>
        </StudioTool>
      ) : canAsk && askAboutTokens ? (
        <StudioTool
          label={gt`Ask to change tokens`}
          hint={gt`Ask the agent to change the project's colors, fonts or spacing`}
          onClick={askAboutTokens}
        >
          <Palette aria-hidden="true" />
          <span>{gt`Ask to change tokens`}</span>
        </StudioTool>
      ) : null}
      {studio?.viewOnly === null ? (
        <StudioTool label={gt`Back to Design`} onClick={studio.backToDesign}>
          <PenTool aria-hidden="true" />
          <span>{gt`Back to Design`}</span>
        </StudioTool>
      ) : null}
      {approves && canApprove ? (
        <ApproveButton
          render={<button type="button" className="cq-studio-ink" />}
          moreRender={<button type="button" />}
          onReview={studio?.review ?? null}
        />
      ) : null}
    </>
  );
}
