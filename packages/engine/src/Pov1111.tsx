import React from 'react';
import {
  AbsoluteFill,
  Audio,
  Easing,
  Sequence,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import {loadFont} from '@remotion/google-fonts/BeVietnamPro';
import {BEAT, CALLEE, CAPTIONS, END_CARD, INBOX, NOTIFICATIONS} from './script';

const {fontFamily} = loadFont('normal', {
  weights: ['400', '600', '800'],
  subsets: ['vietnamese', 'latin'],
});

const C = {
  bg1: '#0b1026',
  bg2: '#1a2350',
  desk: '#3b2a1f',
  deskEdge: '#5a4030',
  skin: '#eab08a',
  skinShade: '#c98d68',
  sleeve: '#262b38',
  screen: '#f5f7fb',
  ink: '#0f172a',
  muted: '#64748b',
  line: '#e2e8f0',
  red: '#ff3b4e',
  green: '#16a34a',
  brand: '#ff7a3d',
  yellow: '#ffd43b',
};

const clamp = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'} as const;
const pad = (n: number) => String(Math.max(0, Math.floor(n))).padStart(2, '0');
const fmt = (n: number) => Math.floor(n).toLocaleString('vi-VN');

// Độ căng 0 → 1, tăng theo từng nhịp "Nhưng".
const tensionAt = (f: number) =>
  interpolate(
    f,
    [BEAT.open, BEAT.error, BEAT.inbox, BEAT.choice, BEAT.end - 1],
    [0, 0.35, 0.55, 0.8, 1],
    clamp,
  );

/* ---------------------------------- Nền ---------------------------------- */

const Room: React.FC<{f: number}> = ({f}) => {
  const dots = [
    [120, 180, 60],
    [920, 120, 90],
    [800, 560, 40],
    [200, 640, 70],
    [540, 90, 50],
  ];
  return (
    <AbsoluteFill style={{background: `radial-gradient(ellipse at 50% 30%, ${C.bg2}, ${C.bg1} 70%)`}}>
      {dots.map(([x, y, r], i) => (
        <div
          key={i}
          style={{
            position: 'absolute',
            left: x,
            top: y,
            width: r,
            height: r,
            borderRadius: '50%',
            background: i % 2 ? '#ffb86b' : '#7aa2ff',
            opacity: 0.12 + 0.06 * Math.sin(f / 20 + i),
            filter: 'blur(8px)',
          }}
        />
      ))}
      {/* mặt bàn */}
      <div
        style={{
          position: 'absolute',
          left: -40,
          right: -40,
          top: 940,
          bottom: -40,
          background: `linear-gradient(${C.deskEdge}, ${C.desk} 18%)`,
          transform: 'perspective(900px) rotateX(18deg)',
        }}
      />
    </AbsoluteFill>
  );
};

/* -------------------------------- Laptop -------------------------------- */

const Clock: React.FC<{f: number}> = ({f}) => {
  const before = f < BEAT.open;
  const text = before
    ? `23:59:${pad(interpolate(f, [0, BEAT.open - 1], [0, 59.9], clamp))}`
    : `00:00:${pad((f - BEAT.open) / 30)}`;
  const flip = spring({frame: f - BEAT.open, fps: 30, config: {damping: 10}});
  return (
    <div
      style={{
        fontSize: 92,
        fontWeight: 800,
        letterSpacing: 2,
        color: before ? C.ink : C.brand,
        transform: `scale(${before ? 1 : 0.85 + 0.15 * flip})`,
        fontVariantNumeric: 'tabular-nums',
      }}
    >
      {text}
    </div>
  );
};

const Stat: React.FC<{label: string; value: string; color?: string; blink?: boolean; f: number}> = ({
  label,
  value,
  color = C.ink,
  blink,
  f,
}) => (
  <div
    style={{
      flex: 1,
      background: '#fff',
      border: `2px solid ${C.line}`,
      borderRadius: 18,
      padding: '14px 18px',
      opacity: blink ? 0.55 + 0.45 * Math.abs(Math.sin(f / 6)) : 1,
    }}
  >
    <div style={{fontSize: 24, color: C.muted, fontWeight: 600}}>{label}</div>
    <div style={{fontSize: 46, fontWeight: 800, color, fontVariantNumeric: 'tabular-nums'}}>{value}</div>
  </div>
);

const Spinner: React.FC<{f: number}> = ({f}) => (
  <div
    style={{
      width: 54,
      height: 54,
      borderRadius: '50%',
      border: `7px solid ${C.line}`,
      borderTopColor: C.brand,
      transform: `rotate(${f * 14}deg)`,
    }}
  />
);

const Dashboard: React.FC<{f: number}> = ({f}) => {
  const waiting = interpolate(f, [BEAT.cart, BEAT.open - 20], [0, 2000], {
    ...clamp,
    easing: Easing.out(Easing.quad),
  });
  const waitingAfter = waiting + Math.max(0, f - BEAT.open) * 3.1;
  const paid = interpolate(f, [BEAT.open, BEAT.open + 25], [0, 12], clamp);
  const isOpen = f >= BEAT.open;
  return (
    <div style={{padding: '22px 30px', display: 'flex', flexDirection: 'column', gap: 18}}>
      <div style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center'}}>
        <div style={{fontSize: 30, fontWeight: 800, color: C.ink}}>Sale 11/11</div>
        <div
          style={{
            fontSize: 24,
            fontWeight: 800,
            color: '#fff',
            background: isOpen ? C.red : C.muted,
            padding: '6px 16px',
            borderRadius: 999,
          }}
        >
          {isOpen ? '● ĐANG MỞ' : 'CHƯA MỞ'}
        </div>
      </div>
      <Clock f={f} />
      <div style={{display: 'flex', gap: 16}}>
        <Stat f={f} label="Đang chờ trong giỏ" value={fmt(isOpen ? waitingAfter : waiting)} />
        <Stat f={f} label="Thanh toán xong" value={fmt(paid)} color={isOpen ? C.red : C.ink} blink={f > BEAT.open + 60} />
      </div>
      {isOpen ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 20,
            background: '#fff7ed',
            border: `2px solid #fed7aa`,
            borderRadius: 18,
            padding: '14px 20px',
          }}
        >
          <Spinner f={f} />
          <div style={{fontSize: 28, fontWeight: 600, color: C.ink}}>
            Đang xử lý thanh toán{'.'.repeat(1 + (Math.floor(f / 10) % 3))}
          </div>
        </div>
      ) : null}
    </div>
  );
};

