// The current actor at frame f, front or side, with its prop (nuoikenh#96).
import {drawHead, drawKilt, drawTorso} from './front';
import {drawArm, drawLeg} from './limbs';
import {drawMallet, drawOar, drawPapyrus, drawScroll} from './props';
import {drawHeadSide, drawKiltSide, drawTorsoSide} from './side';
import {skinGrad} from '../palette';
import {rigAt} from '../../rig/animate';
import type {Rig} from '../../rig/rig';
import {GROUND} from '../../scene/constants';
import type {SceneContext} from '../../scene/context';
import {clipStateAt, itemAt, viewAt} from '../../scene/timeline';
import type {Prop} from '../../scene/types';

export const drawCharacter = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number) => {
  const r = rigAt(S, f);
  const skin = skinGrad(S, ctx);
  const view = viewAt(S, f);
  // shadow under the feet
  ctx.fillStyle = 'rgba(70,25,15,0.35)';
  ctx.beginPath();
  if (view === 'side') ctx.ellipse(r.hip.x + 10, GROUND + 4, 210, 30, 0, 0, Math.PI * 2);
  else ctx.ellipse(r.hip.x - 60, GROUND + 4, 260, 34, 0, 0, Math.PI * 2); // follows root motion
  ctx.fill();
  if (view === 'side') return drawCharacterSide(S, ctx, f, r, skin);
  const act = itemAt(S, f)?.type;
  const leftFront = act === 'write' || act === 'row'; // left hand holds an item in front of the body
  const drawLeftArm = () => {
    drawArm(S, ctx, r.sL, r.eL, r.wL, r.hL, r.handAngL, skin, 'outline', true);
    drawArm(S, ctx, r.sL, r.eL, r.wL, r.hL, r.handAngL, skin, 'fill', true);
  };
  if (!leftFront) drawLeftArm();
  // legs: stroke both outlines first, then fill, so the seam doesn't show
  drawLeg(S, ctx, r.hipL, r.kneeL, r.ankL, skin, 'outline');
  drawLeg(S, ctx, r.hipR, r.kneeR, r.ankR, skin, 'outline');
  drawLeg(S, ctx, r.hipL, r.kneeL, r.ankL, skin, 'fill');
  drawLeg(S, ctx, r.hipR, r.kneeR, r.ankR, skin, 'fill');
  drawTorso(S, ctx, r, skin);
  drawKilt(S, ctx, r);
  const prop = S.actors[S.actorIdx]?.prop ?? 'mallet';
  if (prop === 'papyrus') {
    if (act === 'write') drawPapyrus(ctx, r, f);
    else drawScroll(ctx, r);
  }
  if (prop === 'oar') drawOar(ctx, r);
  if (leftFront) drawLeftArm();
  // layer order: when the mallet is raised behind the head, draw right arm + mallet before the head (so it sits behind)
  const behindHead = r.hR.y < r.head.y + 60;
  const drawRightArm = () => drawRightArmAndProp(S, ctx, f, r, skin, prop);
  if (behindHead) drawRightArm();
  drawHead(S, ctx, r, f, skin);
  if (!behindHead) drawRightArm();
  return r;
};

// right arm with the mallet (and its motion trail during the swing)
export const drawRightArmAndProp = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number, r: Rig, skin: CanvasGradient, prop: Prop) => {
  const hs = prop === 'mallet' ? clipStateAt(S, f) : undefined;
  const tr = hs?.clip.trail;
  if (hs && tr) {
    const k = hs.k;
    if (k > tr[0] && k < tr[1]) {
      for (let i = 3; i >= 1; i--) {
        const p = rigAt(S, f - i * 0.6);
        drawMallet(ctx, p.hR, p.mallet, 0.12 * (4 - i));
      }
    }
  }
  if (prop === 'mallet') drawMallet(ctx, r.hR, r.mallet);
  drawArm(S, ctx, r.sR, r.eR, r.wR, r.hR, r.handAngR, skin, 'outline', true);
  drawArm(S, ctx, r.sR, r.eR, r.wR, r.hR, r.handAngR, skin, 'fill', true);
};

// Side view layer order, back to front: far (left) arm, far leg, near leg, torso, kilt, held items, head,
// near (right) arm with its prop. Far limbs are shaded darker.
export const drawCharacterSide = (S: SceneContext, ctx: CanvasRenderingContext2D, f: number, r: Rig, skin: CanvasGradient) => {
  const act = itemAt(S, f)?.type;
  const prop = S.actors[S.actorIdx]?.prop ?? 'mallet';
  S.farShade = 0.22;
  drawArm(S, ctx, r.sL, r.eL, r.wL, r.hL, r.handAngL, skin, 'outline', true);
  drawArm(S, ctx, r.sL, r.eL, r.wL, r.hL, r.handAngL, skin, 'fill', true);
  drawLeg(S, ctx, r.hipL, r.kneeL, r.ankL, skin, 'outline', true);
  drawLeg(S, ctx, r.hipL, r.kneeL, r.ankL, skin, 'fill', true);
  S.farShade = 0;
  drawLeg(S, ctx, r.hipR, r.kneeR, r.ankR, skin, 'outline', true);
  drawLeg(S, ctx, r.hipR, r.kneeR, r.ankR, skin, 'fill', true);
  drawTorsoSide(S, ctx, r, skin);
  drawKiltSide(S, ctx, r);
  if (prop === 'papyrus') {
    if (act === 'write') drawPapyrus(ctx, r, f, 'side');
    else drawScroll(ctx, r);
  }
  if (prop === 'oar') drawOar(ctx, r);
  drawHeadSide(S, ctx, r, f, skin);
  drawRightArmAndProp(S, ctx, f, r, skin, prop);
  return r;
};
