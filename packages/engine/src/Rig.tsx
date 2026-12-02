// Nhân vật cắt khớp dựng từ sheet của chủ kênh.
// Mọi tọa độ tính theo pixel của sheet gốc (assets/rig/sheet.webp), khung tham chiếu là phần "Thân".
import React from 'react';
import {Img, staticFile} from 'remotion';
import rigData from './rig.json';

type Part = {file: string; x: number; y: number; w: number; h: number; pivot?: number[]};
const RIG = rigData as Record<string, Part>;

// Điểm gắn của từng khớp trong khung "Thân" (đo từ sheet, chỉnh tay cho khít)
const ATTACH = {
  head: [1003, 236],
  shoulderL: [886, 296],
  shoulderR: [1098, 296],
  hipL: [940, 560],
  hipR: [1066, 560],
  kiltOffset: [8, -20],
  // khớp trong (dời lên một chút để hai mảnh chồng nhau, không hở khe)
  elbowL: [1343, 413],
  elbowR: [1772, 413],
  kneeL: [1468, 778],
  kneeR: [1638, 778],
} as const;
// Điểm neo đặt nhân vật xuống đất: giữa hai bàn chân
export const RIG_ANCHOR = [1003, 1074];

export type Pose = {
  bodyX?: number;
  bodyY?: number;
  bodyRot?: number;
  head?: number;
  shoulderL?: number;
  elbowL?: number;
  shoulderR?: number;
  elbowR?: number;
  hipL?: number;
  kneeL?: number;
  hipR?: number;
  kneeR?: number;
  mouth?: number; // 0 = ngậm, 1 = mở to
  blink?: boolean;
  mallet?: boolean;
};

const abs: React.CSSProperties = {position: 'absolute', left: 0, top: 0};

const PartImg: React.FC<{name: string}> = ({name}) => {
  const p = RIG[name];
  return <Img src={staticFile(p.file)} style={{...abs, left: p.x, top: p.y, width: p.w, height: p.h}} />;
};

// Đặt bộ phận sao cho điểm xoay của nó nằm tại "at" trong khung cha, rồi xoay "deg" độ.
const Joint: React.FC<{name: string; at: readonly number[]; deg?: number; before?: React.ReactNode; children?: React.ReactNode}> = ({
  name,
  at,
  deg = 0,
  before,
  children,
}) => {
  const pv = RIG[name].pivot!;
  return (
    <div
      style={{
        ...abs,
        transformOrigin: '0 0',
        transform: `translate(${at[0]}px, ${at[1]}px) rotate(${deg}deg) translate(${-pv[0]}px, ${-pv[1]}px)`,
      }}
    >
      {before}
      <PartImg name={name} />
      {children}
    </div>
  );
};

// Vồ gỗ đặt trong khung cẳng tay phải, nằm ở lòng bàn tay
const Mallet: React.FC = () => (
  <div style={{...abs, left: 1890, top: 585, transformOrigin: '0 0', transform: 'rotate(-38deg)'}}>
    <div style={{...abs, left: -8, top: -12, width: 170, height: 22, borderRadius: 10, background: '#7a4b2a', border: '3px solid #2a1a10'}} />
    <div style={{...abs, left: 140, top: -45, width: 70, height: 88, borderRadius: 14, background: '#8d5a33', border: '4px solid #2a1a10'}} />
  </div>
);

// Mặt: chớp mắt và khẩu hình vẽ chồng lên đầu (tọa độ sheet của hình "Đầu")
const Face: React.FC<{mouth: number; blink: boolean}> = ({mouth, blink}) => {
  const open = Math.max(0, Math.min(1, mouth));
  return (
    <>
      {blink
        ? [
            [472, 134],
            [519, 134],
          ].map(([x, y]) => (
            <div
              key={x}
              style={{
                ...abs,
                left: x - 15,
                top: y - 9,
                width: 30,
                height: 17,
                borderRadius: '50%',
                background: '#a8603c',
                borderBottom: '3px solid #2a1a10',
              }}
            />
          ))
        : null}
      {open > 0.05 ? (
        <div
          style={{
            ...abs,
            left: 495 - 15,
            top: 181 - 2,
            width: 30,
            height: 4 + open * 14,
            borderRadius: '40% 40% 50% 50%',
            background: '#3a1610',
            border: '2.5px solid #1d0d08',
            overflow: 'hidden',
          }}
        >
          <div style={{...abs, left: 4, top: 0, width: 22, height: 4, background: '#f4efe6', borderRadius: 2}} />
        </div>
      ) : null}
    </>
  );
};

export const RigCharacter: React.FC<{x: number; y: number; scale: number; pose: Pose; flip?: boolean}> = ({x, y, scale, pose, flip}) => {
  const p = {
    bodyX: 0,
    bodyY: 0,
    bodyRot: 0,
    head: 0,
    shoulderL: -12,
    elbowL: 0,
    shoulderR: 12,
    elbowR: 0,
    hipL: 0,
    kneeL: 0,
    hipR: 0,
    kneeR: 0,
    mouth: 0,
    blink: false,
    mallet: false,
    ...pose,
  };
  const [ax, ay] = RIG_ANCHOR;
  return (
    <div
      style={{
        ...abs,
        transformOrigin: '0 0',
        transform: `translate(${x}px, ${y}px) scale(${flip ? -scale : scale}, ${scale}) translate(${-ax}px, ${-ay}px)`,
      }}
    >
      {/* chân nằm sau váy */}
      <Joint name="thighL" at={ATTACH.hipL} deg={p.hipL} before={<Joint name="shinL" at={ATTACH.kneeL} deg={p.kneeL} />} />
      <Joint name="thighR" at={ATTACH.hipR} deg={p.hipR} before={<Joint name="shinR" at={ATTACH.kneeR} deg={p.kneeR} />} />
      {/* thân trên: tay vẽ trước để vai của thân che mối nối */}
      <div
        style={{
          ...abs,
          transformOrigin: '1003px 560px',
          transform: `translate(${p.bodyX}px, ${p.bodyY}px) rotate(${p.bodyRot}deg)`,
        }}
      >
        <Joint name="upperArmL" at={ATTACH.shoulderL} deg={p.shoulderL} before={<Joint name="forearmL" at={ATTACH.elbowL} deg={p.elbowL} />} />
        <Joint
          name="upperArmR"
          at={ATTACH.shoulderR}
          deg={p.shoulderR}
          before={
            <Joint name="forearmR" at={ATTACH.elbowR} deg={p.elbowR}>
              {p.mallet ? <Mallet /> : null}
            </Joint>
          }
        />
        <PartImg name="torso" />
        <Joint name="head" at={ATTACH.head} deg={p.head}>
          <Face mouth={p.mouth} blink={p.blink} />
        </Joint>
      </div>
      <div style={{...abs, transform: `translate(${ATTACH.kiltOffset[0]}px, ${ATTACH.kiltOffset[1]}px)`}}>
        <PartImg name="kilt" />
      </div>
    </div>
  );
};
