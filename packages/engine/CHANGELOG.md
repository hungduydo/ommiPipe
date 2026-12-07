# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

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