const ErrorPage: React.FC<{f: number}> = ({f}) => {
  const local = f - BEAT.error;
  const glitch = local < 12 || (local % 47 < 3) ? (Math.sin(local * 7) * 18) : 0;
  return (
    <AbsoluteFill
      style={{
        top: 56,
        background: '#fff',
        alignItems: 'center',
        justifyContent: 'center',
        transform: `translateX(${glitch}px)`,
      }}
    >
      <div style={{fontSize: 190, fontWeight: 800, color: C.red, lineHeight: 1}}>502</div>
      <div style={{fontSize: 44, fontWeight: 800, color: C.ink}}>Bad Gateway</div>
      <div style={{fontSize: 28, color: C.muted, marginTop: 10}}>Máy chủ không phản hồi</div>
    </AbsoluteFill>
  );
};

const Laptop: React.FC<{f: number; dim: number}> = ({f, dim}) => {
  const W = 940;
  const H = 600;
  return (
    <div style={{position: 'absolute', left: (1080 - W) / 2, top: 330, width: W, filter: `brightness(${1 - dim * 0.6})`}}>
      <div
        style={{
          width: W,
          height: H,
          background: '#1f2533',
          borderRadius: 30,
          padding: 18,
          boxSizing: 'border-box',
          boxShadow: '0 40px 90px rgba(0,0,0,.55)',
        }}
      >
        <div style={{width: '100%', height: '100%', background: C.screen, borderRadius: 14, overflow: 'hidden', position: 'relative'}}>
          {/* thanh trình duyệt */}
          <div style={{height: 56, background: '#e9edf3', display: 'flex', alignItems: 'center', gap: 10, padding: '0 18px'}}>
            {['#ff5f57', '#febc2e', '#28c840'].map((c) => (
              <div key={c} style={{width: 16, height: 16, borderRadius: '50%', background: c}} />
            ))}
            <div
              style={{
                marginLeft: 14,
                flex: 1,
                background: '#fff',
                borderRadius: 10,
                fontSize: 22,
                color: C.muted,
                padding: '6px 14px',
              }}
            >
              quantri.shopcuaban.vn
            </div>
          </div>
          {f < BEAT.error ? <Dashboard f={f} /> : <ErrorPage f={f} />}
        </div>
      </div>
      <div style={{width: W + 90, marginLeft: -45, height: 36, background: '#aab4c3', borderRadius: '0 0 34px 34px'}} />
    </div>
  );
};

