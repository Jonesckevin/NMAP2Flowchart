/**
 * Colours that belong to a node rather than the theme: the background a user picked
 * for a card, and the ink that stays readable on it. Both the canvas and every
 * exporter read this, so a blue card is blue in the picture that gets printed too.
 */

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** A colour the document may carry, or `undefined` for “the design's own surface”. */
export function isFillColor(value: unknown): value is string {
  return typeof value === 'string' && HEX.test(value.trim());
}

/** `#abc` → `#aabbcc`, so luminance maths always sees six digits. */
function expand(hex: string): string {
  const value = hex.trim().replace('#', '');
  return value.length === 3
    ? value
        .split('')
        .map((char) => char + char)
        .join('')
    : value;
}

/** Relative luminance, 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const full = expand(hex);
  const channel = (at: number) => {
    const value = Number.parseInt(full.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

export const INK_ON_LIGHT = '#101820';
export const INK_ON_DARK = '#f6f9fc';

/** WCAG contrast between two luminances. */
function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const LIGHT_INK_LUMINANCE = luminance(INK_ON_LIGHT);
const DARK_INK_LUMINANCE = luminance(INK_ON_DARK);

/**
 * The text colour for a filled node: whichever of the two inks stands out more on
 * that fill. Comparing the two contrasts rather than a fixed brightness threshold is
 * what keeps a mid blue (where dark text wins) and a navy (where white does) both
 * readable instead of splitting them at an arbitrary line.
 */
export function inkOn(fill: string): string {
  const value = luminance(fill);
  return contrast(value, LIGHT_INK_LUMINANCE) >= contrast(value, DARK_INK_LUMINANCE)
    ? INK_ON_LIGHT
    : INK_ON_DARK;
}

/**
 * Keep a label's colour meaning while moving its ink just far enough toward a
 * contrasting foreground to meet the target on its background.
 */
export function readableColor(color: string, background: string, minimum = 4.5): string {
  const backgroundLuminance = luminance(background);
  if (contrast(luminance(color), backgroundLuminance) >= minimum) return color;

  const candidates = [INK_ON_LIGHT, INK_ON_DARK]
    .filter((ink) => contrast(luminance(ink), backgroundLuminance) >= minimum)
    .map((ink) => {
      let low = 0;
      let high = 1;
      for (let step = 0; step < 16; step += 1) {
        const amount = (low + high) / 2;
        if (contrast(luminance(mixHex(color, ink, amount)), backgroundLuminance) >= minimum) high = amount;
        else low = amount;
      }
      return { amount: high, color: mixHex(color, ink, high) };
    })
    .sort((a, b) => a.amount - b.amount);

  return candidates[0]?.color ?? inkOn(background);
}

/**
 * The fill a *section* frame paints with: the colour at a fraction, so the cards and
 * nested frames inside it stay readable and the canvas grid still shows through.
 */
export function frameFill(fill: string, alpha = 0.22): string {
  const full = expand(fill);
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * A wash of the colour toward another, as a solid hex. draw.io's cell style takes no
 * alpha, so a frame there gets the same pale tint the canvas and the SVG draw.
 */
export function mixHex(from: string, to: string, amount: number): string {
  const a = expand(from);
  const b = expand(to);
  const mix = (at: number) => {
    const x = Number.parseInt(a.slice(at, at + 2), 16);
    const y = Number.parseInt(b.slice(at, at + 2), 16);
    return Math.round(x + (y - x) * amount)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${mix(0)}${mix(2)}${mix(4)}`;
}

/** How far a colour may be faded, and the step the slider takes. */
export const ALPHA_MIN = 0.1;
export const ALPHA_MAX = 1;
export const ALPHA_STEP = 0.05;

/**
 * A faded fill still reads as the surface it lies on, so above this point the colour
 * owns the card's text; below it the theme's own ink is the readable choice.
 */
export const INK_ALPHA = 0.72;

/** A stored alpha, clamped to the range the control offers; absent means "solid". */
export function clampAlpha(value: unknown): number | undefined {
  const size = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(size)) return undefined;
  const clamped = Math.min(ALPHA_MAX, Math.max(ALPHA_MIN, size));
  const rounded = Math.round(clamped * 100) / 100;
  return rounded === ALPHA_MAX ? undefined : rounded;
}

/** `undefined` reads as fully opaque, which is what a colour without an alpha is. */
export function alphaOf(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(ALPHA_MAX, Math.max(ALPHA_MIN, value))
    : ALPHA_MAX;
}

/** `#4b9fff` + 0.6 → `rgba(75, 159, 255, 0.6)`; no alpha returns the hex unchanged. */
export function colorWithAlpha(color: string, alpha: number | undefined): string {
  if (alpha === undefined || alpha >= ALPHA_MAX) return color;
  return frameFill(color, alphaOf(alpha));
}

/** Whether the fill is solid enough to decide the card's ink (see `INK_ALPHA`). */
export function takesInk(alpha: number | undefined): boolean {
  return alphaOf(alpha) >= INK_ALPHA;
}
