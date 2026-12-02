// Thử nghiệm: animation có nhân vật và cảnh quan, vẽ hoàn toàn bằng SVG + code.
// Mục đích là đo "mức sàn" chất lượng khi KHÔNG có họa sĩ, không có ảnh tạo sẵn.
import React from 'react';
import {
  AbsoluteFill,
  Audio,
  Sequence,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
} from 'remotion';
import {loadFont} from '@remotion/google-fonts/BeVietnamPro';

const {fontFamily} = loadFont('normal', {weights: ['600', '800'], subsets: ['vietnamese', 'latin']});

export const EGYPT_DURATION = 480;
const S = {site: 0, chisel: 150, river: 300};
const clamp = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'} as const;

const P = {
  skin: '#a8673f',
  skinDark: '#8a5131',
  hair: '#1b1410',
  kilt: '#f4efe2',
  stone: '#e8dcc0',
  stoneDark: '#cdbd98',
  sand: '#e2b872',
  sandDark: '#c99a55',
  wood: '#7a4b2a',
  copper: '#c46f3b',
  water: '#2f6f8f',
};

/* --------------------------- Nhân vật cắt lớp (cutout) --------------------------- */

type Pose = 'walk' | 'pull' | 'hammer' | 'row';

export const Worker: React.FC<{x: number; y: number; s?: number; f: number; pose: Pose; phase?: number; flip?: boolean}> = ({
  x,
  y,
  s = 1,
  f,
  pose,
  phase = 0,
  flip,
}) => {
  const t = f / 30 + phase;
  const leg = pose === 'walk' || pose === 'pull' ? Math.sin(t * 6) * 22 : 0;
  let armA = 0;
  let armB = 0;
  if (pose === 'walk') {
    armA = -Math.sin(t * 6) * 25;
    armB = Math.sin(t * 6) * 25;
  } else if (pose === 'pull') {
    armA = -70 + Math.sin(t * 6) * 8;
    armB = -60 + Math.sin(t * 6 + 1) * 8;
  } else if (pose === 'hammer') {
    const k = (t * 1.4) % 1;
    armA = k < 0.7 ? interpolate(k, [0, 0.7], [-20, -160]) : interpolate(k, [0.7, 1], [-160, -20]);
    armB = -40;
  } else if (pose === 'row') {
    armA = -60 + Math.sin(t * 3) * 30;
    armB = -50 + Math.sin(t * 3) * 30;
  }
  const lean = pose === 'pull' ? 14 : pose === 'row' ? Math.sin(t * 3) * 8 : 0;
  const Arm = ({a, back}: {a: number; back?: boolean}) => (
    <g transform={`rotate(${a} 0 -150)`}>
      <rect x={-7} y={-152} width={14} height={72} rx={7} fill={back ? P.skinDark : P.skin} />
      <circle cx={0} cy={-80} r={9} fill={back ? P.skinDark : P.skin} />
      {pose === 'hammer' && !back ? (
        <g>
          <rect x={-4} y={-84} width={8} height={40} fill={P.wood} />
          <rect x={-18} y={-52} width={36} height={22} rx={4} fill={P.wood} />
        </g>
      ) : null}
    </g>
  );
  return (
    <g transform={`translate(${x} ${y}) scale(${flip ? -s : s} ${s})`}>
      <g transform={`rotate(${lean} 0 -90)`}>
        <Arm a={armB} back />
        <g transform={`rotate(${-leg} 0 -90)`}>
          <rect x={-16} y={-92} width={14} height={92} rx={6} fill={P.skinDark} />
        </g>
        <g transform={`rotate(${leg} 0 -90)`}>
          <rect x={2} y={-92} width={14} height={92} rx={6} fill={P.skin} />
        </g>
        <path d="M-26 -108 L26 -108 L32 -66 L-32 -66 Z" fill={P.kilt} />
        <rect x={-22} y={-162} width={44} height={60} rx={14} fill={P.skin} />
        <circle cx={0} cy={-186} r={24} fill={P.skin} />
        <path d="M-25 -188 Q-24 -214 0 -214 Q24 -214 25 -190 L25 -176 L14 -186 L-25 -176 Z" fill={P.hair} />
        <circle cx={12} cy={-186} r={3} fill={P.hair} />
        <Arm a={armA} />
      </g>
    </g>
  );
};

/* ------------------------------ Phần chung ------------------------------ */

const Sky: React.FC<{top: string; bottom: string}> = ({top, bottom}) => (
  <rect x={0} y={0} width={1080} height={1920} fill={`url(#sky-${top.slice(1)})`}>
    <title>sky</title>
  </rect>
);

const SkyDefs: React.FC<{top: string; bottom: string}> = ({top, bottom}) => (
  <defs>
    <linearGradient id={`sky-${top.slice(1)}`} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stopColor={top} />
      <stop offset="1" stopColor={bottom} />
    </linearGradient>
  </defs>
);

