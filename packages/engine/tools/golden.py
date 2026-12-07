#!/usr/bin/env python3
"""Golden-frame regression test for the Canvas engine.

Renders a fixed list of frames (CASES) and compares them with the reference PNGs in
tests/golden/. Any engine change that alters existing output shows up here.

  python3 tools/golden.py            # compare (exit 1 on a difference)
  python3 tools/golden.py --update   # re-create the references (only when the change is intended,
                                     # and say so in the PR: "golden frames updated because …")

A frame passes when at most TOLERANCE of its pixels differ by more than THRESHOLD (0–255).
The references are rendered on macOS (arm64); another OS or Chrome build may differ slightly.
"""
import os
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image

# (scene file, frame) — front view, several moods/locations, side view, a view turn, two actors.
CASES = [
    ('scenes/tho-da.json', 31),
    ('scenes/hapi-dem.json', 60),
    ('scenes/dem-trang.json', 45),
    ('scenes/motion-test.json', 40),
    ('scenes/side-actions.json', 60),
    ('scenes/view-demo.json', 40),
    ('scenes/view-demo.json', 95),
]
SCALE = 0.5
THRESHOLD = 8
TOLERANCE = 0.001
GOLDEN = 'tests/golden'


def name(scene, frame):
    return f"{os.path.splitext(os.path.basename(scene))[0]}-{frame:04d}.png"


def render(scene, frame, dest):
    subprocess.run(['npx', 'remotion', 'still', 'CanvasScene', dest, f'--frame={frame}',
                    f'--scale={SCALE}', f'--props={scene}', '--log=error'], check=True)


def compare(a, b):
    x = np.asarray(Image.open(a).convert('RGB'), dtype=np.int16)
    y = np.asarray(Image.open(b).convert('RGB'), dtype=np.int16)
    if x.shape != y.shape:
        return 1.0, 255
    d = np.abs(x - y).max(axis=2)
    return float((d > THRESHOLD).mean()), int(d.max())


def main():
    update = '--update' in sys.argv
    os.makedirs(GOLDEN, exist_ok=True)
    failed = []
    with tempfile.TemporaryDirectory() as tmp:
        for scene, frame in CASES:
            ref = os.path.join(GOLDEN, name(scene, frame))
            out = ref if update else os.path.join(tmp, name(scene, frame))
            render(scene, frame, os.path.abspath(out))
            if update:
                print(f'updated  {ref}')
                continue
            if not os.path.exists(ref):
                failed.append(ref)
                print(f'MISSING  {ref} (run with --update)')
                continue
            frac, mx = compare(ref, out)
            ok = frac <= TOLERANCE
            print(f"{'ok      ' if ok else 'DIFF    '}{ref}  changed={frac:.4%} max={mx}")
            if not ok:
                keep = os.path.join('out', 'golden-diff', name(scene, frame))
                os.makedirs(os.path.dirname(keep), exist_ok=True)
                os.replace(out, keep)
                failed.append(f'{ref} (new render kept at {keep})')
    if failed:
        print(f'\n{len(failed)} golden frame(s) differ:\n  ' + '\n  '.join(failed))
        sys.exit(1)
    print('\nAll golden frames match' if not update else '')


if __name__ == '__main__':
    main()
