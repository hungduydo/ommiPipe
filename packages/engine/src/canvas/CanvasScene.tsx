// Engine that builds a 2D Canvas character video from a JSON file (SceneSpec).
// Skeleton follows standard 2D rigging: root at the hips, FK for arms/spine, IK for legs and the hand-on-hip arm.
// Each frame is redrawn from scratch; everything is a function of the frame number, so renders are always deterministic.
import React, {useLayoutEffect, useMemo, useRef} from 'react';
import {AbsoluteFill, Audio, CalculateMetadataFunction, Sequence, spring, staticFile, useCurrentFrame} from 'remotion';
import {fontFamily} from './font';
import {clamp01, smooth} from './core/easing';
import {rng} from './core/rng';
import {lerp, v} from './core/vec';
import {drawBlock} from './draw/block';
import {drawCharacter} from './draw/character/index';
import {drawDust, drawImpact, drawVignette} from './draw/effects';
import {INK} from './draw/palette';
import {GROUND, H, TURN, W} from './scene/constants';
import {createSceneContext, useActor, useEnv} from './scene/context';
import type {Env, SceneContext} from './scene/context';
import {DEFAULTS} from './scene/defaults';
import {captionAt, envAt, hitsBefore, impactAt, impactFrames, itemAt, travelAt, viewAt} from './scene/timeline';
import type {CharacterProfile, MotionClip, SceneSpec, SetProfile} from './scene/types';
import {checkRequirements, validateSpec} from './scene/validate';

// The engine's public names, as before the split (nuoikenh#95): import them from here.
export type {Action, Actor, Cam, CharacterProfile, Gesture, Look, Look2, MotionClip, Mood, NarrationLine, Preset, Prop, SceneSpec, SetProfile, Shot, TimelineItem, View} from './scene/types';
export type {PoseField, PoseKey} from './core/pose';
export type {SceneContext} from './scene/context';
export {createSceneContext} from './scene/context';
export {validateSpec} from './scene/validate';

/* ------------------------------ background ------------------------------ */

const drawSky = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  const sky = ctx.createLinearGradient(0, 0, 0, 1100);
  sky.addColorStop(0, S.bg.sky[0]);
  sky.addColorStop(0.45, S.bg.sky[1]);
  sky.addColorStop(0.8, S.bg.sky[2]);
  sky.addColorStop(1, S.bg.sky[3]);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);
  // sun and glow
  const sun = v(S.bg.sun[0], S.bg.sun[1]);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const glow = ctx.createRadialGradient(sun.x, sun.y, 20, sun.x, sun.y, 620);
  glow.addColorStop(0, `rgba(${S.light.glow[0]},${S.light.glowA[0]})`);
  glow.addColorStop(0.25, `rgba(${S.light.glow[1]},${S.light.glowA[1]})`);
  glow.addColorStop(1, `rgba(${S.light.glow[2]},0)`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);
  // sun rays
  for (let i = 0; i < 9; i++) {
    const a = -Math.PI + (i / 8) * Math.PI * 0.95 + Math.sin(f / 90 + i) * 0.03;
    ctx.beginPath();
    ctx.moveTo(sun.x, sun.y);
    ctx.lineTo(sun.x + Math.cos(a - 0.05) * 1600, sun.y + Math.sin(a - 0.05) * 1600);
    ctx.lineTo(sun.x + Math.cos(a + 0.05) * 1600, sun.y + Math.sin(a + 0.05) * 1600);
    ctx.closePath();
    ctx.fillStyle = `rgba(${S.light.rays},${S.light.raysA * (1 + 0.6 * Math.sin(f / 30 + i))})`;
    ctx.fill();
  }
  ctx.restore();
  ctx.beginPath();
  ctx.arc(sun.x, sun.y, 95, 0, Math.PI * 2);
  ctx.fillStyle = S.light.disc;
  ctx.fill();
};

