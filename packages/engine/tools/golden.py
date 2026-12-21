#!/usr/bin/env python3
"""Golden-frame regression test for the Canvas engine.

Renders a fixed list of frames (CASES) and the renderer's post templates (TEMPLATE_CASES, nuoikenh#100),
and compares them with the reference PNGs in tests/golden/. Any engine or template change that alters
existing output shows up here.

The references are rendered in the pinned image (Dockerfile.render, linux/amd64), and that is where
the test counts (nuoikenh#52):

  pnpm test:golden:docker      # compare, then render every case again and require 0 changed pixels
  pnpm golden:update:docker    # re-create the references (only when the change is intended,
                                  # and say so in the PR: "golden frames updated because …")

`pnpm test:golden` runs the same comparison on the host for a quick look. Another OS or Chrome
build draws text differently, so a host run may report DIFF where the image does not; --update
refuses to run outside the image.

`golden.py --check DIR` compares PNGs rendered elsewhere, named like the cases, with the references
(the renderer renders ep01's frames and the post templates from its own bundles, nuoikenh#99 and #100).

A frame passes when at most TOLERANCE of its pixels differ by more than THRESHOLD (0–255).
"""
import json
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
    # ep01, the Short the renderer's render.video job is checked with (nuoikenh#99): one frame inside each
    # scene, clear of the cross-fades. The renderer renders the same frames from its own bundle and
    # compares them with these references (--check).
    ('scenes/duong-di-khoi-da/01-mo-da.json', 240, 0.5),
    ('scenes/duong-di-khoi-da/02-tren-thuyen.json', 240, 0.5),
    ('scenes/duong-di-khoi-da/03-dem-ben-song.json', 330, 0.5),
    ('scenes/duong-di-khoi-da/04-toan-canh-giza.json', 115, 0.5),
]
# The renderer's post templates (nuoikenh#100, design #37 §2): (render.still payload, golden name). Each is
# drawn at its full size from the templates bundle, with the engine's public/ for the fonts, as the
# render.still job draws it before the JPEG encode. The long payload shows the longest quote still fits.
TEMPLATES = '../renderer/templates/index.ts'
TEMPLATE_CASES = [
    ('../renderer/test/quote-card.payload.json', 'quote-card-v1.png'),
    ('../renderer/test/quote-card-long.payload.json', 'quote-card-v1-long.png'),
]
# Two CanvasScene instances in one page (tests/compositions, nuoikenh#95): each half of the frame must equal
# that scene rendered alone, pixel for pixel.
PAIR = ('scenes/hapi-dem.json', 'scenes/side-actions.json', 60, 0.5)
THRESHOLD = 8
TOLERANCE = 0.001
GOLDEN = 'tests/golden'
IN_IMAGE = os.environ.get('NUOIKENH_RENDER_IMAGE') == '1'


def name(scene, frame, scale):
    suffix = '' if scale == 0.5 else f'-x{scale:g}'
    return f"{os.path.splitext(os.path.basename(scene))[0]}-{frame:04d}{suffix}.png"


def bundle(dest, entry='src/index.ts'):
    """One webpack bundle for every case (public/ included, so fonts load from disk)."""
    subprocess.run(['npx', 'remotion', 'bundle', entry, f'--out-dir={dest}', f'--public-dir={os.path.abspath("public")}',
                    '--log=error'], check=True)


def template_props(payload, dest):
    """The composition props the render.still job passes: the payload's data and look."""
    with open(payload) as fh:
        job = json.load(fh)
    composition = f"{job['templateCodeId']}-v{job['templateVersion']}"
    with open(dest, 'w') as fh:
        json.dump({'data': job['data'], 'look': job['look']}, fh)
    return composition


