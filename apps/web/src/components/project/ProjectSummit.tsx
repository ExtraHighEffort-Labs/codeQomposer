import { memo, useId } from "react";
import { landscapeGeometry } from "../sidebar/landscapeGeometry";

export const ProjectSummit = memo(function ProjectSummit({ project }: { project: string }) {
  const id = useId();
  const { hue, sun, next, ridge } = landscapeGeometry(project);
  const ink = (lightness: number) =>
    `color-mix(in oklab, hsl(${hue} 25% ${lightness}%) var(--landscape-ink), var(--index-shadow))`;
  const peak = () => 120 + Math.round(next() * 43);
  const far = ridge(
    [130, 142, peak(), 133, 170, peak(), 137, peak(), 180, 138, 130, 154, peak(), 124, 142],
    1.6,
  );
  const hills = ridge([172, 185, 150, 193, 206, 231, 202, 179, 155, 136, 121], 1, 5, 900);
  const woods = ridge([180, 176, 194, 202, 228, 258, 275, 297], 0.8, 9, 900);
  const near = ridge([302, 310, 292, 296, 271, 249, 211, 192, 178, 134, 116], 0.9, 12, 900);
  const fir = "#" + id + "fir";
  const car = "#" + id + "car";
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 900 272" className="cq-summit">
      <defs>
        <linearGradient id={id + "sky"} x2="0" y2="1">
          <stop stopColor="var(--card)" />
          <stop offset=".56" stopColor="var(--index-horizon)" />
          <stop offset="1" stopColor={ink(58)} />
        </linearGradient>
        <path
          id={id + "fir"}
          d="M0 0L-3 14-1 13-7 26-4 25-10 39-5 37-14 54-8 52-17 70-11 67-19 84-3 80-2 98H2L3 80 19 84 11 67 17 70 8 52 14 54 5 37 10 39 4 25 7 26 1 13 3 14Z"
        />
        <g id={id + "car"}>
          <path d="M-5 2L6 -2M0 0V10L-8 16V21" stroke={ink(12)} strokeWidth="2.2" fill="none" />
          <path
            d="M-16 19H15L20 25V40L15 45H-15L-20 41V25Z"
            fill="var(--summit-car)"
            stroke={ink(15)}
            strokeWidth="1.7"
          />
          <path
            d="M-18 26H-10V37H-18ZM-8 26H-1V37H-8ZM1 26H8V37H1ZM10 26H17L19 29V37H10Z"
            fill={ink(14)}
          />
          <path d="M-18 23H12M-18 39H11" stroke="var(--index-glint)" opacity=".8" />
          <path d="M11 20L16 20 20 25V40L15 45H11Z" fill={ink(22)} opacity=".25" />
        </g>
      </defs>
      <rect width="900" height="272" fill={`url(#${id}sky)`} />
      <path
        className="cq-stars"
        d="M280 56h.1M316 21h.1M352 57h.1M399 84h.1M430 32h.1M502 74h.1M576 27h.1M620 49h.1M679 39h.1M733 27h.1M794 42h.1M833 27h.1M868 52h.1"
        stroke="var(--index-sun)"
        strokeWidth="2.3"
        strokeLinecap="round"
      />
      <circle cx={312 + sun * 0.57} cy="104" r="41" fill="var(--index-sun)" />
      <path
        fill="var(--index-cloud)"
        opacity=".84"
        d="M177 101Q230 96 283 97Q313 79 346 94L415 100ZM310 127L419 119Q450 104 486 117L540 124ZM626 86L688 83Q716 72 743 82L825 86Z"
      />
      <path
        transform="translate(0 12)"
        d="M242 61q7 -1 12 4 4 -7 14 -9M268 44q7 -1 10 4 4 -5 11 -6M282 76q5 -1 8 2 2 -4 8 -5"
        stroke={ink(16)}
        fill="none"
        strokeLinecap="round"
        strokeWidth="1.6"
      />
      <path transform="scale(3 1)" fill={ink(68)} opacity=".56" d={far} />
      <g>
        <path
          fill={ink(67)}
          d="M337 186L419 142 449 118 466 126 493 95 504 90 521 64 534 76 548 66 579 99 602 113 626 137 649 119 719 162 753 233H326Z"
        />
        <path
          fill={ink(52)}
          d="M521 64L544 116 550 106 576 142 566 117 601 157 626 137 602 113 579 99 548 66 534 76ZM493 95L456 148 467 122ZM649 119L657 141 677 155 681 146Z"
        />
        <path
          fill="var(--index-glint)"
          opacity=".92"
          d="M463 138L493 95 504 90 521 64 534 76 548 66 579 99 602 113 625 137 573 108 558 91 562 104 539 88 531 91 524 77 515 106 513 91 492 123 500 101ZM417 145L449 118 466 126 450 124 444 135 443 129ZM626 137L649 119 685 142 650 126 644 137 640 133Z"
        />
        <path
          fill={ink(43)}
          opacity=".68"
          d="M434 208L478 153 501 143 515 127 531 134 546 132 571 156 580 149 605 159 651 190 602 231Z"
        />
      </g>
      <path fill={ink(48)} d={hills} />
      <path fill={ink(35)} d={woods} />
      <path fill={ink(28)} d={near} />
      <g fill={ink(19)}>
        <path d="M477 274L553 254 607 233 674 215 711 180 741 171 766 142 835 141 900 126V272Z" />
        <use href={fir} transform="translate(712 129) scale(.64)" />
        <use href={fir} transform="translate(694 158) scale(.56)" />
        <use href={fir} transform="translate(750 107) scale(.64)" />
      </g>
      <g fill={ink(13)} stroke={ink(13)}>
        <path d="M42 265Q414 237 794 100M42 270Q414 242 794 105" fill="none" strokeWidth="1.35" />
        <path d="M760 113V97L785 82 829 85 856 105V147H761Z" />
        <path d="M760 101L785 86 808 104V143H760Z" fill="var(--summit-wall)" stroke="none" />
        <path d="M753 103L785 81 813 103H807L785 88 760 104Z" />
        <path d="M765 108H786V143H765ZM814 99V67H815V99Z" />
        <path
          fill="var(--index-sun)"
          stroke="none"
          d="M791 109H801V118H791ZM815 108H824V117H815ZM827 108H836V117H827ZM785 94V100H780V94Z"
        />
      </g>
      <use href={car} transform="translate(484 194) scale(.79)" />
      <use href={car} transform="translate(636 154) scale(1.13)" />
      <g fill={ink(13)}>
        <path d="M539 272L652 240 693 226 727 187 762 140 845 140 902 106V272Z" />
        {[
          [871, 38, 1.78],
          [840, 71, 1.27],
          [891, 85, 1.42],
          [808, 117, 0.99],
          [739, 139, 0.72],
          [721, 168, 0.55],
          [676, 195, 0.69],
          [655, 211, 0.48],
          [617, 239, 0.34],
          [302, 220, 0.84],
          [263, 202, 0.94],
          [348, 246, 0.5],
        ].map(([x, y, k]) => (
          <use key={x} href={fir} transform={`translate(${x} ${y}) scale(${k})`} />
        ))}
      </g>
    </svg>
  );
});
