import React from 'react';
import {Composition} from 'remotion';
import {CanvasScene, calculateSceneMetadata, SceneSpec} from './canvas/CanvasScene';
import thoDa from '../scenes/tho-da.json';

const FPS = 30;

export const RemotionRoot: React.FC = () => (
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
);
