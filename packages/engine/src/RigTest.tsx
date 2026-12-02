import React from 'react';
import {AbsoluteFill} from 'remotion';
import {RigCharacter} from './Rig';

export const RigTest: React.FC = () => (
  <AbsoluteFill style={{background: '#9fb7c9'}}>
    <RigCharacter x={300} y={1000} scale={0.85} pose={{}} />
    <RigCharacter x={800} y={1000} scale={0.85} pose={{shoulderR: -110, elbowR: -40, mallet: true, shoulderL: 20, elbowL: 60, mouth: 1, blink: true, hipL: 10, kneeL: -15}} />
    <RigCharacter x={540} y={1880} scale={0.6} pose={{shoulderR: -20, elbowR: 30, mallet: true, bodyRot: 4, head: -6}} />
  </AbsoluteFill>
);
