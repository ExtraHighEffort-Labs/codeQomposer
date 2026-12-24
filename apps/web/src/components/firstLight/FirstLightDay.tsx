/* oxlint-disable shadcn/no-unknown-classes -- FirstLightDay.css owns these illustration layers. */
/* oxlint-disable shadcn/no-raw-colors -- These paths retain the ink and paint of the scene SVGs. */
import "./FirstLightDay.css";

function Sailboat({ morning }: { readonly morning: boolean }) {
  const canvas = morning ? "#faf3e3" : "#b34f32";
  return (
    <g transform={morning ? "translate(370,470) scale(.9)" : "translate(372,520) scale(-1.1,1.1)"}>
      <g className="aa-day-frame">
        <g className="aa-day-sail">
          <path d="M-30,6 q30,6 60,0" stroke="#fff" strokeWidth="1.4" fill="none" opacity=".55" />
          <path className="aa-day-wake" d="M-52,11 q12,1 31,-4 M-39,14 l8,-1" />
          <g className="aa-day-roll">
            <path d="M-18,0 L18,0 L13,7 L-14,7Z" fill={morning ? "#193732" : "#faf3e3"} />
            <path d="M-18,0 L18,0 L17,2 L-17.5,2Z" fill="#faf7ef" opacity=".7" />
            <path d="M0,-1 V-40" stroke={morning ? "#2f5b4e" : "#193732"} strokeWidth="1.2" />
            <path d="M1.5,-38 Q14,-20 15,-3 L1.5,-3Z" fill={canvas} />
            <path d="M-1.5,-34 Q-10,-18 -13,-3 L-1.5,-3Z" fill={canvas} opacity=".85" />
            <path d="M0,-40 l7,2 l-7,2Z" fill="#b34f32" />
          </g>
        </g>
      </g>
    </g>
  );
}

function Morning() {
  return (
    <g transform="translate(210,600) scale(1.16) translate(-210,-600)" color="#fff0c8">
      <g className="aa-day-gulls" stroke="#2f5b4e" fill="none" strokeLinecap="round">
        <path d="M324,210 q3,-3 6,0 q3,-3 6,0" strokeWidth=".9" />
        <path d="M345.2,226 q2.4,-2.4 4.8,0 q2.4,-2.4 4.8,0" strokeWidth=".7" />
        <path d="M301.8,238 q2.1,-2.1 4.2,0 q2.1,-2.1 4.2,0" strokeWidth=".6" />
      </g>
      <g className="aa-day-glints">
        <path d="M372,308 h15 M349,322.5 h9 M367,322.5 h4" />
        <path d="M385,338 h19 M368,354 h10 M393,354 h4" />
        <path d="M344,371.5 h6 M357,371.5 h17 M375,409 h24" />
      </g>
      <Sailboat morning />
    </g>
  );
}

function Midday() {
  return (
    <g transform="translate(120,420) scale(1.1) translate(-120,-420)" color="#fff">
      <g className="aa-day-glints">
        <path d="M430,305 h9 M415,325 h17 M436,325 h4" />
        <path d="M423,346 h10 M440,346 h7 M357,321 h9" />
        <path d="M356,382 q6,-1 11,0 M322,426 q5,-1 8,0 M358,544 q12,-2 21,0" />
      </g>
      <Sailboat morning={false} />
    </g>
  );
}

function Afternoon() {
  return (
    <g transform="translate(512,640) scale(1.18) translate(-512,-640)" color="#ffe7bd">
      <g className="aa-day-glints">
        <path d="M319,306.5 h14 M313,315.5 h7 M331,315.5 h21" />
        <path d="M310,325 h22 M337,325 h5 M287,336 h19 M315,336 h11" />
        <path d="M324,348 h17 M302,360 h9 M322,360 h18 M310,388.5 h26" />
      </g>
      <g transform="translate(440,660) scale(.9)">
        <g className="aa-day-frame">
          <g className="aa-day-steamer">
            <path className="aa-day-wake" d="M-87,19 q16,1 38,-3 M-78,23 l14,-1" />
            <g className="aa-day-roll">
              <path d="M-48,0 L50,0 L42,12 L-44,12Z" fill="#193732" />
              <path d="M-48,0 L50,0 L49,3 L-47,3Z" fill="#b34f32" />
              <rect x="-26" y="-12" width="40" height="12" fill="#faf3e3" />
              <path
                d="M-22,-9 h4 v4 h-4Z M-14,-9 h4 v4 h-4Z M-6,-9 h4 v4 h-4Z M2,-9 h4 v4 h-4Z"
                fill="#ffd58a"
                stroke="#193732"
                strokeWidth=".5"
              />
              <rect x="-4" y="-28" width="7" height="16" fill="#b34f32" />
              <rect x="-4" y="-28" width="7" height="3" fill="#193732" />
              <path
                className="aa-day-steam"
                d="M-1,-30 c-8,-6 -2,-12 -12,-16 c-8,-3 -14,-2 -22,-8"
                stroke="#faf3e3"
                strokeWidth="4"
                fill="none"
                opacity=".5"
                strokeLinecap="round"
              />
              <rect x="22" y="-10" width="16" height="10" fill="#e3a33a" />
              <path d="M22,-10 l8,-5 l8,5Z" fill="#c78a2a" />
              <path d="M30,-15 V-10" stroke="#193732" strokeWidth=".6" />
            </g>
            <path
              d="M-70,14 q60,6 130,0"
              stroke="#ffe7bd"
              strokeWidth="1.6"
              fill="none"
              opacity=".6"
            />
          </g>
        </g>
      </g>
      <g transform="translate(440,566)">
        <g className="aa-day-lens">
          <path d="M0,0 V24" stroke="#30473f" strokeWidth=".7" />
          <path d="M-8,24 h16 v8 q-8,5 -16,0Z" fill="#e3a33a" />
          <path d="M-6,26 h12" stroke="#fff3c8" strokeWidth="1" />
          <path d="M0,24 v-3" stroke="#30473f" />
        </g>
      </g>
    </g>
  );
}

export function FirstLightDay({ step }: { readonly step: 2 | 3 | 4 }) {
  return (
    <svg className="aa-day" viewBox="0 0 512 820" aria-hidden="true">
      {step === 2 ? <Morning /> : step === 3 ? <Midday /> : <Afternoon />}
    </svg>
  );
}
