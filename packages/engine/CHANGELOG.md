# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Removed

- Legacy prototype compositions `Pov1111`, `EgyptPov`, `RigTest`, `EgyptRig`, `Dialogue` and `CanvasEgypt`, and the files only they used (`src/Pov1111.tsx`, `src/Egypt.tsx`, `src/RigTest.tsx`, `src/EgyptRig.tsx`, `src/Rig.tsx`, `src/Dialogue.tsx`, `src/SvgCharacter.tsx`, `src/CanvasEgypt.tsx`, `src/script.ts`, `src/dialogue.json`, `src/rig.json`). `src/Root.tsx` now registers only `CanvasScene`, the composition used by the approved pipeline. The removed files stay in git history at `b7f76da`. Golden frames unchanged. (nuoikenh#41)

## [0.1.0] - 2026-12-02

### Added

- Baseline import of the Canvas video engine: `CanvasScene` composition, scene and story tooling in `tools/`, `npm test` (type check, story checker, 7 golden frames).