def render(bundle_dir, scene, frame, scale, dest, composition='CanvasScene'):
    subprocess.run(['npx', 'remotion', 'still', bundle_dir, composition, dest, f'--frame={frame}',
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


def pair_check(tmp, bundle_dir):
    """The two-scene composition: each half equals its scene alone. Returns a failure message or None."""
    a, b, frame, scale = PAIR
    tests_bundle = os.path.join(tmp, 'bundle-tests')
    bundle(tests_bundle, 'tests/compositions/index.ts')
    props = os.path.join(tmp, 'pair-props.json')
    with open(props, 'w') as fh:
        json.dump({'a': json.load(open(a)), 'b': json.load(open(b))}, fh)
    pair = os.path.join(tmp, 'pair.png')
    render(tests_bundle, os.path.abspath(props), frame, scale, os.path.abspath(pair), composition='TwoScenes')
    both = np.asarray(Image.open(pair).convert('RGBA'))
    half = both.shape[1] // 2
    bad = []
    for i, scene in enumerate((a, b)):
        alone = os.path.join(tmp, f'alone-{i}.png')
        render(bundle_dir, scene, frame, scale, os.path.abspath(alone))
        x = np.asarray(Image.open(alone).convert('RGBA'))
        y = both[:, i * half:(i + 1) * half]
        if x.shape != y.shape or not (x == y).all():
            bad.append(os.path.basename(scene))
    label = f'two-scenes-{frame:04d}.png'
    if bad:
        return f'{label}: in one page, {", ".join(bad)} differ from the scene alone (render kept at {keep(pair, label)})'
    print(f'ok      {label}  both halves equal their scene alone')
    return None


def keep(path, label):
    dest = os.path.join('out', 'golden-diff', label)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    shutil.move(path, dest)  # across file systems: out/ is a mount in the image
    return dest


def check(directory):
    """Compares stills rendered elsewhere (named like the cases) with the references: the renderer's check."""
    names = sorted(f for f in os.listdir(directory) if f.endswith('.png'))
    if not names:
        print(f'no stills in {directory}')
        return 1
    failed = []
    for label in names:
        ref = os.path.join(GOLDEN, label)
        if not os.path.exists(ref):
            failed.append(f'{ref} is missing')
            print(f'MISSING  {ref}')
            continue
        frac, mx = compare(ref, os.path.join(directory, label))
        ok = frac <= TOLERANCE
        print(f"{'ok      ' if ok else 'DIFF    '}{ref}  changed={frac:.4%} max={mx}")
        if not ok:
            failed.append(ref)
    if failed:
        print(f'\n{len(failed)} still(s) differ from the golden frames:\n  ' + '\n  '.join(failed))
        return 1
    print(f'\nAll {len(names)} stills match the golden frames')
    return 0


def main(argv):
    if '--check' in argv:
        return check(argv[argv.index('--check') + 1])
    update = '--update' in argv
    repeat = '--repeat' in argv
    if update and not IN_IMAGE:
        print('golden.py --update runs only in the render image: pnpm golden:update:docker', file=sys.stderr)
        return 2
    if not IN_IMAGE:
        print('Host run: the references come from the render image, so text may differ here. '
              'The check that counts is pnpm test:golden:docker.\n')
    os.makedirs(GOLDEN, exist_ok=True)
    failed = []
    with tempfile.TemporaryDirectory() as tmp:
        bundle_dir = os.path.join(tmp, 'bundle')
        bundle(bundle_dir)
        templates_dir = os.path.join(tmp, 'bundle-templates')
        bundle(templates_dir, TEMPLATES)
        jobs = [(bundle_dir, 'CanvasScene', scene, frame, scale, name(scene, frame, scale)) for scene, frame, scale in CASES]
        for payload, label in TEMPLATE_CASES:
            props = os.path.abspath(os.path.join(tmp, f'props-{label}.json'))
            jobs.append((templates_dir, template_props(payload, props), props, 0, 1.0, label))
        for where, composition, props, frame, scale, label in jobs:
            ref = os.path.join(GOLDEN, label)
            out = ref if update else os.path.join(tmp, label)
            render(where, props, frame, scale, os.path.abspath(out), composition)
            if repeat:
                again = os.path.join(tmp, f'again-{label}')
                render(where, props, frame, scale, os.path.abspath(again), composition)
                if not identical(out, again):
                    failed.append(f'{label}: two renders of the same commit differ (second kept at {keep(again, "again-" + label)})')
                    print(f'UNSTABLE {label}')
            if update:
                print(f'updated  {ref}')
                continue
            if not os.path.exists(ref):
                failed.append(f'{ref} is missing (run pnpm golden:update:docker)')
                print(f'MISSING  {ref}')
                continue
            frac, mx = compare(ref, out)
            ok = frac <= TOLERANCE
            print(f"{'ok      ' if ok else 'DIFF    '}{ref}  changed={frac:.4%} max={mx}")
            if not ok:
                failed.append(f'{ref} (new render kept at {keep(out, label)})')
        if not update:
            problem = pair_check(tmp, bundle_dir)
            if problem:
                failed.append(problem)
                print(f'DIFF    {problem}')
    if failed:
        print(f'\n{len(failed)} golden check(s) failed:\n  ' + '\n  '.join(failed))
        return 1
    if not update:
        print('\nAll golden frames match, two scenes in one page draw as they do alone'
              + (', and every case renders identically twice' if repeat else ''))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
