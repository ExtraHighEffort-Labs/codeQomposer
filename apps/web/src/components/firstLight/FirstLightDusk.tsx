/* oxlint-disable shadcn/no-unknown-classes -- FirstLightDusk.css owns the offline illustration. */
import { useId } from "react";
import sail from "./art/dusk-sail.svg";
import supply from "./art/dusk-supply.svg";
import "./FirstLightDusk.css";

export function FirstLightDusk({ step }: { readonly step: 1 | 5 }) {
  const id = useId();
  const dawn = step === 1;

  return (
    <svg className="aa-dusk" viewBox="0 0 512 820" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-ray`}>
          <stop stopColor="var(--dusk-beam)" stopOpacity=".9" />
          <stop offset="1" stopColor="var(--dusk-beam)" stopOpacity="0" />
        </linearGradient>
        <radialGradient id={`${id}-glow`}>
          <stop stopColor="var(--dusk-lens)" />
          <stop offset=".24" stopColor="var(--dusk-halo)" stopOpacity=".52" />
          <stop offset="1" stopColor="var(--dusk-halo)" stopOpacity="0" />
        </radialGradient>
      </defs>
      {/* The last scene zooms the harbour around the pier, including the lantern. */}
      <g transform={dawn ? undefined : "translate(256 640) scale(1.04) translate(-256 -640)"}>
        <g transform="translate(112 211)">
          <g className="aa-dusk-rays" fill={`url(#${id}-ray)`}>
            <path
              d={dawn ? "M0 0 408 -39 408 61Z" : "M0 0 448 -75 448 141Z"}
              opacity={dawn ? 0.43 : 0.81}
            />
            <path d="M0 0 152 -29 152 31Z" transform="scale(-1 1)" opacity={dawn ? 0.25 : 0.47} />
          </g>
          <circle className="aa-dusk-glow" r="47" fill={`url(#${id}-glow)`} />
        </g>
        <g transform={dawn ? "translate(397 325)" : "translate(314 324)"} fill="var(--dusk-beam)">
          <path
            className="aa-dusk-glint"
            d="M-19 0 Q-8 -2 6 0 Q-5 1 -19 0 M12 -5 h9 l-5 1Z M-6 6 h15 l-10 1.5Z"
          />
          <path
            className="aa-dusk-glint aa-dusk-echo"
            d="M-10 16 q11 -2 29 0 q-15 1 -29 0 M-23 21 h15 l-6 1.5Z M-6 27 h20 l-15 1Z"
          />
        </g>
        <g transform={dawn ? "translate(408 470)" : "translate(402 636)"}>
          <g className="aa-dusk-vessel">
            <g className="aa-dusk-swell">
              {dawn ? (
                <image href={supply} x="-48" y="-40" width="90" height="54" />
              ) : (
                <image href={sail} x="-30" y="-46" width="60" height="60" />
              )}
            </g>
            <path
              className="aa-dusk-wake"
              d="M-62 10 q14 2 36 1 M-40 15 q11 1 26 0 M-6 13 h11"
              fill="none"
              stroke="var(--dusk-beam)"
              strokeLinecap="round"
            />
          </g>
        </g>
      </g>
    </svg>
  );
}
