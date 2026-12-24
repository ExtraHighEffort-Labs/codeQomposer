import type { ThemeCardPreviewColors } from "./ThemePreviewCircles";

const WIDTH = 76;
const HEIGHT = 44;

/** A small window drawn only in the theme's own colors. */
function ThemeWindow({ colors }: { colors: ThemeCardPreviewColors }) {
  return (
    <>
      <rect width={WIDTH} height={HEIGHT} fill={colors.canvas} />
      <rect width={19} height={HEIGHT} fill={colors.sidebar} />
      <rect x={19} width={0.75} height={HEIGHT} fill={colors.border} />
      <rect x={4} y={7} width={11} height={2} rx={1} fill={colors.text} opacity={0.75} />
      <rect x={4} y={13} width={8} height={2} rx={1} fill={colors.text} opacity={0.35} />
      <rect x={4} y={18} width={10} height={2} rx={1} fill={colors.text} opacity={0.35} />

      <rect x={50} y={5} width={20} height={6} rx={3} fill={colors.messageSurface} />
      <rect x={26} y={15} width={30} height={2} rx={1} fill={colors.text} opacity={0.75} />
      <rect x={26} y={20} width={16} height={2} rx={1} fill={colors.text} opacity={0.35} />
      <rect x={44} y={20} width={10} height={2} rx={1} fill={colors.accent} />

      <rect
        x={25.5}
        y={28.5}
        width={45}
        height={10}
        rx={3.5}
        fill={colors.surface}
        stroke={colors.border}
        strokeWidth={1}
      />
      <rect x={29.5} y={32.5} width={14} height={2} rx={1} fill={colors.text} opacity={0.35} />
      <circle cx={65.5} cy={33.5} r={3} fill={colors.messageAction} />
    </>
  );
}

/** One palette, or the light one beside the dark one. */
export function ThemeWireframe({
  colors,
  beside,
}: {
  colors: ThemeCardPreviewColors;
  beside?: ThemeCardPreviewColors;
}) {
  const half = WIDTH / 2;
  return (
    <span aria-hidden className="mh-set-appearance-mini">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="xMidYMid slice">
        {beside ? (
          <>
            <svg width={half} height={HEIGHT} viewBox={`0 0 ${half} ${HEIGHT}`}>
              <ThemeWindow colors={colors} />
            </svg>
            <svg x={half} width={half} height={HEIGHT} viewBox={`${half} 0 ${half} ${HEIGHT}`}>
              <ThemeWindow colors={beside} />
            </svg>
          </>
        ) : (
          <ThemeWindow colors={colors} />
        )}
      </svg>
    </span>
  );
}
