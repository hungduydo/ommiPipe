#!/usr/bin/env python3
"""Generate side-view key poses for a walk or run cycle and write them into the motion clip's "side" block.

  python3 tools/gait.py walk     # updates public/library/motions/walk.json
  python3 tools/gait.py run

Why a generator: in profile the stance foot must slide back at exactly the travel speed, the swing foot must
lift on an arc, and the hips must bob twice per cycle. Writing 16 keys of that by hand is error-prone.
Tune the numbers in GAITS and re-run; the front-view keys of the clip are left untouched.
"""
import json
import math
import sys

STANCE = 22  # must match SIDE_STANCE in CanvasScene.tsx (far foot ahead, near foot behind)
KEYS = 16

GAITS = {
    # frames: cycle length; travel: px/frame; duty: share of the cycle a foot is on the ground;
    # lift: swing-foot height; bob: hip up/down; drop: base hip lowering; lean: forward spine lean;
    # arm: arm swing (deg); elbow: base forward elbow bend; pump: extra elbow bend on the forward swing
    'walk': dict(frames=32, travel=12, duty=0.6, lift=80, bob=6, drop=8, lean=4, arm=24, elbow=14, pump=16, kick=0),
    'run': dict(frames=22, travel=24, duty=0.4, lift=230, bob=16, drop=8, lean=16, arm=46, elbow=80, pump=14, kick=160),
}


def foot(phase, g):
    """Foot offset (forward x, lift) relative to the hips for a leg at this phase (0 = heel strike)."""
    n, duty = g['frames'], g['duty']
    span = g['travel'] * duty * n  # distance the body moves while the foot is planted
    phase %= 1.0
    if phase < duty:
        u = phase / duty
        return span / 2 - span * u, 0.0
    s = (phase - duty) / (1 - duty)
    ease = 0.5 - 0.5 * math.cos(math.pi * s)
    x = -span / 2 + span * ease
    lift = g['lift'] * math.sin(math.pi * min(1, s * 1.1)) ** 1.2
    # run: the heel kicks up behind the body early in the swing
    x -= g['kick'] * math.sin(math.pi * s) * (1 - s) * 0.6
    return x, lift


def pose(phase, g):
    lx, ly = foot(phase, g)          # left = far leg, heel strike at phase 0
    rx, ry = foot(phase + 0.5, g)    # right = near leg, half a cycle later
    c = math.cos(2 * math.pi * phase)
    duty = g['duty']
    # hips lowest just after each heel strike, highest mid-stance (walk) / mid-flight (run)
    bob = math.cos(4 * math.pi * (phase - (0.08 if g['kick'] == 0 else duty / 2)))
    p = {
        'fLx': round(lx - STANCE, 1), 'fLy': round(ly, 1),
        'fRx': round(rx + STANCE, 1), 'fRy': round(ry, 1),
        'rootY': round(g['drop'] + g['bob'] * bob, 1),
        'spine': g['lean'], 'head': -round(g['lean'] * 0.6, 1),
        # arms swing opposite to the leg on the same side; in side view both arms use "forward" = shL +, shR -
        'shL': round(-g['arm'] * c, 1), 'elL': round(g['elbow'] + g['pump'] * max(0, -c), 1),
        'shR': round(-g['arm'] * c, 1), 'elR': round(-(g['elbow'] + g['pump'] * max(0, c)), 1),
        'wrL': 8, 'wrR': -8,
    }
    return p


def main(name):
    g = GAITS[name]
    path = f'public/library/motions/{name}.json'
    clip = json.load(open(path))
    keys = [{'t': round(i / KEYS, 4), 'pose': pose(i / KEYS, g), 'ease': 'linear'} for i in range(KEYS)]
    clip['defaultView'] = 'side'
    clip['side'] = {'frames': g['frames'], 'travel': g['travel'], 'keys': keys}
    json.dump(clip, open(path, 'w'), indent=1, ensure_ascii=False)
    print(f'{path}: side cycle {g["frames"]} f, travel {g["travel"]} px/f, {KEYS} keys')


if __name__ == '__main__':
    if len(sys.argv) < 2 or sys.argv[1] not in GAITS:
        raise SystemExit(__doc__)
    main(sys.argv[1])
