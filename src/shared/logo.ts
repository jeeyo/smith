/**
 * Smith's mascot: a pixel-art agent in a dark suit, sunglasses and a green tie. The one source
 * for the in-app logo, the favicon and the app icons (`npm run icons` regenerates the image
 * files from it).
 *
 * The grid divides evenly into the icon sizes from 64 to 1024. App icons are the full square:
 * the system cuts the corners, and puts an icon that brings its own shape into a frame.
 * Everywhere else the logo gets the corners of LOGO_RADIUS.
 */

export const LOGO_SIZE = 64;
export const LOGO_RADIUS = 14;

export const LOGO_PALETTE: Record<string, string> = {
  B: '#2F6B5E', // tile
  b: '#397A6B', // lighter disc behind the head
  K: '#1D2426', // suit
  k: '#13191B', // suit in shadow
  L: '#2C3639', // lapels
  l: '#46545A', // edges in the light
  H: '#2F2D2A', // hair
  h: '#57534B', // hair shine
  i: '#45413B', // strands
  j: '#1F1E1C', // hair in shadow
  S: '#F0CBB4', // skin
  Z: '#FBE0CF', // skin in the light
  s: '#DBA98D', // skin shade
  z: '#BD8568', // deep skin shade
  M: '#A96C5A', // mouth
  m: '#E2AE93', // nose and lip
  G: '#141718', // sunglasses
  g: '#7CC9A0', // green glint in the lenses
  q: '#C6F2DC', // its bright corner
  c: '#2B3A38', // reflection
  f: '#4A5557', // top of the frame
  W: '#FFFFFF', // shirt
  w: '#CBD8D3', // shirt in shadow
  v: '#93A8A2', // collar edge
  T: '#45D69B', // tie and pocket square (jade-400)
  t: '#2BA878', // tie in shadow
  u: '#1C7A59' // stripes of the tie
};

/** The tile colour, painted first under everything else. */
export const LOGO_BACKGROUND = 'B';