const Dust: React.FC<{f: number; n?: number; y0?: number}> = ({f, n = 26, y0 = 900}) => (
  <g>
    {Array.from({length: n}).map((_, i) => {
      const x = (i * 137 + f * (0.6 + (i % 5) * 0.25)) % 1180 - 50;
      const y = y0 + ((i * 89) % 700) + Math.sin(f / 20 + i) * 20;
      return <circle key={i} cx={x} cy={y} r={2 + (i % 4)} fill="#fff3d6" opacity={0.25} />;
    })}
  </g>
);

const Caption: React.FC<{f: number; at: number; lead?: string; text: string}> = ({f, at, lead, text}) => {
  const s = spring({frame: f - at, fps: 30, config: {damping: 14}});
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
        {lead ? <span style={{color: '#ffd43b'}}>{lead} </span> : null}
        {text}
      </span>
    </div>
  );
};

/* ------------------------- Cảnh 1: toàn cảnh công trường ------------------------- */

const SiteScene: React.FC = () => {
  const f = useCurrentFrame();
  const zoom = interpolate(f, [0, 150], [1, 1.12]);
  const sunY = interpolate(f, [0, 150], [720, 560]);
  const sled = interpolate(f, [0, 150], [0, 1]);
  // dốc: từ (180,1180) lên (470,840)
  const sx = 230 + sled * 160;
  const sy = 1150 - sled * 190;
  return (
    <AbsoluteFill>
      <svg viewBox="0 0 1080 1920" width={1080} height={1920} style={{transform: `scale(${zoom})`, transformOrigin: '50% 55%'}}>
        <SkyDefs top="#f6a15a" bottom="#ffe3b0" />
        <Sky top="#f6a15a" bottom="#ffe3b0" />
        <circle cx={820} cy={sunY} r={90} fill="#fff1c9" opacity={0.95} />
        {/* kim tự tháp đã xong ở xa */}
        <polygon points="700,1000 860,820 1020,1000" fill="#d9a865" />
        <polygon points="860,820 1020,1000 900,1000" fill="#c58f4f" />
        {/* đồi cát xa */}
        <path d="M0 1000 Q270 940 540 990 T1080 980 L1080 1920 L0 1920 Z" fill={P.sandDark} />
        {/* kim tự tháp đang xây */}
        <polygon points="120,1200 360,800 600,800 840,1200" fill="#e9cf9a" />
        <polygon points="600,800 840,1200 700,1200" fill="#d2b47b" />
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
          <line key={i} x1={120 + i * 30} y1={1200 - i * 50} x2={840 - i * 30} y2={1200 - i * 50} stroke="#cdb07a" strokeWidth={4} />
        ))}
        {/* dốc vận chuyển */}
        <polygon points="40,1220 200,1220 520,820 470,820" fill="#b98d56" />
        {/* xe trượt chở đá + người kéo */}
        <g>
          <line x1={sx + 40} y1={sy - 40} x2={sx + 150} y2={sy - 175} stroke="#5b3b1e" strokeWidth={4} />
          <rect x={sx - 30} y={sy - 70} width={80} height={60} fill={P.stone} stroke={P.stoneDark} strokeWidth={3} transform={`rotate(-50 ${sx} ${sy})`} />
          {[0, 1, 2].map((i) => (
            <Worker key={i} x={sx + 80 + i * 30} y={sy - 90 - i * 36} s={0.38} f={f} pose="pull" phase={i * 0.4} />
          ))}
        </g>
        {/* mặt đất gần */}
        <path d="M0 1200 Q540 1160 1080 1210 L1080 1920 L0 1920 Z" fill={P.sand} />
        {/* thợ ở tiền cảnh */}
        <Worker x={260} y={1560} s={1.25} f={f} pose="walk" />
        <rect x={600} y={1380} width={260} height={180} fill={P.stone} stroke={P.stoneDark} strokeWidth={6} />
        <Worker x={900} y={1580} s={1.3} f={f} pose="hammer" flip />
        <Dust f={f} />
      </svg>
      <Caption f={f} at={6} lead="POV:" text="Bạn là thợ đá ở công trường Giza, năm thứ 27 đời vua Khufu." />
    </AbsoluteFill>
  );
};

/* --------------------------- Cảnh 2: góc nhìn đục đá --------------------------- */