/* ------------------------------- Tay cầm cốc ------------------------------- */

const MugHand: React.FC<{f: number}> = ({f}) => {
  if (f >= BEAT.error) return null;
  const out = interpolate(f, [BEAT.error - 30, BEAT.error], [0, 700], {...clamp, easing: Easing.in(Easing.quad)});
  const bob = Math.sin(f / 18) * 8;
  const steam = (i: number) => ({
    position: 'absolute' as const,
    left: 70 + i * 40,
    top: -90 - ((f * 2 + i * 30) % 60),
    width: 12,
    height: 60,
    borderRadius: 10,
    background: 'rgba(255,255,255,.25)',
    opacity: 1 - ((f * 2 + i * 30) % 60) / 60,
  });
  return (
    <div style={{position: 'absolute', left: 660, top: 1220 + bob + out, width: 360, height: 760}}>
      {/* cốc */}
      <div style={{position: 'absolute', left: 30, top: 0, width: 230, height: 250}}>
        {[0, 1, 2].map((i) => (
          <div key={i} style={steam(i)} />
        ))}
        <div style={{position: 'absolute', left: 0, top: 0, width: 200, height: 240, background: '#f8fafc', borderRadius: '18px 18px 40px 40px'}}>
          <div style={{position: 'absolute', left: 30, top: 60, fontSize: 30, fontWeight: 800, color: C.brand}}>11.11</div>
        </div>
        <div
          style={{
            position: 'absolute',
            left: 180,
            top: 50,
            width: 80,
            height: 110,
            border: '22px solid #f8fafc',
            borderLeft: 'none',
            borderRadius: '0 60px 60px 0',
            boxSizing: 'border-box',
          }}
        />
      </div>
      {/* bàn tay ôm cốc */}
      <div style={{position: 'absolute', left: -20, top: 110, width: 250, height: 150, background: C.skin, borderRadius: 70, boxShadow: `inset -14px -10px 0 ${C.skinShade}`}} />
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          style={{position: 'absolute', left: -30, top: 120 + i * 42, width: 120, height: 40, background: C.skin, borderRadius: 30, boxShadow: `inset 0 -6px 0 ${C.skinShade}`}}
        />
      ))}
      {/* tay áo */}
      <div style={{position: 'absolute', left: 30, top: 230, width: 260, height: 600, background: C.sleeve, borderRadius: '60px 60px 0 0', transform: 'rotate(-8deg)'}} />
    </div>
  );
};

/* -------------------------------- Điện thoại -------------------------------- */

const Notification: React.FC<{app: string; text: string; age: number}> = ({app, text, age}) => {
  const s = spring({frame: age, fps: 30, config: {damping: 13}});
  return (
    <div
      style={{
        background: 'rgba(255,255,255,.92)',
        borderRadius: 22,
        padding: '14px 18px',
        transform: `translateY(${(1 - s) * -40}px) scale(${0.9 + 0.1 * s})`,
        opacity: s,
      }}
    >
      <div style={{fontSize: 20, fontWeight: 800, color: C.brand}}>{app}</div>
      <div style={{fontSize: 24, fontWeight: 600, color: C.ink}}>{text}</div>
    </div>
  );
};

