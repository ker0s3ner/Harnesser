// Claude's fox, drawn for Harnesser as vectors so its legs, tail, ears and eyes can each move.
// Three bodies (up on its feet, sitting, curled up) share one head; fox.css picks by data-pose.

const FUR = "#e2712f", SHADE = "#b9531f", CREAM = "#fbeedd", SOCK = "#4a2a22", INK = "#231512";

const eyes = (shut: boolean) => shut
  ? `<path d="M95 30q4 3.4 8 0" fill="none" stroke="${INK}" stroke-width="1.8" stroke-linecap="round"/>`
  : `<g class="fx-eye"><ellipse cx="99" cy="29.5" rx="2.5" ry="3" fill="${INK}"/><circle cx="100" cy="28.3" r=".9" fill="#fff"/></g>`;

const head = (shut = false) => `
  <g class="fx-ear far"><path d="M90 23 103 5l2 23z" fill="${SHADE}"/><path d="M101 9l2.6-3.6.9 10z" fill="${SOCK}"/></g>
  <path d="M77 36c0-10 6-17 15-17 6 0 11 3 15 9l9 6c2 2 1 5-2 5.4L101 42c-4 3-10 4.500-15 3-6-1.500-9-4.500-9-9z" fill="${FUR}"/>
  <path d="M80 39c6-4 14-2.500 20-1l15.500-.500c-1 1.800-3 2.400-5 2.700L101 42c-4 3-10 4.500-15 3-3-.800-5-3-6-6z" fill="${CREAM}"/>
  <g class="fx-ear near"><path d="M79 27 83 4l14 17z" fill="${FUR}"/><path d="M83.200 10 83 4l4 4.800z" fill="${SOCK}"/><path d="M83.500 22 85 11l7 10z" fill="${CREAM}"/></g>
  <ellipse cx="115.200" cy="35.600" rx="3" ry="2.600" fill="${INK}"/>
  <path d="M110 40q-3 2.500-7 1.400" fill="none" stroke="${INK}" stroke-width="1" stroke-linecap="round" opacity=".6"/>
  ${eyes(shut)}
  <path d="M96 25.500q3-1.800 6-.500" fill="none" stroke="${SOCK}" stroke-width="1" stroke-linecap="round" opacity=".55"/>`;

/** A leg hanging from its hip, dark below the knee. */
const leg = (x: number, cls: string, fill: string) => `<g class="fx-leg ${cls}" style="transform-origin:${x}px 53px">
  <path d="M${x - 5} 50c.500 9 3.500 13 3 23q0 3 3.500 3h3.500q2-.200 1-2l-2-1.500c0-9 4-15 4-23z" fill="${fill}"/>
  <path d="M${x - 2} 64q3 2 6.500 0c-1.500 3-2.500 6-2.500 8.500l2 1.500q1 1.800-1 2h-3.500q-3.500 0-3.500-3 .300-5 2-9z" fill="${SOCK}"/></g>`;

const tail = (d: string, tip: string, origin: string) =>
  `<g class="fx-tail" style="transform-origin:${origin}"><path d="${d}" fill="${FUR}"/><path d="${tip}" fill="${CREAM}"/></g>`;

const STAND = `<g class="fx-stand">
  ${tail("M40 45C30 40 16 26 6 32-1 39 3 55 16 59c10 3 21-2 27-9z", "M6 32c-7 7-3 23 10 27-4-6-4-12-1-17-4 1-7-1-9-10z", "40px 49px")}
  ${leg(47, "a far", SHADE)}${leg(79, "b far", SHADE)}
  <g class="fx-trunk"><path d="M34 47c1-10 15-13 29-11 12 1 27 1 27 12 0 10-12 13-25 12-9-1-19 2-26-3-4-3-5.500-6-5-10z" fill="${FUR}"/>
    <path d="M90 46c-1 11-12 15-23 13 8-3 13-9 13-17z" fill="${CREAM}"/></g>
  ${leg(41, "b near", FUR)}${leg(73, "a near", FUR)}
  <g class="fx-head">${head()}</g></g>`;

const SIT = `<g class="fx-sit">
  <g class="fx-trunk"><path d="M42 76c-12-6-9-25 4-32 7-4 13-7 17-13l17 4c6 11 3 26 0 41z" fill="${FUR}"/>
    <path d="M78 38c5 12 2 26-10 31-3-12-2-23 3-31z" fill="${CREAM}"/>
    <ellipse cx="48" cy="62" rx="15" ry="13.500" fill="${FUR}"/><path d="M40 56c6-6 16-5 21 2" fill="none" stroke="${SHADE}" stroke-width="1.400" stroke-linecap="round"/>
    <ellipse cx="58" cy="74" rx="8" ry="2.800" fill="${SOCK}"/></g>
  <path d="M70 52c0 8-1 16-1 21q0 3 3 3h4q2-.500 1-2l-2-1.500c1-7 3-13 2-20z" fill="${SHADE}"/>
  <path d="M71.500 66c0 3-1 5-2.500 7q0 3 3 3h4q2-.500 1-2l-2-1.500.500-6.500z" fill="${SOCK}"/>
  ${tail("M40 66C24 60 9 66 13 72c4 7 24 6 42 4 7-1 8-7 0-7-6 0-10 0-15-3z", "M55 76c7-1 8-7 0-7 3 2 3 5 0 7z M55 69c7 0 9 5 1 7l-9 .700c5-2 5-6 1-7.700z", "42px 70px")}
  <g class="fx-head"><g transform="translate(-17 -5)">${head()}</g></g></g>`;

const SLEEP = `<g class="fx-sleep"><g class="fx-trunk">
  <path d="M28 70c-4-16 12-27 34-26 20 1 33 11 31 23-1 8-14 9-32 9s-31 0-33-6z" fill="${FUR}"/>
  <path d="M46 50c10-5 26-3 33 6" fill="none" stroke="${SHADE}" stroke-width="1.600" stroke-linecap="round"/></g>
  <g transform="translate(-2 33) rotate(7 95 32)">${head(true)}</g>
  <path d="M33 58c-14 4-13 18 4 18h40c12 0 17-7 9-9-10-1-24 2-35-1-8-2-9-9-18-8z" fill="${SHADE}"/>
  <path d="M86 67c8 2 3 9-9 9h-6c10-1 13-5 15-9z" fill="${CREAM}"/></g>`;

/** The whole fox, 120 × 80, facing right with its feet on the bottom edge. */
export const FOX = `<svg class="fox" viewBox="0 0 120 80" aria-hidden="true">${STAND}${SIT}${SLEEP}</svg>`;