const drawGiza = (S: SceneContext, ctx: CanvasRenderingContext2D) => {
  // distant pyramids, with haze
  const pyr = (x: number, base: number, hgt: number, a: number) => {
    ctx.beginPath();
    ctx.moveTo(x - hgt * 0.95, base);
    ctx.lineTo(x, base - hgt);
    ctx.lineTo(x + hgt * 0.95, base);
    ctx.closePath();
    ctx.fillStyle = `rgba(${S.light.pyramid},${a})`;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x, base - hgt);
    ctx.lineTo(x + hgt * 0.95, base);
    ctx.lineTo(x + hgt * 0.25, base);
    ctx.closePath();
    ctx.fillStyle = `rgba(${S.light.pyramidLit},${a * 0.35})`;
    ctx.fill();
  };
  pyr(180, 1080, 260, 0.55);
  pyr(560, 1090, 360, 0.7);
  pyr(990, 1085, 200, 0.5);
  // dunes
  const dune = (y: number, amp: number, col: string, ph: number) => {
    ctx.beginPath();
    ctx.moveTo(0, y);
    for (let x = 0; x <= W; x += 20) ctx.lineTo(x, y + Math.sin(x / 260 + ph) * amp);
    ctx.lineTo(W, H);
    ctx.lineTo(0, H);
    ctx.closePath();
    ctx.fillStyle = col;
    ctx.fill();
  };
  dune(1080, 18, S.light.dunes[0], 0.5);
  dune(1200, 26, S.light.dunes[1], 2.1);
  const sand = ctx.createLinearGradient(0, 1320, 0, H);
  sand.addColorStop(0, S.bg.sand[0]);
  sand.addColorStop(1, S.bg.sand[1]);
  ctx.beginPath();
  ctx.moveTo(0, 1330);
  for (let x = 0; x <= W; x += 20) ctx.lineTo(x, 1330 + Math.sin(x / 300 + 1) * 14);
  ctx.lineTo(W, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fillStyle = sand;
  ctx.fill();
};