export const LOGO_PIXELS: string[] = [
  'BBBBBBBBBBBBBBBBBBBBBBBBBBBbbbbbbbbbbBBBBBBBBBBBBBBBBBBBBBBBBBBB',
  'BBBBBBBBBBBBBBBBBBBBBBBbbbbbbbbbbbbbbbbbbBBBBBBBBBBBBBBBBBBBBBBB',
  'BBBBBBBBBBBBBBBBBBBBBbbbbbbbbbbbbbbbbbbbbbbBBBBBBBBBBBBBBBBBBBBB',
  'BBBBBBBBBBBBBBBBBBBbbbbbbbbbbbbbbbbbbbbbbbbbbBBBBBBBBBBBBBBBBBBB',
  'BBBBBBBBBBBBBBBBBbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbBBBBBBBBBBBBBBBBB',
  'BBBBBBBBBBBBBBBBbbbbbHHHHHHHHHHHHHHHHHHHHHbbbbbbBBBBBBBBBBBBBBBB',
  'BBBBBBBBBBBBBBbbbbHHHHHHHHHHHHHHHHHHHHHHHHHjjjbbbbBBBBBBBBBBBBBB',
  'BBBBBBBBBBBBBbbbbHHHHHHHhhhhhhhHHHHHHHHHHHHjjjjbbbbBBBBBBBBBBBBB',
  'BBBBBBBBBBBBbbbHHHHHHhhhhhhhHHHHHHHHHHHHHHHHjjjjjbbbBBBBBBBBBBBB',
  'BBBBBBBBBBBbbbHHHHhhhhhhhHHHHHHHHHHHHHHHHHHHHjjjjjbbbBBBBBBBBBBB',
  'BBBBBBBBBBBbbHHHHHHhhhhHHHHHHHiiiiiiiiiiiiiHHHjjjjjbbBBBBBBBBBBB',
  'BBBBBBBBBBbbbHHHHHHHhHHHiiiiiiHHHHHHHHHHHHHHHHjjjjjbbbBBBBBBBBBB',
  'BBBBBBBBBbbbHHHHHHHHHiiiHHHHHHHHHHHHHHHHHHHHHHjjjjjjbbbBBBBBBBBB',
  'BBBBBBBBBbbbHHHHHHHHiHHHHHHHHHHiiiiiiiHHHHHHHHjjjjjjbbbBBBBBBBBB',
  'BBBBBBBBbbbbHHHHHHiimmmmmmmmmiiHHHHHHHiiiiiiHHjjjjjjbbbbBBBBBBBB',
  'BBBBBBBBbbbHHHHHHmmmSSSSSSSSSmmmmmmmHHHHHmmmmmmjjjjjjbbbBBBBBBBB',
  'BBBBBBBbbbbHHHHHmSSSSSSSSSSSSSSSSSSSmmmmmSSSSssmjjjjjbbbbBBBBBBB',
  'BBBBBBBbbbbbHHHHSSSSZZZZZZZZZZZZZSSSSSSSSSSSSssssjjjbbbbbBBBBBBB',
  'BBBBBBbbbbbbHHHSSSSSSZZZZZZZZZZZSSSSSSSSSSSSSssssjjjbbbbbbBBBBBB',
  'BBBBBBbbbbbbHHHSSSSSSZZZZZZZZZZZSSSSSSSSSSSSSssssjjjbbbbbbBBBBBB',
  'BBBBBBbbbbbbHHHSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSssssjjjbbbbbbBBBBBB',
  'BBBBBBbbbbbbHHHSSSSHHHHHHHHHSSSSSSSSjjjjjjjjjssssjjjbbbbbbBBBBBB',
  'BBBBBbbbbbbbHHHSSSSHHHHHHHHHSSSSSSSSjjjjjjjjjssssjjjbbbbbbbBBBBB',
  'BBBBBbbbbbbbHHHSSSSSSSSSSSSSSSSSSSSSSSSSSSSSSssssjjjbbbbbbbBBBBB',
  'BBBBBbbbbbbbHHHGGGffffffffffffGGGGGfffffffffffGGGGjjbbbbbbbBBBBB',
  'BBBBBbbbbbbbbbGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGbbbbbbbbbBBBBB',
  'BBBBBbbbbbbbbbbSSGGGGGGccccGGGGGGGGGGGGGccccGGGssbbbbbbbbbbBBBBB',
  'BBBBBbbbbbbbbssSSGGGGGccccGGGGGGGGGGGGGccccGGGGsszzbbbbbbbbBBBBB',
  'BBBBBbbbbbbbbssSSGGGqqgccGGGGGGSSGGGGqqgccGGGGGsszzbbbbbbbbBBBBB',
  'BBBBBbbbbbbbbssSSGGGqggcGGGGGGGSSGGGGqggcGGGGGGsszzbbbbbbbbBBBBB',
  'BBBBBbbbbbbbbssSSSGcggcGGGGGGGSSSSGGcggcGGGGGGssszzbbbbbbbbBBBBB',
  'BBBBBbbbbbbbbssSSSccccGGGGGGGSSZSSSccccGGGGGGGssszzbbbbbbbbBBBBB',
  'BBBBBBbbbbbbbssSSSSccGGGGGGGSSSZSSmSccGGGGGGGsssszzbbbbbbbBBBBBB',
  'BBBBBBbbbbbbbssSSZZSSSSSSSSSSSSZSSmSSSSSSSSSSsssszzbbbbbbbBBBBBB',
  'BBBBBBbbbbbbbssSSSZZssssssssSSSZSSmSSzzzzzzzzsssszbbbbbbbbBBBBBB',
  'BBBBBBbbbbbbbbsSSSZZZZZZSSSSSSSZSSmSSSSSSSSSSsssszbbbbbbbbBBBBBB',
  'BBBBBBBbbbbbbbbSSSZZZZZZSSSSSmmmmmsSSSSSSSSSsssssbbbbbbbbBBBBBBB',
  'BBBBBBBbbbbbbbbbSSZZZZZZSSSSSSssssSSSSSSSSSSssssbbbbbbbbbBBBBBBB',
  'BBBBBBBBbbbbbbbbSSSZZZZZSSSSSSSSSSSSSSSSSSSSssssbbbbbbbbBBBBBBBB',
  'BBBBBBBBbbbbbbbbbSSSZZSSSSSSSSSSSSSSSSSSSSSssssbbbbbbbbbBBBBBBBB',
  'BBBBBBBBBbbbbbbbbSSSSSSSSsMMMMMMMMMMMMsSSSssssbbbbbbbbbBBBBBBBBB',
  'BBBBBBBBBbbbbbbbbbSSSSSSSSSSmmmmmmmmSSSSSsssssbbbbbbbbbBBBBBBBBB',
  'BBBBBBBBBBbbbbbbbbbSSSSSSSSSSSSSSSSSSSSSsssssbbbbbbbbbBBBBBBBBBB',
  'BBBBBBBBBBBbbbbbbbbbSSSSSSSSSssssssSSSSsssssbbbbbbbbbBBBBBBBBBBB',
  'BBBBBBBBBBBbbbbbbbbbbbSSSSSSSSSSSSSSSSssssbbbbbbbbbbbBBBBBBBBBBB',
  'BBBBBBBBBBBBbbbbbbbbbbbbSSSSSSSSSSssssssbbbbbbbbbbbbBBBBBBBBBBBB',
  'BBBBBBBBBBBBBbbbbbbbbbbWzSSSSsssssssssszwbbbbbbbbbbBBBBBBBBBBBBB',
  'BBBBBBBBBBBBBBbbbbbblllWWWzzzzzzzzzzzzwwwLLLLLbbbbBBBBBBBBBBBBBB',
  'BBBBBBBBBBBBBBBBllllLLWWWWWWWWWWwwwwwwwwwwKKkkLLLBBBBBBBBBBBBBBB',
  'BBBBBBBBBBBBllllKKKLLLlWWWWWWWWWwwwwwwwwwLKKKkkkkLLLBBBBBBBBBBBB',
  'BBBBBBBBBlllKKKKKLLLLLLWWWWWWWWwvwwwwwwwwKKKKKKkkkkkLLLBBBBBBBBB',
  'BBBBBBlllKKKKKKKLLLLLLLlWWWWWWwTtvwwwwwwLKKKKKKKkkkkkkkLLLBBBBBB',
  'BBBBllKKKKKKKKKKKLLLLLLlWWWWWwTTttvwwwwwLKKKKKKkkkkkkkkkkkLLBBBB',
  'BBBlKKKKKKKKKKKKKLLLLLLLKWWWwWTTttwvwwwLKKKKKKkkkkkkkkkkkkkkLBBB',
  'BBlKKKKKKKKKKKKKKKLLLLLLlWWwWWuuuuwwvwwLKKKKKKkkkkkkkkkkkkkkkLBB',
  'BlKKKKKKKKKKKKKKLkkLLLLLlWWWWWTTttwwwwwLKKKKKkkkkkkkkkkkkkkkkkLB',
  'lKKKKKKKKKKKKKKkkLLLLLLLLlWWWWTTttwwwwLKKKKKKKTkkkkTkkkkkkkkkkkL',
  'KKKKKKKKKKKKKKKkLLLLLLLLLlWWWWTTttwwwwLKKKKKKKtTttTtkkkkkkkkkkkk',
  'KKKKKKKKKKkKKKKKkLLLLLLLLlWWWTTTtuwwwwLKKKKKKKttttttkkKkkkkkkkkk',
  'KKKKKKKKKKkKKKKKkLLLLLLLLLlWWTTTuttwwLKKKKKKKLLLLLLLLkKkkkkkkkkk',
  'KKKKKKKKKKkKKKKKKkLLLLLLLLlWWTTutttwwLKKKKKKKKkkkkkkkkKkkkkkkkkk',
  'KKKKKKKKKKKkKKKKKKkLLLLLLLlLWTuTttuwKLKKKKKKKKkkkkkkkKkkkkkkkkkk',
  'KKKKKKKKKKKkKKKKKKkLLLLLLLLlWuTTtutwLKKKKKKKKkkkkkkkkKkkkkkkkkkk',
  'KKKKKKKKKKKkKKKKKKKkLLLLLLLlTTTTuttwLKKKKKKKkkkkkkkkkKkkkkkkkkkk'
];

