import { Platform } from 'react-native';

/**
 * The studio's palette, transcribed from apps/web/app/globals.css.
 *
 * Indigo is the dye of West African and Tuareg textiles, brass the hardware of
 * drum hoops and cymbals, teal the glaze of Moroccan zellige. Teal is spent
 * only on the "generated now" badge here, the way the web app spends it only on
 * downbeats: a colour that means something rather than decorates.
 *
 * The three webfonts are NOT carried across. Archivo, Public Sans and JetBrains
 * Mono reach the browser from Google Fonts; bundling them for a phone means
 * shipping the files and loading them at startup, and this app is the core loop
 * rather than a second copy of the studio. What survives is the palette and the
 * typographic hierarchy — heavy tight headings, uppercase tracked-out micro
 * labels, a monospace face for anything numeric — which is most of the
 * identity. The faces are the platform's.
 */
export const color = {
  indigo950: '#0b0f1c',
  indigo900: '#121829',
  indigo800: '#1b2440',
  indigo700: '#27335a',

  brass: '#d9a441',
  brassDim: '#a67a2e',
  teal: '#2f9c8f',

  bone: '#ece7dd',
  boneDim: '#9a978f',

  danger: '#c9553d',
} as const;

/** Bone at reduced strength. React Native has no color-mix(), so these are the
 *  two blends globals.css uses, resolved against --indigo-950 by hand. */
export const boneSoft = '#c4c0b8';
export const boneFaint = '#b0ada6';

/** Utility face for anything numeric — bpm, seeds, dates. Rhythm data is data,
 *  and it should look like it. */
export const fontData = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'ui-monospace, SFMono-Regular, Menlo, monospace',
});

export const radius = 2;