const groundFill = (S: SceneContext, ctx: CanvasRenderingContext2D, y0: number) => {
  const sand = ctx.createLinearGradient(0, y0, 0, H);
  sand.addColorStop(0, S.bg.sand[0]);
  sand.addColorStop(1, S.bg.sand[1]);
  ctx.beginPath();
  ctx.moveTo(0, y0);
  for (let x = 0; x <= W; x += 20) ctx.lineTo(x, y0 + Math.sin(x / 300 + 1) * 12);
  ctx.lineTo(W, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fillStyle = sand;
  ctx.fill();
};

// Tura limestone quarry: white rock face cut into steps, block seams, quarried blocks scattered around.
const drawQuarry = (S: SceneContext, ctx: CanvasRenderingContext2D) => {
  const lime = ctx.createLinearGradient(0, 0, W, 0);
  lime.addColorStop(0, '#b9ac93');
  lime.addColorStop(1, '#f3ead8');
  // rock-face steps: each step is a band of rock with a rough top edge
  const steps = [
    {y: 560, h: 260, x0: -40, x1: 1120},
    {y: 760, h: 220, x0: -40, x1: 900},
    {y: 930, h: 220, x0: 160, x1: 1120},
    {y: 1090, h: 200, x0: -40, x1: 760},
  ];
  const r = rng(21);
  for (const st of steps) {
    ctx.beginPath();
    ctx.moveTo(st.x0, st.y + st.h);
    ctx.lineTo(st.x0, st.y + 10);
    for (let x = st.x0; x <= st.x1; x += 60) ctx.lineTo(x, st.y + (r() - 0.5) * 16);
    ctx.lineTo(st.x1, st.y + st.h);
    ctx.closePath();
    ctx.fillStyle = lime;
    ctx.fill();
    ctx.strokeStyle = 'rgba(90,70,50,0.55)';
    ctx.lineWidth = 4;
    ctx.stroke();
    // block seams (where the masons cut)
    ctx.strokeStyle = 'rgba(110,90,65,0.35)';
    ctx.lineWidth = 3;
    for (let y = st.y + 70; y < st.y + st.h; y += 70) {
      ctx.beginPath();
      ctx.moveTo(st.x0, y);
      ctx.lineTo(st.x1, y);
      ctx.stroke();
      for (let x = st.x0 + ((y / 70) % 2) * 60; x < st.x1; x += 140) {
        ctx.beginPath();
        ctx.moveTo(x, y - 70);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
    }
    // shadow under the step edge
    ctx.fillStyle = `rgba(${S.light.pyramid},0.35)`;
    ctx.fillRect(st.x0, st.y + st.h - 18, st.x1 - st.x0, 18);
  }
  // haze tinted by the sunlight
  ctx.fillStyle = `rgba(${S.light.pyramidLit},0.12)`;
  ctx.fillRect(0, 500, W, 800);
  groundFill(S, ctx, 1290);
  // quarried blocks waiting to be shipped
  const blk = (x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = '#efe5d1';
    ctx.strokeStyle = 'rgba(70,50,35,0.8)';
    ctx.lineWidth = 4;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.fillStyle = 'rgba(80,60,40,0.18)';
    ctx.fillRect(x, y, w * 0.35, h);
  };
  blk(60, 1250, 150, 100);
  blk(230, 1270, 120, 80);
  blk(40, 1170, 120, 80);
};

// Nile riverbank: far bank with palms and a small pyramid, glittering water, a stone barge drifting across.
const drawRiver = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  ctx.fillStyle = `rgba(${S.light.pyramid},0.55)`;
  ctx.beginPath();
  ctx.moveTo(760, 1010);
  ctx.lineTo(830, 940);
  ctx.lineTo(900, 1010);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = S.light.dunes[0];
  ctx.fillRect(0, 1000, W, 70);
  const palm = (x: number, y: number, s2: number) => {
    ctx.strokeStyle = '#4a3420';
    ctx.lineWidth = 8 * s2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + 10 * s2, y - 60 * s2, x, y - 120 * s2);
    ctx.stroke();
    ctx.fillStyle = '#2f5a2a';
    for (const a of [-0.9, -0.3, 0.3, 0.9, 1.6, -1.6]) {
      ctx.beginPath();
      ctx.ellipse(x + Math.cos(a - Math.PI / 2) * 40 * s2, y - 120 * s2 + Math.sin(a - Math.PI / 2) * 14 * s2, 46 * s2, 10 * s2, a, 0, Math.PI * 2);
      ctx.fill();
    }
  };
  [60, 190, 330, 520, 640, 980].forEach((x, i) => palm(x, 1010, 0.6 + (i % 3) * 0.12));
  const water = ctx.createLinearGradient(0, 1050, 0, 1440);
  water.addColorStop(0, '#3f7f9a');
  water.addColorStop(1, '#1f4f66');
  ctx.fillStyle = water;
  ctx.fillRect(0, 1050, W, 400);
  // sun reflection streak
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = `rgba(${S.light.glow[0]},0.18)`;
  for (let y = 1060; y < 1440; y += 14) {
    const w2 = 30 + Math.sin(y * 0.3 + f * 0.2) * 20 + (y - 1060) * 0.12;
    ctx.fillRect(S.bg.sun[0] - w2 / 2, y, w2, 5);
  }
  ctx.restore();
  // drifting ripples
  ctx.fillStyle = 'rgba(210,235,245,0.35)';
  for (let i = 0; i < 26; i++) {
    const x = ((i * 173 - f * 1.4) % 1300 + 1300) % 1300 - 110;
    const y = 1070 + ((i * 71) % 360);
    ctx.fillRect(x, y, 60 + (i % 3) * 30, 4);
  }
  // stone barge drifts left to right over the whole shot
  const env = envAt(S, f).cur;
  const t = clamp01((f - env.s) / Math.max(1, env.e - env.s));
  const bx = lerp(-260, 1080, t);
  const by = 1250 + Math.sin(f / 12) * 5;
  ctx.save();
  ctx.translate(bx, by);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.fillStyle = '#e9dcc0';
  ctx.beginPath();
  ctx.moveTo(150, -10);
  ctx.lineTo(150, -260);
  ctx.lineTo(300, -40);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#efe5d1';
  ctx.fillRect(60, -90, 130, 80);
  ctx.strokeRect(60, -90, 130, 80);
  for (const rx of [10, 230]) {
    ctx.fillStyle = '#5a3420';
    ctx.beginPath();
    ctx.arc(rx, -40, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillRect(rx - 9, -30, 18, 26);
    ctx.strokeStyle = '#4a2c18';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(rx, -18);
    ctx.lineTo(rx - 40 + Math.sin(f / 8) * 20, 50);
    ctx.stroke();
  }
  ctx.fillStyle = '#7a4b2a';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(-30, 0);
  ctx.lineTo(300, 0);
  ctx.quadraticCurveTo(280, 45, 230, 50);
  ctx.lineTo(20, 50);
  ctx.quadraticCurveTo(-20, 45, -30, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  // near bank where the character stands + reeds
  groundFill(S, ctx, 1430);
  ctx.strokeStyle = '#4f7d33';
  ctx.lineWidth = 7;
  for (let i = 0; i < 16; i++) {
    const x = 860 + i * 16;
    ctx.beginPath();
    ctx.moveTo(x, 1500);
    ctx.quadraticCurveTo(x + 6, 1440, x + 14 + Math.sin(f / 10 + i) * 8, 1390);
    ctx.stroke();
  }
};

// On the deck of a stone barge: river and far bank behind, large hull side in the foreground, mast on the left,
// limestone block lashed to the deck. The actor stands on the deck (ground ≈ 1640).
const drawBoat = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  // far bank scrolls slowly left (the boat is moving)
  const drift = -f * 0.8;
  ctx.fillStyle = S.light.dunes[0];
  ctx.fillRect(0, 930, W, 80);
  ctx.fillStyle = `rgba(${S.light.pyramid},0.5)`;
  for (const [px, ph] of [[300, 70], [700, 110]] as Array<[number, number]>) {
    const x = ((px + drift * 0.4) % 1300 + 1300) % 1300 - 110;
    ctx.beginPath();
    ctx.moveTo(x - ph, 940);
    ctx.lineTo(x, 940 - ph);
    ctx.lineTo(x + ph, 940);
    ctx.closePath();
    ctx.fill();
  }
  for (let i = 0; i < 9; i++) {
    const x = ((i * 150 + drift) % 1350 + 1350) % 1350 - 130;
    ctx.strokeStyle = '#3e2c1a';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(x, 960);
    ctx.quadraticCurveTo(x + 8, 900, x, 860);
    ctx.stroke();
    ctx.fillStyle = '#2f5a2a';
    for (const a of [-1, -0.35, 0.35, 1]) {
      ctx.beginPath();
      ctx.ellipse(x + Math.sin(a) * 30, 860 + Math.abs(a) * 8, 34, 8, a, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const water = ctx.createLinearGradient(0, 990, 0, 1650);
  water.addColorStop(0, '#4a8aa5');
  water.addColorStop(1, '#1c4a60');
  ctx.fillStyle = water;
  ctx.fillRect(0, 990, W, 700);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = `rgba(${S.light.glow[0]},0.16)`;
  for (let y = 1000; y < 1600; y += 16) {
    const w2 = 26 + Math.sin(y * 0.25 + f * 0.25) * 18 + (y - 1000) * 0.08;
    ctx.fillRect(S.bg.sun[0] - w2 / 2, y, w2, 5);
  }
  ctx.restore();
  ctx.fillStyle = 'rgba(210,235,245,0.32)';
  for (let i = 0; i < 30; i++) {
    const x = ((i * 191 - f * 3) % 1400 + 1400) % 1400 - 160;
    const y = 1010 + ((i * 53) % 560);
    ctx.fillRect(x, y, 70 + (i % 3) * 40, 4);
  }
  // mast + part of the sail
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6;
  ctx.fillStyle = '#6b4226';
  ctx.beginPath();
  ctx.rect(96, 120, 34, 1500);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#efe4c9';
  ctx.beginPath();
  ctx.moveTo(130, 180);
  ctx.quadraticCurveTo(520 + Math.sin(f / 20) * 12, 420, 430, 1180);
  ctx.lineTo(130, 1180);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(120,95,60,0.35)';
  ctx.lineWidth = 3;
  for (let y = 260; y < 1180; y += 90) {
    ctx.beginPath();
    ctx.moveTo(130, y);
    ctx.lineTo(130 + Math.min(330, (y - 160) * 0.45), y);
    ctx.stroke();
  }
  // cargo stone block lashed on deck (right side)
  ctx.fillStyle = '#efe5d1';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6;
  ctx.fillRect(820, 1420, 240, 200);
  ctx.strokeRect(820, 1420, 240, 200);
  ctx.fillStyle = 'rgba(80,60,40,0.18)';
  ctx.fillRect(820, 1420, 80, 200);
  ctx.strokeStyle = '#8a6a3a';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(800, 1500);
  ctx.lineTo(1080, 1470);
  ctx.moveTo(800, 1580);
  ctx.lineTo(1080, 1560);
  ctx.stroke();
  // hull side and deck floor
  const hull = ctx.createLinearGradient(0, 1600, 0, H);
  hull.addColorStop(0, '#8a5a32');
  hull.addColorStop(1, '#4e2f18');
  ctx.fillStyle = hull;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(-40, 1610);
  ctx.quadraticCurveTo(540, 1580, 1120, 1610);
  ctx.lineTo(1120, H + 40);
  ctx.lineTo(-40, H + 40);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = 'rgba(30,15,5,0.45)';
  ctx.lineWidth = 4;
  for (let y = 1680; y < H; y += 60) {
    ctx.beginPath();
    ctx.moveTo(-40, y);
    ctx.quadraticCurveTo(540, y - 22, 1120, y);
    ctx.stroke();
  }
};

// Wide shot of the Giza work site: pyramid under construction fills the center, a haul ramp,
// small teams hauling stone sledges up the ramp. No close-up stone block.
const drawGizaWide = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  // finished pyramid in the distance
  ctx.fillStyle = `rgba(${S.light.pyramid},0.55)`;
  ctx.beginPath();
  ctx.moveTo(760, 1040);
  ctx.lineTo(930, 860);
  ctx.lineTo(1100, 1040);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = S.light.dunes[0];
  ctx.fillRect(0, 1030, W, 60);
  // pyramid under construction: truncated, stepped body
  const base = 1300;
  const topY = 640;
  const g = ctx.createLinearGradient(0, 0, W, 0);
  g.addColorStop(0, '#b08a5a');
  g.addColorStop(1, '#f2d9a8');
  ctx.fillStyle = g;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(-160, base);
  ctx.lineTo(400, topY);
  ctx.lineTo(680, topY);
  ctx.lineTo(1240, base);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = `rgba(${S.light.pyramid},0.35)`;
  ctx.beginPath();
  ctx.moveTo(-160, base);
  ctx.lineTo(400, topY);
  ctx.lineTo(470, topY);
  ctx.lineTo(120, base);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(90,60,30,0.35)';
  ctx.lineWidth = 3;
  for (let y = topY + 40; y < base; y += 40) {
    const k = (y - topY) / (base - topY);
    ctx.beginPath();
    ctx.moveTo(400 - k * 560, y);
    ctx.lineTo(680 + k * 560, y);
    ctx.stroke();
  }
  // haul ramp running diagonally up the pyramid body
  ctx.fillStyle = '#9c7444';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(-60, 1330);
  ctx.lineTo(120, 1330);
  ctx.lineTo(560, 760);
  ctx.lineTo(500, 760);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // teams hauling stone sledges up the ramp
  for (let gi = 0; gi < 3; gi++) {
    const t = ((f / 600 + gi / 3) % 1 + 1) % 1;
    const x = lerp(60, 480, t);
    const y = lerp(1300, 800, t);
    ctx.fillStyle = '#efe5d1';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3;
    ctx.fillRect(x - 26, y - 34, 40, 30);
    ctx.strokeRect(x - 26, y - 34, 40, 30);
    ctx.strokeStyle = '#5b3b1e';
    ctx.beginPath();
    ctx.moveTo(x + 14, y - 20);
    ctx.lineTo(x + 80, y - 100);
    ctx.stroke();
    for (let m = 0; m < 4; m++) {
      const mx = x + 28 + m * 15;
      const my = y - 40 - m * 18;
      const step = Math.sin(f / 5 + m + gi) * 3;
      ctx.fillStyle = '#5a2e1a';
      ctx.beginPath();
      ctx.arc(mx, my - 22, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(mx - 3, my - 17, 6, 12);
      ctx.fillStyle = '#efe7d4';
      ctx.fillRect(mx - 4, my - 7, 8, 5);
      ctx.strokeStyle = '#5a2e1a';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(mx - 2, my - 2);
      ctx.lineTo(mx - 4 + step, my + 8);
      ctx.moveTo(mx + 2, my - 2);
      ctx.lineTo(mx + 4 - step, my + 8);
      ctx.stroke();
    }
  }
  groundFill(S, ctx, 1320);
  // blocks waiting at the foot of the ramp
  ctx.fillStyle = '#efe5d1';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 4;
  for (const [bx, by] of [[760, 1380], [860, 1400], [800, 1340]] as Array<[number, number]>) {
    ctx.fillRect(bx, by, 90, 60);
    ctx.strokeRect(bx, by, 90, 60);
  }
};

const drawBackground = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  const paint = (e: Env, alpha: number) => {
    useEnv(S, e);
    ctx.save();
    ctx.globalAlpha = alpha;
    drawSky(S, ctx, f);
    if (e.preset === 'quarry') drawQuarry(S, ctx);
    else if (e.preset === 'river') drawRiver(S, ctx, f);
    else if (e.preset === 'boat') drawBoat(S, ctx, f);
    else if (e.preset === 'giza-wide') drawGizaWide(S, ctx, f);
    else drawGiza(S, ctx);
    ctx.restore();
  };
  const {cur, prev, alpha} = envAt(S, f);
  if (prev) paint(prev, 1);
  paint(cur, alpha);
};

const drawFrame = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const mainA = S.actors.find((a) => a.main) ?? S.actors[0];
  if (mainA) useActor(S, mainA);
  // camera: follow the scene camera (if any), otherwise slow push-in; shake on impact
  const tcam = smooth(f / Math.max(1, S.frames - 1));
  const cam = S.camera
    ? {zoom: lerp(S.camera.from.zoom, S.camera.to.zoom, tcam), x: lerp(S.camera.from.x, S.camera.to.x, tcam), y: lerp(S.camera.from.y, S.camera.to.y, tcam)}
    : {zoom: 1 + (f / S.frames) * 0.06, x: W / 2, y: H * 0.6};
  let sx = 0;
  let sy = 0;
  if (envAt(S, f).cur.preset === 'boat') {
    sx += Math.sin(f / 31) * 4;
    sy += Math.sin(f / 23) * 6;
  }
  const imp = impactAt(S, f);
  if (imp) {
    if (imp.k < imp.at + 0.1) {
      sx = Math.sin(f * 11) * 9;
      sy = Math.cos(f * 13) * 6;
    }
  }
  // keep the frame from revealing background edges: camera center is clamped by zoom level
  const halfW = W / 2 / cam.zoom;
  const halfH = (H * 0.6) / cam.zoom;
  const camX = Math.max(halfW, Math.min(W - halfW, cam.x));
  const camY = Math.max(halfH, Math.min(H - (H * 0.4) / cam.zoom, cam.y));
  ctx.translate(W / 2 + sx, H * 0.6 + sy);
  ctx.scale(cam.zoom, cam.zoom);
  ctx.translate(-camX, -camY);
  drawBackground(S, ctx, f);
  const ev = envAt(S, f);
  const blockA = (ev.cur.block ? ev.alpha : 0) + (ev.prev?.block ? 1 - ev.alpha : 0);
  if (blockA > 0.01) {
    ctx.save();
    ctx.globalAlpha = Math.min(1, blockA);
    drawBlock(S, ctx, hitsBefore(S, f));
    ctx.restore();
  }
  useEnv(S, ev.cur); // character takes the current shot's lighting
  // far actors (feet higher on screen) are drawn first
  for (const a of [...S.actors].sort((p, q) => p.ground - q.ground)) {
    useActor(S, a);
    // turning between front and side: narrow the figure for a few frames so the switch reads as a turn
    const it = itemAt(S, f);
    const turnT = it && it.s > 0 && viewAt(S, it.s - 1) !== viewAt(S, f) ? (f - it.s) / TURN : 1;
    const turn = turnT < 1 ? 0.72 + 0.28 * smooth(turnT) : 1;
    ctx.save();
    if (turn < 1) {
      const px = a.cx + travelAt(S, f) * a.scale * (a.flip ? -1 : 1); // hips on screen
      ctx.translate(px, a.ground);
      ctx.scale(turn, 1);
      ctx.translate(-px, -a.ground);
    }
    ctx.translate(a.cx, a.ground);
    ctx.scale(a.flip ? -a.scale : a.scale, a.scale);
    ctx.translate(-a.cx, -GROUND);
    drawCharacter(S, ctx, f);
    if (a.prop === 'mallet') drawImpact(S, ctx, f);
    ctx.restore();
  }
  if (mainA) useActor(S, mainA);
  if (S.light.tint) {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = S.light.tint;
    ctx.fillRect(-100, -100, W + 200, H + 200);
    ctx.restore();
  }
  drawDust(S, ctx, f);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  drawVignette(ctx);
};

/* ------------------------------ React ------------------------------ */

const Caption: React.FC<{S: SceneContext; f: number}> = ({S, f}) => {
  const cur = captionAt(S, f);
  if (!cur) return null;
  const s = spring({frame: f - cur.at - 3, fps: S.fps, config: {damping: 14}});
  return (
    <div style={{position: 'absolute', left: 50, right: 50, top: 120, textAlign: 'center', opacity: s, transform: `translateY(${(1 - s) * -30}px)`}}>
      <span
        style={{
          background: 'rgba(20,8,10,.72)',
          color: '#fff',
          fontSize: 54,
          fontWeight: 800,
          lineHeight: 1.45,
          padding: '8px 22px',
          borderRadius: 16,
          WebkitBoxDecorationBreak: 'clone',
          boxDecorationBreak: 'clone',
        }}
      >
        {cur.text}
      </span>
    </div>
  );
};

export const CanvasScene: React.FC<SceneSpec> = (spec) => {
  // Same key as the old module-level configure(): an equal spec keeps its context and caches across frames.
  const key = JSON.stringify(spec);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const S = useMemo(() => createSceneContext(spec), [key]);
  const f = useCurrentFrame();
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (ctx) drawFrame(S, ctx, f);
  }, [f, S]);
  const impacts = impactFrames(S);
  return (
    <AbsoluteFill style={{fontFamily, background: '#000'}}>
      <canvas ref={ref} width={W} height={H} style={{width: W, height: H}} />
      <Caption S={S} f={f} />
      {S.audio.ambience ? <Audio src={staticFile(S.audio.ambience)} volume={S.narration.length ? 0.25 : 0.5} loop /> : null}
      {S.narration.map((n) =>
        n.audio ? (
          <Sequence key={`n${n.s}`} from={n.s} durationInFrames={Math.max(1, n.e - n.s + 15)}>
            <Audio src={staticFile(n.audio)} />
          </Sequence>
        ) : null,
      )}
      {S.audio.impact
        ? impacts.map((t) => (
            <Sequence key={t} from={t} durationInFrames={6}>
              <Audio src={staticFile(S.audio.impact!)} />
            </Sequence>
          ))
        : null}
    </AbsoluteFill>
  );
};

