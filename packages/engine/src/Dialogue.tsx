// Cảnh hội thoại 2 nhân vật vector, mọi nội dung lấy từ dialogue.json.
import React from 'react';
import {AbsoluteFill, interpolate, spring, useCurrentFrame} from 'remotion';
import {loadFont} from '@remotion/google-fonts/BeVietnamPro';
import {CharacterSpec, CharPose, SvgCharacter} from './SvgCharacter';
import data from './dialogue.json';

const {fontFamily} = loadFont('normal', {weights: ['600', '800'], subsets: ['vietnamese', 'latin']});
export const DIALOGUE_DURATION = 320;

type Line = {speaker: string; face: CharacterSpec['face']; gesture: 'wave' | 'point' | 'scratch'; start: number; end: number; text: string};
const LINES = data.lines as Line[];
const CHARS = data.characters as Record<string, CharacterSpec>;

const gesturePose = (g: Line['gesture'], t: number, side: 'l' | 'r'): CharPose => {
  const s = spring({frame: t, fps: 30, config: {damping: 13}});
  // tay phía gần người nói chuyện cùng (phía trong) làm cử chỉ
  if (g === 'wave') {
    const w = Math.sin(t / 3.2) * 18;
    return side === 'r' ? {rShoulder: -150 * s, rElbow: (-20 + w) * s} : {lShoulder: 150 * s, lElbow: (20 + w) * s};
  }
  if (g === 'point') return side === 'r' ? {rShoulder: -80 * s, rElbow: -10 * s} : {lShoulder: 80 * s, lElbow: 10 * s};
  // gãi đầu
  const k = Math.sin(t / 2.5) * 10;
  return side === 'r' ? {rShoulder: -150 * s, rElbow: (-115 + k) * s, head: -6 * s} : {lShoulder: 150 * s, lElbow: (115 + k) * s, head: 6 * s};
};

const poseFor = (id: string, f: number, inner: 'l' | 'r', blinkOffset: number): CharPose => {
  const line = LINES.find((l) => l.speaker === id && f >= l.start && f < l.end + 25);
  const speaking = line && f < line.end;
  const syll = Math.abs(Math.sin(f * 0.6)) * (0.6 + 0.4 * Math.sin(f * 0.21));
  const last = [...LINES].reverse().find((l) => l.speaker === id && f >= l.start);
  const base: CharPose = {
    bodyY: Math.sin((f + blinkOffset) / 13) * 2.5,
    head: Math.sin((f + blinkOffset) / 17) * 2,
    blink: (f + blinkOffset) % 83 < 4,
    face: last?.face ?? CHARS[id].face,
    mouth: speaking ? syll : 0,
  };
  return line ? {...base, ...gesturePose(line.gesture, f - line.start, inner)} : base;
};

const Office: React.FC = () => (
  <AbsoluteFill style={{background: '#fdf2e3'}}>
    <div style={{position: 'absolute', left: 120, top: 380, width: 840, height: 420, background: '#bfe3f5', border: '18px solid #8b6b4a', borderRadius: 10}}>
      <div style={{position: 'absolute', left: '50%', top: 0, bottom: 0, width: 14, background: '#8b6b4a'}} />
      <div style={{position: 'absolute', left: 80, top: 230, width: 120, height: 140, background: '#9cc7dd'}} />
      <div style={{position: 'absolute', left: 560, top: 170, width: 90, height: 200, background: '#9cc7dd'}} />
    </div>
    <div style={{position: 'absolute', left: 0, right: 0, top: 1380, bottom: 0, background: '#c8a27a'}} />
    <div style={{position: 'absolute', left: 300, top: 1300, width: 480, height: 40, background: '#6b4f36', borderRadius: 8}} />
    <div style={{position: 'absolute', left: 430, top: 1130, width: 220, height: 160, background: '#1f2937', borderRadius: 14, border: '8px solid #374151'}}>
      <div style={{color: '#f87171', fontWeight: 800, fontSize: 40, textAlign: 'center', marginTop: 40}}>502</div>
    </div>
  </AbsoluteFill>
);

const Bubble: React.FC<{f: number}> = ({f}) => {
  const line = LINES.find((l) => f >= l.start && f < l.end + 10);
  if (!line) return null;
  const s = spring({frame: f - line.start, fps: 30, config: {damping: 14}});
  const left = line.speaker === 'chu';
  return (
    <div
      style={{
        position: 'absolute',
        left: left ? 60 : 300,
        width: 720,
        top: 140,
        background: '#fff',
        border: '6px solid #1e293b',
        borderRadius: 36,
        padding: '28px 34px',
        fontSize: 52,
        fontWeight: 800,
        lineHeight: 1.35,
        color: '#1e293b',
        transform: `scale(${0.85 + 0.15 * s})`,
        opacity: s,
        transformOrigin: left ? '20% 100%' : '80% 100%',
      }}
    >
      <div style={{fontSize: 30, color: left ? '#2563eb' : '#059669'}}>{CHARS[line.speaker].name}</div>
      {line.text}
    </div>
  );
};

export const Dialogue: React.FC = () => {
  const f = useCurrentFrame();
  const enterA = interpolate(f, [0, 20], [-500, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  return (
    <AbsoluteFill style={{fontFamily, overflow: 'hidden'}}>
      <Office />
      <SvgCharacter spec={CHARS.chu} pose={poseFor('chu', f, 'r', 0)} x={-60 + enterA} y={760} width={620} />
      <SvgCharacter spec={CHARS.nv} pose={poseFor('nv', f, 'r', 37)} x={520} y={760} width={620} flip />
      <Bubble f={f} />
    </AbsoluteFill>
  );
};
