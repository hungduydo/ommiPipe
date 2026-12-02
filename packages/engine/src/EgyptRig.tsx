// Cảnh thử với nhân vật thật của chủ kênh: người thợ nói với "bạn" rồi đẽo đá.
import React from 'react';
import {AbsoluteFill, Audio, Sequence, interpolate, spring, staticFile, useCurrentFrame} from 'remotion';
import {loadFont} from '@remotion/google-fonts/BeVietnamPro';
import {Pose, RigCharacter} from './Rig';
import {Worker} from './Egypt';

const {fontFamily} = loadFont('normal', {weights: ['600', '800'], subsets: ['vietnamese', 'latin']});

export const EGYPT_RIG_DURATION = 360;
const TALK_END = 165;
const SWING = 30; // mỗi nhát vồ 30 frame
const clamp = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'} as const;

const LINES = [
  {at: 0, text: 'Này, lính mới! Khối đá này phải vuông trước khi mặt trời lên đỉnh.'},
  {at: TALK_END, text: 'Nhìn ta làm này: đập đều tay, đừng vội.'},
];

/* -------- tư thế theo thời gian -------- */

const talkPose = (f: number): Pose => {
  const speaking = f > 10 && f < TALK_END - 15;
  const syll = Math.abs(Math.sin(f * 0.55)) * (0.55 + 0.45 * Math.sin(f * 0.17));
  const gesture = spring({frame: f - 20, fps: 30, config: {damping: 14}});
  return {
    mouth: speaking ? Math.max(0, syll) : 0,
    head: Math.sin(f / 9) * 3,
    shoulderL: interpolate(gesture, [0, 1], [-12, -55]) + Math.sin(f / 11) * 6,
    elbowL: interpolate(gesture, [0, 1], [0, 65]) + Math.sin(f / 7) * 8,
    shoulderR: 30,
    elbowR: -28,
    mallet: true,
  };
};

const hammerPose = (f: number): Pose => {
  const local = f - TALK_END;
  const k = (local % SWING) / SWING;
  // nâng lên chậm (0–0.7), đập xuống nhanh (0.7–0.85), nảy nhẹ
  // góc tính sẵn để đầu vồ chạm mặt khối đá (xem tools/solve_arm)
  const shoulder = k < 0.7 ? interpolate(k, [0, 0.7], [30, -120]) : k < 0.85 ? interpolate(k, [0.7, 0.85], [-120, 38]) : interpolate(k, [0.85, 1], [38, 30]);
  const elbow = k < 0.7 ? interpolate(k, [0, 0.7], [-28, -15]) : k < 0.85 ? interpolate(k, [0.7, 0.85], [-15, -28]) : -28;
  const impact = k >= 0.84 && k < 0.95;
  return {
    shoulderR: shoulder,
    elbowR: elbow,
    shoulderL: -30,
    elbowL: 40,
    bodyRot: interpolate(k, [0, 0.7, 0.85, 1], [0, -3, 4, 0]),
    head: interpolate(k, [0, 0.7, 0.85, 1], [0, -4, 6, 0]),
    mouth: impact ? 0.5 : 0,
    mallet: true,
  };
};

/* -------- nền -------- */

const Backdrop: React.FC<{f: number}> = ({f}) => (
  <svg viewBox="0 0 1080 1920" width={1080} height={1920} style={{position: 'absolute', inset: 0}}>
    <defs>
      <linearGradient id="skyR" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="#f6a15a" />
        <stop offset="1" stopColor="#ffe3b0" />
      </linearGradient>
    </defs>
    <rect width={1080} height={1920} fill="url(#skyR)" />
    <circle cx={860} cy={interpolate(f, [0, 360], [560, 470])} r={80} fill="#fff1c9" />
    <polygon points="620,900 790,700 960,900" fill="#d9a865" />
    <polygon points="790,700 960,900 830,900" fill="#c58f4f" />
    <path d="M0 900 Q270 850 540 890 T1080 880 L1080 1920 L0 1920 Z" fill="#c99a55" />
    <polygon points="60,1060 260,760 470,760 670,1060" fill="#e9cf9a" />
    <polygon points="470,760 670,1060 560,1060" fill="#d2b47b" />
    {[0, 1, 2, 3, 4, 5].map((i) => (
      <line key={i} x1={60 + i * 33} y1={1060 - i * 50} x2={670 - i * 33} y2={1060 - i * 50} stroke="#cdb07a" strokeWidth={4} />
    ))}
    {[0, 1, 2].map((i) => (
      <Worker key={i} x={150 + i * 26} y={1000 - i * 40} s={0.32} f={f} pose="pull" phase={i * 0.4} />
    ))}
    <path d="M0 1080 Q540 1040 1080 1090 L1080 1920 L0 1920 Z" fill="#e2b872" />
  </svg>
);

