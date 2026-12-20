// Engine that builds a 2D Canvas character video from a JSON file (SceneSpec). This file is composition only
// (nuoikenh#96): the Remotion component (canvas, caption, audio) and the metadata step that loads and checks the JSON.
// Each frame is redrawn from scratch; everything is a function of the frame number, so renders are always deterministic.
// core/ math · scene/ spec, context, timeline · rig/ skeleton and pose · draw/ drawing · environments/ sets · library/ loading
import React, {useLayoutEffect, useMemo, useRef} from 'react';
import {AbsoluteFill, Audio, CalculateMetadataFunction, Sequence, spring, staticFile, useCurrentFrame} from 'remotion';
import {fontFamily} from './font';
import {drawFrame} from './draw/frame';
import {ENVIRONMENT_IDS} from './environments/index';
import {resolveCharacters, resolveMotions, resolveSet} from './library/load';
import {H, W} from './scene/constants';
import {createSceneContext} from './scene/context';
import type {SceneContext} from './scene/context';
import {DEFAULTS} from './scene/defaults';
import {captionAt, impactFrames} from './scene/timeline';
import type {SceneSpec} from './scene/types';
import {checkRequirements, validateSpec} from './scene/validate';

// The engine's public names, as before the split (nuoikenh#95): import them from here.
export type {Action, Actor, Cam, CharacterProfile, Gesture, Look, Look2, MotionClip, Mood, NarrationLine, Preset, Prop, SceneSpec, SetProfile, Shot, TimelineItem, View} from './scene/types';
export type {PoseField, PoseKey} from './core/pose';
export type {SceneContext} from './scene/context';
export {createSceneContext} from './scene/context';
export {validateSpec} from './scene/validate';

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

// Video length comes from the JSON; an invalid JSON stops the render with a readable list of errors.
export const calculateSceneMetadata: CalculateMetadataFunction<SceneSpec> = async ({props}) => {
  const withSet = await resolveSet(props);
  const errors = validateSpec(withSet, ENVIRONMENT_IDS);
  if (errors.length) throw new Error('Invalid scene JSON:\n- ' + errors.join('\n- '));
  const resolved = await resolveMotions(await resolveCharacters(withSet));
  const req = checkRequirements(resolved);
  if (req.length) throw new Error('Invalid scene JSON:\n- ' + req.join('\n- '));
  const fps = props.fps ?? DEFAULTS.fps;
  return {durationInFrames: Math.round(props.durationSec * fps), fps, props: resolved};
};
