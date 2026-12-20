// An environment: what is drawn behind the actors (and, if it has one, in front of them) (nuoikenh#96).
// The scene JSON names one by id in background.preset or a shot's preset; the registry is environments/index.ts.
import type {V} from '../core/vec';
import type {SceneContext} from '../scene/context';

export type Environment = {
  id: string;
  // Sky, ground and set, drawn with the context's current shot lighting (S.bg, S.light).
  drawBack: (ctx: CanvasRenderingContext2D, f: number, S: SceneContext) => void;
  // Anything in front of the actors. None of the current environments has one.
  drawFront?: (ctx: CanvasRenderingContext2D, f: number, S: SceneContext) => void;
  // Camera sway at frame f, in pixels, added before the impact shake.
  sway?: (f: number) => V;
};