const ChiselScene: React.FC = () => {
  const f = useCurrentFrame();
  const period = 22;
  const k = (f % period) / period;
  const swing = k < 0.75 ? interpolate(k, [0, 0.75], [-55, 0], {easing: (x) => x * x}) : interpolate(k, [0.75, 1], [0, -20]);
  const impact = k >= 0.72 && k < 0.85;
  const shake = impact ? Math.sin(f * 9) * 6 : 0;
  const hits = Math.floor(f / period);
  return (
    <AbsoluteFill style={{transform: `translate(${shake}px, ${shake * 0.5}px)`}}>
      <svg viewBox="0 0 1080 1920" width={1080} height={1920}>
        <SkyDefs top="#ffb871" bottom="#ffe9c4" />
        <Sky top="#ffb871" bottom="#ffe9c4" />
        {/* hậu cảnh mờ */}
        <g style={{filter: 'blur(6px)'}} opacity={0.85}>
          <polygon points="80,900 330,560 560,560 800,900" fill="#e3c58c" />
          <path d="M0 880 Q540 840 1080 890 L1080 1100 L0 1100 Z" fill={P.sandDark} />
          <Worker x={880} y={1000} s={1.4} f={f} pose="hammer" flip phase={0.3} />
        </g>
        {/* khối đá phía trước */}
        <rect x={-20} y={1000} width={1120} height={940} fill={P.stone} />
        {Array.from({length: 9}).map((_, i) => (
          <line key={i} x1={0} y1={1080 + i * 95} x2={1080} y2={1060 + i * 97} stroke={P.stoneDark} strokeWidth={2} opacity={0.5} />
        ))}
        {/* rãnh đục sâu dần */}
        <rect x={500} y={1120} width={60 + hits * 6} height={18} rx={6} fill="#b9a67c" />
        {/* tay trái giữ đục */}
        <g>
          <rect x={505} y={980} width={22} height={190} rx={6} fill={P.copper} />
          <path d="M260 1940 L440 1260 Q470 1180 540 1190 Q600 1200 590 1270 L470 1940 Z" fill={P.skin} />
          {[0, 1, 2, 3].map((i) => (
            <rect key={i} x={480} y={1150 + i * 40} width={90} height={36} rx={18} fill={P.skin} stroke={P.skinDark} strokeWidth={3} />
          ))}
        </g>
        {/* tay phải cầm vồ gỗ, xoay quanh khuỷu */}
        <g transform={`rotate(${swing} 940 1700)`}>
          <line x1={560} y1={930} x2={930} y2={1205} stroke={P.wood} strokeWidth={26} strokeLinecap="round" />
          <rect x={456} y={862} width={124} height={118} rx={18} fill="#8d5a33" transform="rotate(-20 518 921)" />
          <path d="M1100 1960 L860 1280 Q850 1200 920 1190 Q990 1190 1000 1260 L1120 1900 Z" fill={P.skin} />
        </g>
        {/* vụn đá khi va chạm */}
        {impact
          ? Array.from({length: 10}).map((_, i) => {
              const a = (i / 10) * Math.PI - Math.PI;
              const d = (k - 0.72) * 900;
              return <circle key={i} cx={516 + Math.cos(a) * d * (0.5 + (i % 3) * 0.3)} cy={1000 + Math.sin(a) * d * 0.6} r={6 + (i % 3) * 3} fill="#f3ead4" />;
            })
          : null}
        <Dust f={f} n={18} y0={700} />
      </svg>
      <Caption f={f} at={6} text="Mỗi khối đá nặng cỡ 2,5 tấn. Dụng cụ: đục đồng và vồ gỗ." />
    </AbsoluteFill>
  );
};

/* --------------------------- Cảnh 3: chở đá trên sông --------------------------- */

const Palm: React.FC<{x: number; y: number; s: number}> = ({x, y, s}) => (
  <g transform={`translate(${x} ${y}) scale(${s})`}>
    <path d="M0 0 Q10 -80 0 -160" stroke="#6b4a2a" strokeWidth={10} fill="none" />
    {[-60, -20, 20, 60, 100].map((a) => (
      <ellipse key={a} cx={0} cy={-160} rx={70} ry={14} fill="#3f7a3a" transform={`rotate(${a} 0 -160) translate(50 0)`} />
    ))}
  </g>
);

