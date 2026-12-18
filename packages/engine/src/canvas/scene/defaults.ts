// Defaults, lighting moods, sets and views a scene falls back to (nuoikenh#95).
import type {Mood, SceneSpec, View} from './types';

export const DEFAULTS = {
  fps: 30,
  character: {
    x: 450,
    skin: ['#6e3a22', '#a9643c', '#d99a62'] as [string, string, string],
    wrap: ['#b9ab8c', '#fbf3e0'] as [string, string],
    kilt: ['#cbbd9e', '#fff8e8'] as [string, string],
    belt: '#9c2f22',
    collar: ['#1f4e8c', '#e3a92c', '#2aa198', '#c0392b', '#e3a92c'],
    beard: true,
    hair: 'wrap' as 'wrap' | 'short',
    hairColor: '#1b1410',
  },
  background: {
    sky: ['#3b1d4a', '#c2484b', '#f59b4a', '#ffd18a'] as [string, string, string, string],
    sun: [820, 930] as [number, number],
    sand: ['#e6a865', '#c47a42'] as [string, string],
  },
  block: {x: 735},
  // No default sounds: an unset (or empty) ambience/impact renders silence. Cleared sound effects come with nuoikenh#35.
  audio: {} as NonNullable<SceneSpec['audio']>,
};

// Each mood is a matched lighting palette: glow, sun rays, dunes, pyramids,
// character rim light, dust and a full-scene color overlay. sky/sun/sand in the JSON can still override it.
export type Light = {
  glow: [string, string, string]; // 'r,g,b' from center outward
  glowA: [number, number];
  rays: string;
  raysA: number;
  disc: string;
  pyramid: string;
  pyramidLit: string;
  dunes: [string, string];
  rim: string;
  rimCloth: string;
  dust: string;
  tint?: string; // multiply overlay for the whole scene, used for night
  dustA?: number; // dust intensity (default 1)
};

export const MOODS: Record<Mood, {bg: typeof DEFAULTS.background; light: Light}> = {
  sunset: {
    bg: DEFAULTS.background,
    light: {
      glow: ['255,230,160', '255,170,80', '255,120,60'],
      glowA: [0.9, 0.35],
      rays: '255,200,120',
      raysA: 0.05,
      disc: '#fff2c8',
      pyramid: '120,60,60',
      pyramidLit: '255,190,120',
      dunes: ['#b8683f', '#d48a4f'],
      rim: 'rgba(255,200,130,0.75)',
      rimCloth: 'rgba(255,220,170,0.8)',
      dust: '255,214,160',
    },
  },
  dawn: {
    bg: {sky: ['#1d2b53', '#5b6fa8', '#f0a46b', '#ffe3b0'], sun: [800, 990], sand: ['#d9b07a', '#b08050']},
    light: {
      glow: ['255,236,200', '255,190,140', '255,150,120'],
      glowA: [0.8, 0.3],
      rays: '255,215,170',
      raysA: 0.04,
      disc: '#fff6e0',
      pyramid: '110,80,100',
      pyramidLit: '255,205,160',
      dunes: ['#a9785a', '#c99a6c'],
      rim: 'rgba(255,215,170,0.7)',
      rimCloth: 'rgba(255,230,200,0.75)',
      dust: '255,225,190',
    },
  },
  day: {
    bg: {sky: ['#2f6db5', '#5d9ad6', '#a3cdee', '#eaf4fb'], sun: [900, 330], sand: ['#e7c890', '#c9a36a']},
    light: {
      glow: ['255,250,235', '255,240,200', '255,230,180'],
      glowA: [0.55, 0.15],
      rays: '255,250,230',
      raysA: 0.02,
      disc: '#fffbea',
      pyramid: '150,120,90',
      pyramidLit: '255,240,210',
      dunes: ['#d9b77f', '#e6c88f'],
      rim: 'rgba(255,245,220,0.6)',
      rimCloth: 'rgba(255,250,235,0.6)',
      dust: '255,245,220',
      dustA: 0.3,
    },
  },
  night: {
    bg: {sky: ['#05081c', '#141d45', '#2c3a6e', '#5d6f9e'], sun: [800, 760], sand: ['#5a5870', '#34334a']},
    light: {
      glow: ['225,235,255', '150,170,230', '80,100,180'],
      glowA: [0.55, 0.18],
      rays: '180,200,255',
      raysA: 0.022,
      disc: '#eef2ff',
      pyramid: '25,30,60',
      pyramidLit: '150,170,230',
      dunes: ['#2c3450', '#3d4766'],
      rim: 'rgba(175,205,255,0.65)',
      rimCloth: 'rgba(195,215,255,0.6)',
      dust: '190,205,255',
      tint: 'rgba(70,85,170,0.35)',
    },
  },
};

export const PRESETS = ['giza', 'giza-wide', 'quarry', 'river', 'boat'];

export const VIEWS: View[] = ['front', 'side'];

export const hasBlock = (preset: string | undefined, spec: SceneSpec) => spec.block?.show ?? (preset === undefined || preset === 'giza' || preset === 'quarry');
