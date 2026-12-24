/* oxlint-disable shadcn/no-unknown-classes -- FirstLight.css owns the offline First Light classes. */
import { useGT } from "gt-react";
import { Minus, Square, X } from "lucide-react";
import type { ReactNode } from "react";
import qmarkUrl from "./art/qmark.svg";
import scene1Url from "./art/scene-1.svg";
import scene2Url from "./art/scene-2.svg";
import scene3Url from "./art/scene-3.svg";
import scene4Url from "./art/scene-4.svg";
import scene5Url from "./art/scene-5.svg";
import { FirstLightDay } from "./FirstLightDay";
import { FirstLightDusk } from "./FirstLightDusk";
import "../../fonts.css";
import "./FirstLight.css";
import "./FirstLightMotion.css";

export type FirstLightStep = 1 | 2 | 3 | 4 | 5;

export interface FirstLightShellProps {
  readonly step: FirstLightStep;
  readonly children: ReactNode;
  readonly onClose: () => void;
  readonly onMinimize?: () => void;
  readonly onMaximize?: () => void;
  readonly busy?: boolean;
}

const SCENES = {
  1: { url: scene1Url, dark: true },
  2: { url: scene2Url, dark: false },
  3: { url: scene3Url, dark: false },
  4: { url: scene4Url, dark: false },
  5: { url: scene5Url, dark: true },
} as const satisfies Record<FirstLightStep, { readonly url: string; readonly dark: boolean }>;

export function FirstLightShell({
  step,
  children,
  onClose,
  onMinimize,
  onMaximize,
  busy = false,
}: FirstLightShellProps) {
  const gt = useGT();
  const scene = SCENES[step];

  let sceneAlt: string;
  switch (step) {
    case 1:
      sceneAlt = gt`First light over the harbour as a supply boat brings a new crate to the pier`;
      break;
    case 2:
      sceneAlt = gt`Morning at the harbour, cottage doors open and a small boat moored at home`;
      break;
    case 3:
      sceneAlt = gt`Midday, signal flags run from the lighthouse and a red sail heads for the pier`;
      break;
    case 4:
      sceneAlt = gt`Late afternoon gold, a steamer arrives and a crane lifts a new lantern lens`;
      break;
    case 5:
      sceneAlt = gt`Dusk, the lighthouse beam sweeps the bay as a boat turns back along its wake`;
      break;
  }

  return (
    <div className="fl-shell" data-step={step} aria-busy={busy || undefined}>
      <div className={scene.dark ? "aa-root aa-dark" : "aa-root"}>
        <div key={step} className="aa-motion-stage">
          <img className="aa-scene" src={scene.url} alt={sceneAlt} draggable={false} />
          {step === 1 || step === 5 ? (
            <FirstLightDusk step={step} />
          ) : (
            <FirstLightDay step={step} />
          )}
        </div>
        <div className="aa-brand" role="img" aria-label="codeQomposer">
          <img
            className="aa-q"
            src={qmarkUrl}
            width={28}
            height={28}
            alt=""
            aria-hidden="true"
            draggable={false}
          />
          <span className="aa-word" aria-hidden="true">
            code<span className="aa-wq">Q</span>omposer
          </span>
        </div>
      </div>
      <div className="ap-cap">
        {onMinimize ? (
          <button
            type="button"
            className="ap-cap-btn"
            aria-label={gt`Minimize`}
            onClick={onMinimize}
          >
            <Minus size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
        ) : null}
        {onMaximize ? (
          <button
            type="button"
            className="ap-cap-btn"
            aria-label={gt`Maximize`}
            onClick={onMaximize}
          >
            <Square size={12} strokeWidth={2} aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          className="ap-cap-btn ap-capx"
          aria-label={gt`Close`}
          disabled={busy}
          onClick={onClose}
        >
          <X size={17} strokeWidth={1.4} aria-hidden="true" />
        </button>
      </div>
      <div className={`ap-root ap-p${step}`} inert={busy && step === 3}>
        {children}
      </div>
    </div>
  );
}