const RiverScene: React.FC = () => {
  const f = useCurrentFrame();
  const far = -f * 0.6;
  const near = -f * 2.2;
  const bob = Math.sin(f / 12) * 8;
  const tilt = Math.sin(f / 15) * 1.5;
  const endCard = spring({frame: f - 95, fps: 30, config: {damping: 15}});
  return (
    <AbsoluteFill>
      <svg viewBox="0 0 1080 1920" width={1080} height={1920}>
        <SkyDefs top="#7fc4ec" bottom="#f9e6c2" />
        <Sky top="#7fc4ec" bottom="#f9e6c2" />
        <circle cx={240} cy={330} r={70} fill="#fff6d8" />
        {/* bờ xa + kim tự tháp */}
        <g transform={`translate(${far} 0)`}>
          <polygon points="760,900 900,740 1040,900" fill="#d9a865" />
          <path d="M-200 900 Q300 870 1400 905 L1400 960 L-200 960 Z" fill="#c8a061" />
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <Palm key={i} x={i * 210 + 40} y={905} s={0.55} />
          ))}
        </g>
        {/* sông */}
        <rect x={0} y={950} width={1080} height={970} fill={P.water} />
        {Array.from({length: 22}).map((_, i) => {
          const x = ((i * 173 + near) % 1300 + 1300) % 1300 - 110;
          const y = 990 + (i * 71) % 900;
          return <rect key={i} x={x} y={y} width={90 + (i % 3) * 40} height={5} rx={3} fill="#bfe4f2" opacity={0.5} />;
        })}
        {/* thuyền chở khối đá */}
        <g transform={`translate(110 ${1300 + bob}) rotate(${tilt} 430 0)`}>
          <line x1={430} y1={-40} x2={430} y2={-520} stroke={P.wood} strokeWidth={14} />
          <path d="M430 -500 L700 -120 L430 -110 Z" fill="#f2ead7" />
          <rect x={230} y={-150} width={260} height={150} fill={P.stone} stroke={P.stoneDark} strokeWidth={5} />
          <Worker x={120} y={-10} s={0.95} f={f} pose="row" />
          <Worker x={640} y={-10} s={0.95} f={f} pose="row" phase={0.5} flip />
          <path d="M0 0 L860 0 Q820 110 700 130 L160 130 Q40 110 0 0 Z" fill={P.wood} />
          <line x1={70} y1={20} x2={-60 + Math.sin(f / 9.5) * 40} y2={210} stroke="#5b3b1e" strokeWidth={10} />
          <line x1={800} y1={20} x2={920 + Math.sin(f / 9.5) * 40} y2={210} stroke="#5b3b1e" strokeWidth={10} />
        </g>
        {/* lau sậy tiền cảnh */}
        <g transform={`translate(${((near * 1.6) % 1080) + 1080} 0)`}>
          {Array.from({length: 14}).map((_, i) => (
            <path key={i} d={`M${i * 40 - 1080} 1920 Q${i * 40 - 1070} 1750 ${i * 40 - 1050 + Math.sin(f / 10 + i) * 10} 1640`} stroke="#4f7d33" strokeWidth={8} fill="none" />
          ))}
          {Array.from({length: 14}).map((_, i) => (
            <path key={`b${i}`} d={`M${i * 40} 1920 Q${i * 40 + 10} 1750 ${i * 40 + 30 + Math.sin(f / 10 + i) * 10} 1640`} stroke="#4f7d33" strokeWidth={8} fill="none" />
          ))}
        </g>
      </svg>
      <Caption f={f} at={6} text="Đá vôi trắng được chở bằng thuyền từ mỏ Tura tới Giza." />
      <div
        style={{
          position: 'absolute',
          left: 60,
          right: 60,
          bottom: 240,
          background: 'rgba(20,14,8,.85)',
          color: '#fff',
          borderRadius: 24,
          padding: '26px 30px',
          fontSize: 36,
          fontWeight: 600,
          lineHeight: 1.45,
          opacity: endCard,
          transform: `translateY(${(1 - endCard) * 40}px)`,
        }}
      >
        <span style={{color: '#ffd43b', fontWeight: 800}}>Chuyện thật: </span>
        nhật ký trên giấy cói của thanh tra Merer, khoảng 4.500 năm trước, ghi lại đúng những chuyến thuyền chở đá như thế này.
      </div>
    </AbsoluteFill>
  );
};

/* -------------------------------- Ghép -------------------------------- */

const Fade: React.FC<{children: React.ReactNode; len: number}> = ({children, len}) => {
  const f = useCurrentFrame();
  const o = interpolate(f, [0, 10, len - 10, len], [0, 1, 1, 0], clamp);
  return <AbsoluteFill style={{opacity: o}}>{children}</AbsoluteFill>;
};

export const EgyptPov: React.FC = () => {
  const chiselHits = [];
  for (let f = 0; f < 150; f += 22) chiselHits.push(S.chisel + f + Math.round(22 * 0.72));
  return (
    <AbsoluteFill style={{fontFamily, background: '#000'}}>
      <Sequence durationInFrames={150}>
        <Fade len={150}>
          <SiteScene />
        </Fade>
      </Sequence>
      <Sequence from={S.chisel} durationInFrames={150}>
        <Fade len={150}>
          <ChiselScene />
        </Fade>
      </Sequence>
      <Sequence from={S.river} durationInFrames={EGYPT_DURATION - S.river}>
        <Fade len={EGYPT_DURATION - S.river}>
          <RiverScene />
        </Fade>
      </Sequence>
      <Audio src={staticFile('wind.wav')} volume={0.6} />
      {chiselHits.map((f) => (
        <Sequence key={f} from={f} durationInFrames={6}>
          <Audio src={staticFile('chisel.wav')} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
};
