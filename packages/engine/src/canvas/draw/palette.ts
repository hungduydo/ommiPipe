// Ink, outline width and the shading helpers every drawing uses (nuoikenh#96).
import type {V} from '../core/vec';
import type {SceneContext} from '../scene/context';

export const INK = '#2b1610';

export const OUT = 7;

export const skinGrad = (S: SceneContext, ctx: CanvasRenderingContext2D) => {
  const g = ctx.createLinearGradient(S.cx - 260, 0, S.cx + 300, 0);
  g.addColorStop(0, S.ch.skin[0]);
  g.addColorStop(0.45, S.ch.skin[1]);
  g.addColorStop(1, S.ch.skin[2]);
  return g;
};

// draw a rim light along the light-facing (right) side of a shape
export const rim = (S: SceneContext, ctx: CanvasRenderingContext2D, path: () => void, color = S.light.rim, w = 9) => {
  ctx.save();
  path();
  ctx.clip();
  ctx.translate(-8, 3);
  path();
  ctx.strokeStyle = color;
  ctx.lineWidth = w;
  ctx.stroke();
  ctx.restore();
};

// limb segment tapering from A (radius r1) to B (radius r2)
export const capsulePath = (ctx: CanvasRenderingContext2D, A: V, B: V, r1: number, r2: number) => {
  const ang = Math.atan2(B.y - A.y, B.x - A.x);
  ctx.beginPath();
  ctx.arc(A.x, A.y, r1, ang + Math.PI / 2, ang - Math.PI / 2);
  ctx.arc(B.x, B.y, r2, ang - Math.PI / 2, ang + Math.PI / 2);
  ctx.closePath();
};
