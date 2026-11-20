// 5x7 vector pixel font. Drawn as filled rects so the game has zero font
// dependency (works in the AIUI canvas, in pureimage-free previews, anywhere).

const GLYPHS = {
  '0': '01110/10001/10011/10101/11001/10001/01110',
  '1': '00100/01100/00100/00100/00100/00100/01110',
  '2': '01110/10001/00001/00010/00100/01000/11111',
  '3': '11111/00010/00100/00010/00001/10001/01110',
  '4': '00010/00110/01010/10010/11111/00010/00010',
  '5': '11111/10000/11110/00001/00001/10001/01110',
  '6': '00110/01000/10000/11110/10001/10001/01110',
  '7': '11111/00001/00010/00100/01000/01000/01000',
  '8': '01110/10001/10001/01110/10001/10001/01110',
  '9': '01110/10001/10001/01111/00001/00010/01100',
  'A': '01110/10001/10001/11111/10001/10001/10001',
  'B': '11110/10001/10001/11110/10001/10001/11110',
  'C': '01110/10001/10000/10000/10000/10001/01110',
  'D': '11100/10010/10001/10001/10001/10010/11100',
  'E': '11111/10000/10000/11110/10000/10000/11111',
  'F': '11111/10000/10000/11110/10000/10000/10000',
  'G': '01110/10001/10000/10111/10001/10001/01111',
  'H': '10001/10001/10001/11111/10001/10001/10001',
  'I': '01110/00100/00100/00100/00100/00100/01110',
  'J': '00111/00010/00010/00010/00010/10010/01100',
  'K': '10001/10010/10100/11000/10100/10010/10001',
  'L': '10000/10000/10000/10000/10000/10000/11111',
  'M': '10001/11011/10101/10101/10001/10001/10001',
  'N': '10001/11001/10101/10011/10001/10001/10001',
  'O': '01110/10001/10001/10001/10001/10001/01110',
  'P': '11110/10001/10001/11110/10000/10000/10000',
  'Q': '01110/10001/10001/10001/10101/10010/01101',
  'R': '11110/10001/10001/11110/10100/10010/10001',
  'S': '01111/10000/10000/01110/00001/00001/11110',
  'T': '11111/00100/00100/00100/00100/00100/00100',
  'U': '10001/10001/10001/10001/10001/10001/01110',
  'V': '10001/10001/10001/10001/10001/01010/00100',
  'W': '10001/10001/10001/10101/10101/11011/10001',
  'X': '10001/10001/01010/00100/01010/10001/10001',
  'Y': '10001/10001/01010/00100/00100/00100/00100',
  'Z': '11111/00001/00010/00100/01000/10000/11111',
  'x': '00000/00000/10001/01010/00100/01010/10001',
  ':': '00000/00100/00100/00000/00100/00100/00000',
  '-': '00000/00000/00000/11111/00000/00000/00000',
  '+': '00000/00100/00100/11111/00100/00100/00000',
  '/': '00001/00010/00010/00100/01000/01000/10000',
  ' ': '00000/00000/00000/00000/00000/00000/00000',
  '.': '00000/00000/00000/00000/00000/01100/01100',
};

const ROWS = 7;
const COLS = 5;
const cache = new Map();

function glyph(ch) {
  const raw = GLYPHS[ch] ?? GLYPHS[ch.toUpperCase()] ?? GLYPHS[' '];
  if (!cache.has(ch)) cache.set(ch, raw.split('/'));
  return cache.get(ch);
}

export function pixelTextWidth(text, scale = 1) {
  return Math.max(0, String(text).length * (COLS + 1) - 1) * scale;
}

/** Draw pixel text with its top-left at (x, y). `scale` is the pixel size. */
// Each glyph is cached as horizontal runs [col, row, length], so a digit
// costs a handful of fillRect calls instead of one per pixel.
const RUNS = new Map();
function glyphRuns(ch) {
  let runs = RUNS.get(ch);
  if (runs) return runs;
  runs = [];
  const rows = glyph(ch);
  for (let r = 0; r < ROWS; r += 1) {
    const row = rows[r] || '';
    let c = 0;
    while (c < COLS) {
      if (row[c] !== '1') { c += 1; continue; }
      const start = c;
      while (c < COLS && row[c] === '1') c += 1;
      runs.push([start, r, c - start]);
    }
  }
  RUNS.set(ch, runs);
  return runs;
}

export function drawPixelText(ctx, text, x, y, scale, color, alpha = 1) {
  const s = Math.max(1, Math.floor(scale));
  const prevAlpha = ctx.globalAlpha;
  ctx.globalAlpha = prevAlpha * alpha;
  ctx.fillStyle = color;
  const chars = String(text);
  for (let i = 0; i < chars.length; i += 1) {
    const runs = glyphRuns(chars[i]);
    const ox = x + i * (COLS + 1) * s;
    for (let k = 0; k < runs.length; k += 1) {
      const run = runs[k];
      ctx.fillRect(ox + run[0] * s, y + run[1] * s, run[2] * s, s);
    }
  }
  ctx.globalAlpha = prevAlpha;
}
export function drawPixelTextCentered(ctx, text, cx, y, scale, color, alpha = 1) {
  const w = pixelTextWidth(text, scale);
  drawPixelText(ctx, text, Math.round(cx - w / 2), y, scale, color, alpha);
  return w;
}