// Video length comes from the JSON; invalid JSON stops the render and prints a clear error.
/* ------------------------------ libraries ------------------------------ */
// public/library/characters/<id>.json  appearance (+ acting notes for script writers; the engine ignores them)
// public/library/motions/<id>.json     motion clips shared by every character
// public/library/sets/<id>.json        location + lighting + camera + ambience + staging slots

const loadJson = async <T,>(kind: string, id: string): Promise<T> => {
  const res = await fetch(staticFile(`library/${kind}/${id}.json`));
  if (!res.ok) throw new Error(`${kind.slice(0, -1)} "${id}" not found (public/library/${kind}/${id}.json)`);
  return (await res.json()) as T;
};

// set → scene: the set is the base, anything written in the scene wins
const resolveSet = async (props: SceneSpec): Promise<SceneSpec> => {
  if (!props.set) return props;
  const set = await loadJson<SetProfile>('sets', props.set);
  return {
    ...props,
    background: {...set.background, ...(props.background ?? {})},
    camera: props.camera ?? set.camera,
    block: {...(set.block ?? {}), ...(props.block ?? {})},
    audio: {...(set.audio ?? {}), ...(props.audio ?? {})},
    slots: {...(set.slots ?? {}), ...(props.slots ?? {})},
  };
};

const resolveCharacters = async (props: SceneSpec): Promise<SceneSpec> => {
  let out = props;
  const app = async (ref: string) => {
    const prof = await loadJson<CharacterProfile>('characters', ref);
    if (!prof.appearance) throw new Error(`character "${ref}" has no "appearance"`);
    return prof.appearance;
  };
  if (props.character?.ref) out = {...out, character: {...(await app(props.character.ref)), ...props.character}};
  if (props.cast) out = {...out, cast: await Promise.all(props.cast.map(async (a) => (a.ref ? {...(await app(a.ref)), ...a} : a)))};
  return out;
};

const resolveMotions = async (props: SceneSpec): Promise<SceneSpec> => {
  const ids = new Set<string>(['idle', 'talk-open', 'talk-side']);
  for (const it of props.timeline) if (it.type !== 'say') ids.add(it.type);
  for (const a of props.cast ?? []) if (a.action) ids.add(a.action);
  const motions: Record<string, MotionClip> = {};
  for (const id of ids) motions[id] = await loadJson<MotionClip>('motions', id);
  return {...props, motions};
};

// Video length comes from the JSON; an invalid JSON stops the render with a readable list of errors.
export const calculateSceneMetadata: CalculateMetadataFunction<SceneSpec> = async ({props}) => {
  const withSet = await resolveSet(props);
  const errors = validateSpec(withSet);
  if (errors.length) throw new Error('Invalid scene JSON:\n- ' + errors.join('\n- '));
  const resolved = await resolveMotions(await resolveCharacters(withSet));
  const req = checkRequirements(resolved);
  if (req.length) throw new Error('Invalid scene JSON:\n- ' + req.join('\n- '));
  const fps = props.fps ?? DEFAULTS.fps;
  return {durationInFrames: Math.round(props.durationSec * fps), fps, props: resolved};
};
