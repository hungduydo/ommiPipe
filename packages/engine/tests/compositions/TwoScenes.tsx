import React from 'react';
import {AbsoluteFill, CalculateMetadataFunction, Composition} from 'remotion';
import {CanvasScene, calculateSceneMetadata, SceneSpec} from '../../src/canvas/CanvasScene';
import hapiDem from '../../scenes/hapi-dem.json';
import sideActions from '../../scenes/side-actions.json';

// Test-only composition (nuoikenh#95, card #53 AC): two CanvasScene instances with different props in one
// page, side by side. tools/golden.py renders a frame of it and requires each half to equal that scene
// rendered alone. Not registered in src/Root.tsx, so Studio and the pipeline never see it.
type Pair = {a: SceneSpec; b: SceneSpec};

const W = 1080;
const H = 1920;

const TwoScenes: React.FC<Pair> = ({a, b}) => (
  <AbsoluteFill style={{background: '#000'}}>
    {[a, b].map((spec, i) => (
      <div key={i} style={{position: 'absolute', left: i * W, top: 0, width: W, height: H, overflow: 'hidden'}}>
        <CanvasScene {...spec} />
      </div>
    ))}
  </AbsoluteFill>
);

// Each scene's libraries are resolved exactly as for a single render.
const calculatePair: CalculateMetadataFunction<Pair> = async (args) => {
  const [a, b] = await Promise.all([args.props.a, args.props.b].map((props) => calculateSceneMetadata({...args, props, defaultProps: props})));
  return {
    durationInFrames: Math.max(a.durationInFrames ?? 1, b.durationInFrames ?? 1),
    fps: a.fps,
    props: {a: a.props as SceneSpec, b: b.props as SceneSpec},
  };
};

export const TestRoot: React.FC = () => (
  <Composition
    id="TwoScenes"
    component={TwoScenes}
    defaultProps={{a: hapiDem as SceneSpec, b: sideActions as SceneSpec}}
    calculateMetadata={calculatePair}
    durationInFrames={330}
    fps={30}
    width={W * 2}
    height={H}
  />
);