const Block: React.FC<{hits: number}> = ({hits}) => (
  <div style={{position: 'absolute', left: 650, top: 1200, width: 340, height: 650}}>
    <div style={{position: 'absolute', inset: 0, background: '#e8dcc0', border: '6px solid #6b5536', borderRadius: 6}} />
    <div style={{position: 'absolute', left: 0, right: 0, top: 0, height: 60, background: '#f3ead4', borderBottom: '4px solid #6b5536'}} />
    <div style={{position: 'absolute', left: 60, top: 14, width: Math.min(240, 40 + hits * 18), height: 14, borderRadius: 7, background: '#b9a67c'}} />
  </div>
);

const Chips: React.FC<{k: number}> = ({k}) => {
  if (k < 0.84 || k > 1) return null;
  const t = (k - 0.84) / 0.16;
  return (
    <>
      {Array.from({length: 9}).map((_, i) => {
        const a = Math.PI + (i / 8) * Math.PI;
        const d = t * 160 * (0.6 + (i % 3) * 0.25);
        return (
          <div
            key={i}
            style={{
              position: 'absolute',
              left: 800 + Math.cos(a) * d,
              top: 1195 + Math.sin(a) * d * 0.7 + t * t * 120,
              width: 12 + (i % 3) * 5,
              height: 10 + (i % 2) * 6,
              background: '#f3ead4',
              border: '2px solid #8a7550',
              opacity: 1 - t,
            }}
          />
        );
      })}
    </>
  );
};

const Caption: React.FC<{f: number}> = ({f}) => {
  const cur = [...LINES].reverse().find((l) => f >= l.at)!;
  const s = spring({frame: f - cur.at - 4, fps: 30, config: {damping: 14}});
  return (
    <div style={{position: 'absolute', left: 50, right: 50, top: 110, textAlign: 'center', opacity: s, transform: `translateY(${(1 - s) * -30}px)`}}>
      <span
        style={{
          background: 'rgba(0,0,0,.72)',
          color: '#fff',
          fontSize: 52,
          fontWeight: 800,
          lineHeight: 1.45,
          padding: '8px 20px',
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

/* -------- ghép -------- */

export const EgyptRig: React.FC = () => {
  const f = useCurrentFrame();
  const hammering = f >= TALK_END;
  const local = f - TALK_END;
  const k = hammering ? (local % SWING) / SWING : 0;
  const hits = hammering ? Math.floor(local / SWING) : 0;
  const base = hammering ? hammerPose(f) : talkPose(f);
  const pose: Pose = {...base, bodyY: Math.sin(f / 14) * 4 + (base.bodyY ?? 0), blink: f % 87 < 4};
  const shake = hammering && k >= 0.84 && k < 0.92 ? Math.sin(f * 9) * 5 : 0;
  const zoom = interpolate(f, [0, EGYPT_RIG_DURATION], [1, 1.06]);
  const impacts: number[] = [];
  for (let t = TALK_END + Math.round(SWING * 0.84); t < EGYPT_RIG_DURATION; t += SWING) impacts.push(t);
  // thợ ở xa dùng lại đúng bộ nhân vật, chỉ thu nhỏ và lệch nhịp
  const far = (off: number): Pose => hammerPose(TALK_END + ((f + off) % 600));
  return (
    <AbsoluteFill style={{fontFamily, background: '#000', overflow: 'hidden'}}>
      <AbsoluteFill style={{transform: `scale(${zoom}) translate(${shake}px, ${shake * 0.4}px)`, transformOrigin: '50% 60%'}}>
        <Backdrop f={f} />
        <RigCharacter x={740} y={1150} scale={0.2} pose={far(7)} flip />
        <RigCharacter x={930} y={1170} scale={0.21} pose={far(19)} />
        <RigCharacter x={420} y={1835} scale={1.25} pose={pose} />
        <Block hits={hits} />
        {hammering ? <Chips k={k} /> : null}
      </AbsoluteFill>
      <Caption f={f} />
      <Audio src={staticFile('wind.wav')} volume={0.5} />
      {impacts.map((t) => (
        <Sequence key={t} from={t} durationInFrames={6}>
          <Audio src={staticFile('chisel.wav')} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};
