// Nhân vật vector có tham số, chuyển từ "2D Character Studio" (bản Gemini tạo) sang Remotion.
// Hệ tọa độ giữ nguyên viewBox 0 0 300 400 của bản gốc. Khác bản gốc:
// - tay và chân tách 2 đoạn (vai/khuỷu, hông/gối) để cử động tự nhiên hơn
// - miệng mở theo độ to giọng nói, có chớp mắt
// - mọi thứ là hàm của frame (không dùng DOM/slider), nên render được thành video
import React from 'react';

export type CharacterSpec = {
  name: string;
  hair: 'short' | 'spiky' | 'long' | 'bald' | 'wrap';
  face: 'happy' | 'cool' | 'surprised' | 'worried';
  skin: string;
  hairColor: string;
  shirt: string;
  pants: string;
  shoe: string;
  outfit?: 'shirt' | 'kilt';
};

export type CharPose = {
  lShoulder?: number; // độ, dương = xoay theo chiều kim đồng hồ
  lElbow?: number;
  rShoulder?: number;
  rElbow?: number;
  lHip?: number;
  lKnee?: number;
  rHip?: number;
  rKnee?: number;
  head?: number;
  bodyY?: number;
  mouth?: number; // 0..1 khi đang nói
  blink?: boolean;
  face?: CharacterSpec['face'];
};

const INK = '#1e293b';

const Hair: React.FC<{spec: CharacterSpec; layer: 'back' | 'front'}> = ({spec, layer}) => {
  const c = spec.hairColor;
  if (spec.hair === 'long') {
    return layer === 'back' ? (
      <rect x={95} y={70} width={110} height={140} rx={30} fill={c} />
    ) : (
      <path d="M102 95 Q100 40 150 40 Q200 40 198 95 Q175 68 150 75 Q125 68 102 95 Z" fill={c} />
    );
  }
  if (layer === 'back') return null;
  if (spec.hair === 'short') return <path d="M102 90 Q100 40 150 40 Q200 40 198 90 Q180 65 150 72 Q120 65 102 90 Z" fill={c} />;
  if (spec.hair === 'spiky') return <path d="M100 92 L95 55 L120 65 L135 30 L155 58 L175 32 L188 65 L208 55 L200 92 Q150 65 100 92 Z" fill={c} />;
  if (spec.hair === 'wrap')
    return (
      <g>
        <path d="M100 88 Q98 42 150 40 Q202 42 200 88 Q150 70 100 88 Z" fill={c} />
        <path d="M196 70 Q222 90 212 140 L200 138 Q206 100 190 80 Z" fill={c} />
      </g>
    );
  return null; // bald
};

const Face: React.FC<{face: CharacterSpec['face']; mouth: number; blink: boolean}> = ({face, mouth, blink}) => {
  const talking = mouth > 0.08;
  const eyes =
    face === 'cool' ? (
      <g>
        <rect x={116} y={92} width={30} height={14} rx={4} fill="#0f172a" />
        <rect x={154} y={92} width={30} height={14} rx={4} fill="#0f172a" />
        <rect x={146} y={96} width={8} height={3} fill="#0f172a" />
      </g>
    ) : blink ? (
      <g stroke={INK} strokeWidth={3} strokeLinecap="round">
        <line x1={126} y1={100} x2={138} y2={100} />
        <line x1={162} y1={100} x2={174} y2={100} />
      </g>
    ) : face === 'surprised' ? (
      <g>
        <circle cx={132} cy={99} r={7} fill="#fff" stroke={INK} strokeWidth={2.5} />
        <circle cx={168} cy={99} r={7} fill="#fff" stroke={INK} strokeWidth={2.5} />
        <circle cx={132} cy={99} r={3} fill={INK} />
        <circle cx={168} cy={99} r={3} fill={INK} />
      </g>
    ) : (
      <g>
        <circle cx={132} cy={100} r={5} fill={INK} />
        <circle cx={168} cy={100} r={5} fill={INK} />
        {face === 'worried' ? (
          <g stroke={INK} strokeWidth={2.5} strokeLinecap="round">
            <line x1={124} y1={86} x2={138} y2={90} />
            <line x1={176} y1={86} x2={162} y2={90} />
          </g>
        ) : null}
      </g>
    );
  let mouthEl: React.ReactNode;
  if (talking) {
    mouthEl = <ellipse cx={150} cy={122} rx={9 + mouth * 3} ry={2 + mouth * 8} fill="#7f1d1d" stroke={INK} strokeWidth={2.5} />;
  } else if (face === 'surprised') {
    mouthEl = <ellipse cx={150} cy={124} rx={7} ry={9} fill="#7f1d1d" stroke={INK} strokeWidth={2.5} />;
  } else if (face === 'worried') {
    mouthEl = <path d="M140 126 Q150 118 160 126" stroke={INK} strokeWidth={3.5} fill="none" strokeLinecap="round" />;
  } else if (face === 'cool') {
    mouthEl = <path d="M140 120 Q152 126 162 118" stroke={INK} strokeWidth={3.5} fill="none" strokeLinecap="round" />;
  } else {
    mouthEl = <path d="M138 118 Q150 130 162 118" stroke={INK} strokeWidth={3.5} fill="none" strokeLinecap="round" />;
  }
  return (
    <g>
      {eyes}
      {mouthEl}
    </g>
  );
};

