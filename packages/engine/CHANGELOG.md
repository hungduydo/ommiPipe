# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- In the pnpm workspace as `@nuoikenh/engine` (ADR-020, nuoikenh#99): pnpm scripts (`pnpm test` runs the tools tests and the story checks; `typecheck` is its own task), `pnpm-lock.yaml` instead of `package-lock.json`, `esbuild` as a direct devDependency (for `tools/test_environments.py`). `Dockerfile.render` builds from the repository root with a filtered `pnpm install --frozen-lockfile`; the golden frames render pixel-identical to the npm image (0 changed pixels on all nine cases). It gains the `renderer` target (nuoikenh#99). `golden.py` gains four ep01 cases (`scenes/duong-di-khoi-da`, one frame inside each scene) and `--check DIR`, which compares stills rendered elsewhere with the references. (nuoikenh#99)
- `Dockerfile.render`: the pinned render image (node 22.22.1 by digest, Debian packages from a dated snapshot, `npm ci`, Chrome Headless Shell 158.0.8127.2 from `remotion browser ensure`, linux/amd64). `npm run test:golden:docker` runs `tools/golden.py` in it with no network: it compares with `tests/golden/`, then renders every case again and fails on any changed pixel. `npm run golden:update:docker` re-creates the references; `golden.py --update` refuses to run outside the image. Two full-scale cases (`tho-da-0031-x1`, front; `side-actions-0060-x1`, side). The CI job `golden` in `.github/workflows/engine.yml` runs it on every PR that touches `packages/engine/`, and fails one that changes `tests/golden/` without a "Golden frames updated because …" line. The renderer service (nuoikenh#49) builds on the `render-base` stage. (nuoikenh#52)

### Changed

- Engine refactor B (card #53, slice nuoikenh#96). No behaviour change: all golden frames are unchanged.
  - `src/canvas/draw/` (palette, `character/` front, side, limbs and props, block, effects, `frame.ts`), `environments/` and `library/load.ts`. `CanvasScene.tsx` is composition only (107 lines).
  - Environments: one file per set (giza, giza-wide, quarry, river, boat) implementing `{id, drawBack, drawFront?, sway?}`, plus a registry in `environments/index.ts`. To add one: a file and one registry entry.
  - `Preset` is a string. An unknown preset in `background` or a shot fails validation naming it and listing the known ones (`validateSpec(spec, presets)` takes the registry's ids). `tools/test_environments.py` checks it.
  - `tools/test_engine_layout.py`: no file under `src/canvas` over 600 lines; `draw/` and `environments/` import no React or Remotion.
- Engine refactor A (card #53, slice nuoikenh#95). No behaviour change: all golden frames are unchanged.
  - No module-level state: `createSceneContext(spec)` builds a `SceneContext` per `CanvasScene` instance (resolved spec, drawing cursor, pose caches, far-limb shade), passed as the first argument. Two scenes in one page no longer overwrite each other.
  - `src/canvas/core/` (vector math, easing and the spring, rng, IK, poses and sampling), `scene/` (spec types, defaults, constants, validation, context, timeline) and `rig/` (skeleton, constraints and contact solve, per-frame pose). They import no React, Remotion or canvas code.
  - `CanvasScene.tsx` keeps the drawing, the component and library loading (card B, nuoikenh#96), and still exports every name it exported before.
  - `npm run test:golden:docker` also renders two scenes in one page (`tests/compositions`, not in `Root.tsx`) and requires each half to equal that scene alone. `tools/test_engine_layout.py` (in `test:tools`) checks the module rules.
- Golden frames updated because they are now rendered in the pinned Linux image instead of on macOS arm64, and with the vendored font. All nine references come from `npm run golden:update:docker`. (nuoikenh#52)
- Be Vietnam Pro (600, 800) is served from `public/fonts/be-vietnam-pro/` (google/fonts at `beb9d30`, SIL OFL 1.1 with `OFL.txt`) instead of `@remotion/google-fonts`, so a render needs no network. Same typeface; glyph spacing moves by a pixel or two against the Google subsets. `@remotion/google-fonts` is removed. (nuoikenh#52)

- `CanvasScene` has no default sounds: `audio.ambience` and `audio.impact` are optional, and an unset or empty value renders silence. The library sets no longer name an ambience. Scene clips render with `--enforce-audio-track`, so the stitch still gets a (silent) track. Cleared sound effects come with nuoikenh#35. (nuoikenh#75)
- `tools/check_story.py` fails a story whose resolved audio (set, then shot) names a file that is missing from `public/` or outside it; the message names the story and the field. Unit tests in `tools/test_check_story.py` run in `npm test`. (nuoikenh#75)

### Fixed

- Final video output now meets the E4 spec: voice-over wavs are made at 48 kHz (`tts()`), and the stitch writes AAC 48 kHz with `-movflags +faststart` (the `moov` atom before `mdat`). Existing voice files regenerate with `build --regen-voice`. Video frames and golden frames unchanged. (nuoikenh#51)

### Removed

- Before the public push (D40): the retired PNG-rig material `assets/rig/`, `public/rig/`, `tools/extract_parts.py` and `tools/segment.py`, and the ten sound files with no recorded source (`public/{buzz,chisel,drone,heartbeat,hit,notif,ring,tick,water,wind}.wav`). `ops/history/strip.txt` lists these paths for the history rewrite on import (nuoikenh#69). Golden frames unchanged. (nuoikenh#75)
- Legacy prototype compositions `Pov1111`, `EgyptPov`, `RigTest`, `EgyptRig`, `Dialogue` and `CanvasEgypt`, and the files only they used (`src/Pov1111.tsx`, `src/Egypt.tsx`, `src/RigTest.tsx`, `src/EgyptRig.tsx`, `src/Rig.tsx`, `src/Dialogue.tsx`, `src/SvgCharacter.tsx`, `src/CanvasEgypt.tsx`, `src/script.ts`, `src/dialogue.json`, `src/rig.json`). `src/Root.tsx` now registers only `CanvasScene`, the composition used by the approved pipeline. The removed files stay in git history at `b7f76da`. Golden frames unchanged. (nuoikenh#41)

## [0.1.0] - 2026-12-02

### Added

- Baseline import of the Canvas video engine: `CanvasScene` composition, scene and story tooling in `tools/`, `npm test` (type check, story checker, 7 golden frames).