export interface LogoLayer {
  /** The pixel symbol this layer draws; unique, unlike colours, which two symbols may share. */
  symbol: string;
  color: string;
  /** SVG path data: every pixel of this colour, as one shape. */
  d: string;
}

/**
 * The logo as one path per colour, in paint order.
 *
 * Drawing every pixel as its own rect leaves hairline seams when the logo is scaled by a
 * non-integer factor, which is the normal case on phones (device pixel ratios of 2.625, 3 and
 * so on): each rect is anti-aliased on its own, and the edges between neighbours never add up
 * to full coverage. Here, all pixels of one colour form a single path, so the rasteriser fills
 * them as one shape with no interior edges. The tile is painted first as one solid shape under
 * everything, and the other colours overlap their right and bottom neighbours by a hair, so no
 * gap can open between two colours either.
 */
export function logoLayers(
  pixels: string[] = LOGO_PIXELS,
  palette: Record<string, string> = LOGO_PALETTE,
  background: string = LOGO_BACKGROUND,
  overlap: number = 0.04
): LogoLayer[] {
  const parts = new Map<string, string[]>();
  const add = (ch: string, x: number, y: number, w: number, grow: number) => {
    if (!parts.has(ch)) parts.set(ch, []);
    parts.get(ch)!.push(`M${x} ${y}h${+(w + grow).toFixed(3)}v${+(1 + grow).toFixed(3)}h${-(w + grow).toFixed(3)}z`);
  };

  pixels.forEach((row, y) => {
    // The tile: every non-transparent pixel, so nothing above it can reveal the page behind.
    let x = 0;
    while (x < row.length) {
      if (row[x] === '.') {
        x++;
        continue;
      }
      let end = x + 1;
      while (end < row.length && row[end] !== '.') end++;
      add(background, x, y, end - x, 0);
      x = end;
    }
    // Everything else, one horizontal run at a time.
    x = 0;
    while (x < row.length) {
      const ch = row[x];
      let end = x + 1;
      while (end < row.length && row[end] === ch) end++;
      if (ch !== '.' && ch !== background && palette[ch]) {
        const touchesEdge = end === row.length || y === pixels.length - 1;
        add(ch, x, y, end - x, touchesEdge ? 0 : overlap);
      }
      x = end;
    }
  });

  const order = [background, ...Object.keys(palette).filter(ch => ch !== background)];
  return order.filter(ch => parts.has(ch)).map(ch => ({ symbol: ch, color: palette[ch], d: parts.get(ch)!.join('') }));
}

export function logoSvg(sizePx: number = 256): string {
  const paths = logoLayers()
    .map(layer => `<path fill="${layer.color}" d="${layer.d}"/>`)
    .join('');
  const corners = `<clipPath id="c"><rect width="${LOGO_SIZE}" height="${LOGO_SIZE}" rx="${LOGO_RADIUS}"/></clipPath>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${sizePx}" height="${sizePx}" viewBox="0 0 ${LOGO_SIZE} ${LOGO_SIZE}">${corners}<g clip-path="url(#c)">${paths}</g></svg>\n`;
}