const LockScreen: React.FC<{f: number}> = ({f}) => {
  const local = f - BEAT.cart;
  const shown = NOTIFICATIONS.map((n, i) => ({...n, at: i * 24})).filter((n) => local >= n.at);
  return (
    <AbsoluteFill style={{background: 'linear-gradient(#3b2a6b, #14183a)', padding: 22, gap: 12, paddingTop: 90}}>
      <div style={{textAlign: 'center', color: '#fff', fontSize: 30, fontWeight: 600, marginBottom: 10}}>Thứ Ba, 11 tháng 11</div>
      {shown
        .slice(-5)
        .reverse()
        .map((n) => (
          <Notification key={n.at} app={n.app} text={n.text} age={local - n.at} />
        ))}
    </AbsoluteFill>
  );
};

const CallScreen: React.FC<{f: number}> = ({f}) => {
  const local = f - BEAT.error;
  const failed = local > 115 && local < 150;
  const status = local <= 115 ? 'Đang gọi…' : failed ? 'Không trả lời' : 'Đang gọi lại…';
  const ring = (local % 40) / 40;
  return (
    <AbsoluteFill style={{background: 'linear-gradient(#1e293b, #0f172a)', alignItems: 'center', paddingTop: 150}}>
      <div style={{position: 'relative', width: 200, height: 200}}>
        {!failed ? (
          <div
            style={{
              position: 'absolute',
              inset: -40 * ring,
              borderRadius: '50%',
              border: '4px solid rgba(255,255,255,.5)',
              opacity: 1 - ring,
            }}
          />
        ) : null}
        <div
          style={{
            width: 200,
            height: 200,
            borderRadius: '50%',
            background: '#64748b',
            color: '#fff',
            fontSize: 100,
            fontWeight: 800,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {CALLEE.initial}
        </div>
      </div>
      <div style={{color: '#fff', fontSize: 44, fontWeight: 800, marginTop: 40}}>{CALLEE.name}</div>
      <div style={{color: '#cbd5e1', fontSize: 28}}>{CALLEE.role}</div>
      <div style={{color: failed ? C.red : '#e2e8f0', fontSize: 34, fontWeight: 800, marginTop: 30}}>{status}</div>
      <div
        style={{
          position: 'absolute',
          bottom: 90,
          width: 120,
          height: 120,
          borderRadius: '50%',
          background: C.red,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#fff',
          fontSize: 30,
          fontWeight: 800,
        }}
      >
        Hủy
      </div>
    </AbsoluteFill>
  );
};

const Inbox: React.FC<{f: number}> = ({f}) => {
  const local = f - BEAT.inbox;
  const step = 26;
  const shown = INBOX.map((m, i) => ({...m, at: 8 + i * step})).filter((m) => local >= m.at);
  const unread = 40 + Math.floor(local * 1.4);
  return (
    <AbsoluteFill style={{background: '#f1f5f9'}}>
      <div style={{background: '#fff', padding: '70px 24px 18px', borderBottom: `2px solid ${C.line}`}}>
        <div style={{fontSize: 30, fontWeight: 800, color: C.ink}}>Tin nhắn</div>
        <div style={{fontSize: 22, color: C.red, fontWeight: 600}}>{fmt(unread)} chưa đọc</div>
      </div>
      <div style={{position: 'absolute', left: 18, right: 18, bottom: 24, display: 'flex', flexDirection: 'column', gap: 12}}>
        {shown.slice(-6).map((m) => {
          const s = spring({frame: local - m.at, fps: 30, config: {damping: 14}});
          const bot = m.from === 'bot';
          return (
            <div
              key={m.at}
              style={{
                alignSelf: bot ? 'flex-end' : 'flex-start',
                maxWidth: '82%',
                background: bot ? C.green : '#fff',
                color: bot ? '#fff' : C.ink,
                fontSize: 25,
                fontWeight: 600,
                padding: '12px 16px',
                borderRadius: 20,
                transform: `scale(${0.8 + 0.2 * s})`,
                opacity: s,
                boxShadow: '0 4px 10px rgba(0,0,0,.08)',
              }}
            >
              {bot ? <div style={{fontSize: 17, opacity: 0.85}}>BOT TỰ ĐỘNG</div> : null}
              {m.text}
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};

const BotSwitch: React.FC<{f: number}> = ({f}) => {
  const local = f - BEAT.choice;
  const perMin = 180 + Math.floor(local / 3);
  return (
    <AbsoluteFill style={{background: '#f8fafc', padding: '90px 26px'}}>
      <div style={{fontSize: 32, fontWeight: 800, color: C.ink, marginBottom: 26}}>Cài đặt chatbot</div>
      <div
        style={{
          background: '#fff',
          borderRadius: 22,
          padding: 24,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          border: `3px solid ${C.green}`,
        }}
      >
        <div>
          <div style={{fontSize: 30, fontWeight: 800, color: C.ink}}>Bot tự trả lời</div>
          <div style={{fontSize: 22, color: C.muted}}>Đang trả lời {perMin} khách/phút</div>
        </div>
        <div style={{width: 120, height: 66, borderRadius: 40, background: C.green, position: 'relative'}}>
          <div style={{position: 'absolute', right: 6, top: 6, width: 54, height: 54, borderRadius: '50%', background: '#fff'}} />
        </div>
      </div>
      <div style={{fontSize: 24, color: C.muted, marginTop: 24, lineHeight: 1.5}}>
        Câu trả lời mặc định: “Dạ còn hàng ạ! Chốt đơn ngay nha chị”
      </div>
    </AbsoluteFill>
  );
};

const Phone: React.FC<{f: number}> = ({f}) => {
  const {fps} = useVideoConfig();
  if (f < BEAT.cart || f >= BEAT.end) return null;
  const rise = spring({frame: f - BEAT.cart, fps, config: {damping: 15}});
  const focus = spring({frame: f - BEAT.choice, fps, config: {damping: 18}});
  const vibrate = f < BEAT.open && Math.floor(f / 3) % 6 === 0 ? 6 : 0;
  const left = interpolate(focus, [0, 1], [110, 250]);
  const top = interpolate(focus, [0, 1], [1010, 760]) + (1 - rise) * 900;
  const scale = interpolate(focus, [0, 1], [1, 1.12]);
  const W = 520;
  const H = 900;
  let screen: React.ReactNode;
  if (f < BEAT.open) screen = <LockScreen f={f} />;
  else if (f < BEAT.error) screen = <LockScreen f={Math.min(f, BEAT.open + 200)} />;
  else if (f < BEAT.inbox) screen = <CallScreen f={f} />;
  else if (f < BEAT.choice) screen = <Inbox f={f} />;
  else screen = <BotSwitch f={f} />;
  return (
    <div
      style={{
        position: 'absolute',
        left: left + vibrate,
        top,
        width: W,
        height: H,
        transform: `scale(${scale}) rotate(${interpolate(focus, [0, 1], [-4, 0])}deg)`,
        transformOrigin: 'top left',
      }}
    >
      {/* lòng bàn tay phía sau */}
      <div style={{position: 'absolute', left: -40, top: 520, width: 600, height: 700, background: C.skin, borderRadius: 160, boxShadow: `inset 0 -30px 0 ${C.skinShade}`}} />
      <div style={{position: 'absolute', inset: 0, background: '#0b0f19', borderRadius: 64, padding: 16, boxShadow: '0 40px 80px rgba(0,0,0,.5)'}}>
        <div style={{position: 'relative', width: '100%', height: '100%', borderRadius: 50, overflow: 'hidden', fontFamily}}>
          {screen}
          <div style={{position: 'absolute', top: 16, left: '50%', marginLeft: -70, width: 140, height: 38, borderRadius: 20, background: '#0b0f19'}} />
        </div>
      </div>
      {/* các ngón tay bên trái */}
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          style={{position: 'absolute', left: -46, top: 430 + i * 92, width: 80, height: 70, background: C.skin, borderRadius: 36, boxShadow: `inset 8px -6px 0 ${C.skinShade}`}}
        />
      ))}
    </div>
  );
};

/* ----------------------------- Ngón cái lưỡng lự ----------------------------- */

const Thumb: React.FC<{f: number}> = ({f}) => {
  if (f < BEAT.choice || f >= BEAT.end) return null;
  const local = f - BEAT.choice;
  const enter = spring({frame: local - 20, fps: 30, config: {damping: 16}});
  const hesitate = Math.sin(local / 7) * 26 + Math.sin(local / 3.1) * 6;
  return (
    <div
      style={{
        position: 'absolute',
        left: 760 + hesitate,
        top: 1080 + (1 - enter) * 700,
        width: 150,
        height: 520,
        background: C.skin,
        borderRadius: '75px 75px 40px 40px',
        transform: 'rotate(-28deg)',
        boxShadow: `inset -14px 0 0 ${C.skinShade}`,
      }}
    >
      <div style={{position: 'absolute', left: 30, top: 18, width: 90, height: 100, borderRadius: '45px 45px 30px 30px', background: '#f6d2bb'}} />
    </div>
  );
};

/* ------------------------------ Đếm ngược 10 giây ------------------------------ */

const Countdown: React.FC<{f: number}> = ({f}) => {
  if (f < BEAT.choice + 30 || f >= BEAT.end) return null;
  const local = f - (BEAT.choice + 30);
  const span = BEAT.end - (BEAT.choice + 30);
  const n = Math.max(1, 10 - Math.floor((local / span) * 10));
  const within = (local % (span / 10)) / (span / 10);
  return (
    <div
      style={{
        position: 'absolute',
        right: 60,
        top: 300,
        fontSize: 220,
        fontWeight: 800,
        color: C.red,
        textShadow: '0 0 40px rgba(255,59,78,.7)',
        transform: `scale(${1.25 - 0.25 * Math.min(1, within * 3)})`,
        opacity: 1 - within * 0.4,
        fontVariantNumeric: 'tabular-nums',
      }}
    >
      {n}
    </div>
  );
};

/* -------------------------------- Phụ đề -------------------------------- */

const CaptionBar: React.FC<{f: number}> = ({f}) => {
  const current = [...CAPTIONS].reverse().find((c) => f >= c.at);
  if (!current || f >= BEAT.end) return null;
  const s = spring({frame: f - current.at, fps: 30, config: {damping: 14}});
  return (
    <div
      style={{
        position: 'absolute',
        left: 50,
        right: 50,
        top: 110,
        textAlign: 'center',
        transform: `translateY(${(1 - s) * -30}px)`,
        opacity: s,
      }}
    >
      <span
        style={{
          background: 'rgba(0,0,0,.78)',
          color: '#fff',
          fontSize: 54,
          fontWeight: 800,
          lineHeight: 1.45,
          padding: '8px 20px',
          borderRadius: 16,
          WebkitBoxDecorationBreak: 'clone',
          boxDecorationBreak: 'clone',
        }}
      >
        {current.lead ? <span style={{color: C.yellow}}>{current.lead} </span> : null}
        {current.text}
      </span>
    </div>
  );
};

/* -------------------------------- Kết -------------------------------- */

const EndCard: React.FC<{f: number}> = ({f}) => {
  if (f < BEAT.end) return null;
  const local = f - BEAT.end;
  const q = spring({frame: local - 12, fps: 30, config: {damping: 12}});
  const o = spring({frame: local - 40, fps: 30, config: {damping: 14}});
  const n = spring({frame: local - 70, fps: 30, config: {damping: 14}});
  return (
    <AbsoluteFill style={{background: '#000', alignItems: 'center', justifyContent: 'center', gap: 50, padding: 70}}>
      <div style={{color: '#fff', fontSize: 110, fontWeight: 800, transform: `scale(${q})`, textAlign: 'center'}}>{END_CARD.question}</div>
      <div style={{display: 'flex', gap: 30, opacity: o, transform: `translateY(${(1 - o) * 30}px)`}}>
        {END_CARD.options.map((opt, i) => (
          <div
            key={opt}
            style={{
              fontSize: 48,
              fontWeight: 800,
              color: '#fff',
              padding: '20px 36px',
              borderRadius: 24,
              border: `4px solid ${i === 0 ? C.red : C.green}`,
            }}
          >
            {opt}
          </div>
        ))}
      </div>
      <div style={{color: C.yellow, fontSize: 46, fontWeight: 600, textAlign: 'center', lineHeight: 1.4, opacity: n}}>{END_CARD.next}</div>
      <div style={{position: 'absolute', bottom: 70, color: '#94a3b8', fontSize: 26}}>{END_CARD.footer}</div>
    </AbsoluteFill>
  );
};

/* ------------------------------- Âm thanh ------------------------------- */

const Sfx: React.FC = () => {
  const ticks = [];
  for (let f = 0; f < BEAT.cart; f += 30) ticks.push(f);
  for (let f = BEAT.cart; f < BEAT.open; f += 15) ticks.push(f);
  const notifs = NOTIFICATIONS.map((_, i) => BEAT.cart + i * 24);
  const msgs = INBOX.map((_, i) => BEAT.inbox + 8 + i * 26);
  const beats = [];
  for (let f = BEAT.choice + 30; f < BEAT.end; f += 24) beats.push(f);
  return (
    <>
      {ticks.map((f) => (
        <Sequence key={`t${f}`} from={f} durationInFrames={10}>
          <Audio src={staticFile('tick.wav')} />
        </Sequence>
      ))}
      {[...notifs, ...msgs].map((f) => (
        <Sequence key={`n${f}`} from={f} durationInFrames={15}>
          <Audio src={staticFile('notif.wav')} />
        </Sequence>
      ))}
      <Sequence from={BEAT.open} durationInFrames={BEAT.end - BEAT.open}>
        <Audio
          src={staticFile('drone.wav')}
          volume={(f) => 0.25 + 0.75 * tensionAt(f + BEAT.open)}
        />
      </Sequence>
      <Sequence from={BEAT.error} durationInFrames={15}>
        <Audio src={staticFile('buzz.wav')} />
      </Sequence>
      {[BEAT.error + 20, BEAT.error + 70, BEAT.error + 155, BEAT.error + 205].map((f) => (
        <Sequence key={`r${f}`} from={f} durationInFrames={48}>
          <Audio src={staticFile('ring.wav')} volume={0.6} />
        </Sequence>
      ))}
      {beats.map((f) => (
        <Sequence key={`h${f}`} from={f} durationInFrames={14}>
          <Audio src={staticFile('heartbeat.wav')} volume={0.6} />
        </Sequence>
      ))}
      <Sequence from={BEAT.end} durationInFrames={30}>
        <Audio src={staticFile('hit.wav')} volume={0.6} />
      </Sequence>
    </>
  );
};

/* -------------------------------- Ghép -------------------------------- */

export const Pov1111: React.FC = () => {
  const f = useCurrentFrame();
  const t = tensionAt(f);
  const amp = f < BEAT.open ? 0 : 1.5 + t * 9;
  const shakeX = Math.sin(f * 1.7) * amp + Math.sin(f * 3.3) * amp * 0.5;
  const shakeY = Math.cos(f * 2.1) * amp * 0.6;
  const pulse = f >= BEAT.choice ? 0.5 + 0.5 * Math.sin((f - BEAT.choice) / 3.8) : 0;
  const dim = interpolate(f, [BEAT.choice, BEAT.choice + 20], [0, 1], clamp);
  return (
    <AbsoluteFill style={{fontFamily, overflow: 'hidden', background: '#000'}}>
      <AbsoluteFill style={{transform: `translate(${shakeX}px, ${shakeY}px) scale(1.03)`}}>
        <Room f={f} />
        <Laptop f={f} dim={dim} />
        <MugHand f={f} />
        <Phone f={f} />
        <Thumb f={f} />
      </AbsoluteFill>
      <AbsoluteFill
        style={{
          pointerEvents: 'none',
          background: `radial-gradient(ellipse at center, transparent 45%, rgba(255,20,40,${t * 0.35 + pulse * 0.15}) 100%)`,
        }}
      />
      <Countdown f={f} />
      <CaptionBar f={f} />
      <EndCard f={f} />
      <Sfx />
    </AbsoluteFill>
  );
};
