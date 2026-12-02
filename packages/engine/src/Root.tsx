import React from 'react';
import {Composition} from 'remotion';
import {Pov1111} from './Pov1111';
import {EgyptPov, EGYPT_DURATION} from './Egypt';
import {DURATION, FPS} from './script';
import {RigTest} from './RigTest';
import {CanvasScene, calculateSceneMetadata, SceneSpec} from './canvas/CanvasScene';
import thoDa from '../scenes/tho-da.json';
import {CanvasEgypt, CANVAS_DURATION} from './CanvasEgypt';
import {Dialogue, DIALOGUE_DURATION} from './Dialogue';
import {EgyptRig, EGYPT_RIG_DURATION} from './EgyptRig';

export const RemotionRoot: React.FC = () => (
  <>
    <Composition id="Pov1111" component={Pov1111} durationInFrames={DURATION} fps={FPS} width={1080} height={1920} />
    <Composition id="EgyptPov" component={EgyptPov} durationInFrames={EGYPT_DURATION} fps={FPS} width={1080} height={1920} />
    <Composition id="RigTest" component={RigTest} durationInFrames={30} fps={FPS} width={1080} height={1920} />
    <Composition id="EgyptRig" component={EgyptRig} durationInFrames={EGYPT_RIG_DURATION} fps={FPS} width={1080} height={1920} />
    <Composition id="Dialogue" component={Dialogue} durationInFrames={DIALOGUE_DURATION} fps={FPS} width={1080} height={1920} />
    <Composition id="CanvasEgypt" component={CanvasEgypt} durationInFrames={CANVAS_DURATION} fps={FPS} width={1080} height={1920} />
    <Composition
      id="CanvasScene"
      component={CanvasScene}
      defaultProps={thoDa as SceneSpec}
      calculateMetadata={calculateSceneMetadata}
      durationInFrames={330}
      fps={FPS}
      width={1080}
      height={1920}
    />
  </>
);