// Một chi 2 đoạn: đoạn trên xoay quanh (px,py), đoạn dưới xoay quanh khớp giữa.
const Limb: React.FC<{
  px: number;
  py: number;
  a: number;
  b: number;
  len1: number;
  len2: number;
  w: number;
  color: string;
  lowerColor?: string;
  cap?: React.ReactNode;
  end?: React.ReactNode;
}> = ({px, py, a, b, len1, len2, w, color, lowerColor, cap, end}) => (
  <g transform={`rotate(${a} ${px} ${py})`}>
    <g transform={`rotate(${b} ${px} ${py + len1})`}>
      <rect x={px - w / 2} y={py + len1 - w / 2} width={w} height={len2 + w / 2} rx={w / 2} fill={lowerColor ?? color} />
      {end}
    </g>
    <rect x={px - w / 2} y={py - 4} width={w} height={len1 + w / 2 + 4} rx={w / 2} fill={color} />
    {cap}
  </g>
);

export const SvgCharacter: React.FC<{spec: CharacterSpec; pose: CharPose; x: number; y: number; width: number; flip?: boolean}> = ({
  spec,
  pose,
  x,
  y,
  width,
  flip,
}) => {
  const p = {lShoulder: 10, lElbow: 0, rShoulder: -10, rElbow: 0, lHip: 0, lKnee: 0, rHip: 0, rKnee: 0, head: 0, bodyY: 0, mouth: 0, blink: false, face: spec.face, ...pose};
  const kilt = spec.outfit === 'kilt';
  const legColor = kilt ? spec.skin : spec.pants;
  const shoe = (side: 'l' | 'r') => (
    <path d={side === 'l' ? 'M120 335 h24 a6 6 0 0 1 6 6 v8 h-32 z' : 'M156 335 h24 a6 6 0 0 1 6 6 v8 h-32 z'} fill={spec.shoe} transform="translate(-3 0)" />
  );
  const sleeve = <rect x={-12} y={-10} width={24} height={30} rx={8} fill={spec.shirt} />;
  return (
    <svg
      viewBox="0 0 300 400"
      width={width}
      height={(width * 4) / 3}
      style={{position: 'absolute', left: x, top: y, overflow: 'visible', transform: flip ? 'scaleX(-1)' : undefined}}
    >
      <g transform={`translate(0 ${p.bodyY})`}>
        <g transform={`rotate(${p.head} 150 140)`}>
          <Hair spec={spec} layer="back" />
        </g>
        {/* chân: đùi 50, cẳng 45 */}
        <Limb px={131} py={248} a={p.lHip} b={p.lKnee} len1={48} len2={44} w={22} color={legColor} end={shoe('l')} />
        <Limb px={169} py={248} a={p.rHip} b={p.rKnee} len1={48} len2={44} w={22} color={legColor} end={shoe('r')} />
        {/* thân */}
        <rect x={140} y={135} width={20} height={25} rx={6} fill={spec.skin} />
        <path d="M110 155 Q150 148 190 155 L195 250 L105 250 Z" fill={kilt ? spec.skin : spec.shirt} />
        {kilt ? (
          <g>
            <path d="M104 232 L196 232 L204 300 L96 300 Z" fill={spec.shirt} stroke="#8a7a5c" strokeWidth={2} />
            <rect x={102} y={228} width={96} height={12} rx={3} fill={spec.pants} />
            <path d="M138 240 L162 240 L160 296 L140 296 Z" fill={spec.pants} />
          </g>
        ) : null}
        {/* tay: cánh tay 38, cẳng tay 36 */}
        <Limb
          px={102}
          py={165}
          a={p.lShoulder}
          b={p.lElbow}
          len1={38}
          len2={34}
          w={20}
          color={spec.skin}
          cap={kilt ? null : <g transform="translate(102 168)">{sleeve}</g>}
          end={<circle cx={102} cy={165 + 38 + 36} r={11} fill={spec.skin} />}
        />
        <Limb
          px={198}
          py={165}
          a={p.rShoulder}
          b={p.rElbow}
          len1={38}
          len2={34}
          w={20}
          color={spec.skin}
          cap={kilt ? null : <g transform="translate(198 168)">{sleeve}</g>}
          end={<circle cx={198} cy={165 + 38 + 36} r={11} fill={spec.skin} />}
        />
        {/* đầu */}
        <g transform={`rotate(${p.head} 150 140)`}>
          <circle cx={102} cy={105} r={10} fill={spec.skin} />
          <circle cx={198} cy={105} r={10} fill={spec.skin} />
          <rect x={105} y={55} width={90} height={90} rx={42} fill={spec.skin} />
          <Face face={p.face} mouth={p.mouth} blink={p.blink} />
          <Hair spec={spec} layer="front" />
        </g>
      </g>
    </svg>
  );
};
