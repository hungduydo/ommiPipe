#!/usr/bin/env python3
"""Golden-frame regression test for the Canvas engine.

Renders a fixed list of frames (CASES) and compares them with the reference PNGs in
tests/golden/. Any engine change that alters existing output shows up here.

The references are rendered in the pinned image (Dockerfile.render, linux/amd64), and that is where
the test counts (nuoikenh#52):

  npm run test:golden:docker      # compare, then render every case again and require 0 changed pixels
  npm run golden:update:docker    # re-create the references (only when the change is intended,
                                  # and say so in the PR: "golden frames updated because …")

`npm run test:golden` runs the same comparison on the host for a quick look. Another OS or Chrome
build draws text differently, so a host run may report DIFF where the image does not; --update
refuses to run outside the image.

A frame passes when at most TOLERANCE of its pixels differ by more than THRESHOLD (0–255).
"""
import os
import shutil
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image

# (scene file, frame, scale): front view, several moods/locations, side view, a view turn, two actors,
# and one front and one side frame at full scale (1080×1920), as the platforms get them.
CASES = [
    ('scenes/tho-da.json', 31, 0.5),
    ('scenes/hapi-dem.json', 60, 0.5),
    ('scenes/dem-trang.json', 45, 0.5),
    ('scenes/motion-test.json', 40, 0.5),
    ('scenes/side-actions.json', 60, 0.5),
    ('scenes/view-demo.json', 40, 0.5),
    ('scenes/view-demo.json', 95, 0.5),
    ('scenes/tho-da.json', 31, 1.0),
    ('scenes/side-actions.json', 60, 1.0),
]
THRESHOLD = 8
TOLERANCE = 0.001
GOLDEN = 'tests/golden'
IN_IMAGE = os.environ.get('NUOIKENH_RENDER_IMAGE') == '1'


def name(scene, frame, scale):
    suffix = '' if scale == 0.5 else f'-x{scale:g}'
    return f"{os.path.splitext(os.path.basename(scene))[0]}-{frame:04d}{suffix}.png"


def bundle(dest):
    """One webpack bundle for every case (public/ included, so fonts load from disk)."""
    subprocess.run(['npx', 'remotion', 'bundle', 'src/index.ts', f'--out-dir={dest}', '--log=error'], check=True)


def render(bundle_dir, scene, frame, scale, dest):
    subprocess.run(['npx', 'remotion', 'still', bundle_dir, 'CanvasScene', dest, f'--frame={frame}',
                    f'--scale={scale}', f'--props={scene}', '--log=error'], check=True)


def compare(a, b):
    """(fraction of pixels whose largest channel difference is above THRESHOLD, largest difference)."""
    x = np.asarray(Image.open(a).convert('RGB'), dtype=np.int16)
    y = np.asarray(Image.open(b).convert('RGB'), dtype=np.int16)
    if x.shape != y.shape:
        return 1.0, 255
    d = np.abs(x - y).max(axis=2)
    return float((d > THRESHOLD).mean()), int(d.max())


def identical(a, b):
    x = np.asarray(Image.open(a).convert('RGBA'))
    y = np.asarray(Image.open(b).convert('RGBA'))
    return x.shape == y.shape and bool((x == y).all())


def keep(path, label):
    dest = os.path.join('out', 'golden-diff', label)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    shutil.move(path, dest)  # across file systems: out/ is a mount in the image
    return dest


def main(argv):
    update = '--update' in argv
    repeat = '--repeat' in argv
    if update and not IN_IMAGE:
        print('golden.py --update runs only in the render image: npm run golden:update:docker', file=sys.stderr)
        return 2
    if not IN_IMAGE:
        print('Host run: the references come from the render image, so text may differ here. '
              'The check that counts is npm run test:golden:docker.\n')
    os.makedirs(GOLDEN, exist_ok=True)
    failed = []
    with tempfile.TemporaryDirectory() as tmp:
        bundle_dir = os.path.join(tmp, 'bundle')
        bundle(bundle_dir)
        for scene, frame, scale in CASES:
            label = name(scene, frame, scale)
            ref = os.path.join(GOLDEN, label)
            out = ref if update else os.path.join(tmp, label)
            render(bundle_dir, scene, frame, scale, os.path.abspath(out))
            if repeat:
                again = os.path.join(tmp, f'again-{label}')
                render(bundle_dir, scene, frame, scale, os.path.abspath(again))
                if not identical(out, again):
                    failed.append(f'{label}: two renders of the same commit differ (second kept at {keep(again, "again-" + label)})')
                    print(f'UNSTABLE {label}')
            if update:
                print(f'updated  {ref}')
                continue
            if not os.path.exists(ref):
                failed.append(f'{ref} is missing (run npm run golden:update:docker)')
                print(f'MISSING  {ref}')
                continue
            frac, mx = compare(ref, out)
            ok = frac <= TOLERANCE
            print(f"{'ok      ' if ok else 'DIFF    '}{ref}  changed={frac:.4%} max={mx}")
            if not ok:
                failed.append(f'{ref} (new render kept at {keep(out, label)})')
    if failed:
        print(f'\n{len(failed)} golden check(s) failed:\n  ' + '\n  '.join(failed))
        return 1
    if not update:
        print('\nAll golden frames match' + (', and every case renders identically twice' if repeat else ''))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
