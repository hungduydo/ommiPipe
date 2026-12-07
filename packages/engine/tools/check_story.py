#!/usr/bin/env python3
"""Check a story script (kich-ban/<name>.story.json) against the video rules in the skill's
references/lessons.md, before any voice is generated or anything is rendered.

  python3 tools/check_story.py kich-ban/<name>.story.json

ERROR   = breaks an agreed rule (story.py build stops).
WARNING = should be fixed; keep it only with a reason.
Every line carries the rule id (A1, B4, ...) from lessons.md.
"""
import json
import os
import re
import sys
from collections import Counter

LIB = 'public/library'
PUBLIC = 'public'
# Narration is written in the audience's language (Vietnamese here), so turn words and number words
# are listed in Vietnamese as well as English. Add words for other audience languages as needed.
PIVOTS = ('nhưng', 'vì vậy', 'vì', 'thế nhưng', 'vậy nên', 'nhờ vậy', 'thế là', 'cho nên', 'tuy vậy',
          'but', 'so ', 'because', 'however', 'that is why')
NUMBER_WORDS = r'\b(một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|trăm|nghìn|ngàn|triệu)\b'


def load(kind, ident):
    path = os.path.join(LIB, kind, f'{ident}.json')
    if not os.path.exists(path):
        return None
    return json.load(open(path))


def audio_problem(value, public=None):
    """Why an audio file name is not usable, or None when it is.

    Unset or empty means silence and is fine. A name must be a file inside public/:
    the engine plays it with staticFile(), so anything else fails the render.
    """
    public = public or PUBLIC
    if value is None or value == '':
        return None
    if not isinstance(value, str):
        return f'must be a file name under {public}/ (got {type(value).__name__})'
    root = os.path.realpath(public)
    path = os.path.realpath(os.path.join(root, value))
    if os.path.isabs(value) or os.path.commonpath([root, path]) != root:
        return f'"{value}" is outside {public}/'
    if not os.path.isfile(path):
        return f'"{value}" not found in {public}/'
    return None


def resolve_audio(shot):
    """Set audio as the base, shot audio wins, like the engine's resolveSet."""
    st = (load('sets', shot['set']) if shot.get('set') else None) or {}
    base, own = st.get('audio') or {}, shot.get('audio') or {}
    if not isinstance(base, dict) or not isinstance(own, dict):
        return None
    return {**base, **own}


def resolve_shot(shot):
    """Shot fields win over the set, like the engine does."""
    st = load('sets', shot['set']) if shot.get('set') else {}
    st = st or {}
    bg = {**st.get('background', {}), **({'preset': shot['preset']} if 'preset' in shot else {}),
          **({'mood': shot['mood']} if 'mood' in shot else {})}
    block = {**st.get('block', {}), **shot.get('block', {})}
    return {
        'preset': bg.get('preset', 'giza'),
        'mood': bg.get('mood', 'sunset'),
        'camera': shot.get('camera', st.get('camera')),
        'block': block.get('show', bg.get('preset', 'giza') in ('giza', 'quarry')),
        'slots': st.get('slots', {}),
    }


def main_actor(shot):
    cast = shot.get('cast')
    if cast is None:
        ch = shot.get('character', {})
        return {'ref': ch.get('ref'), 'prop': 'mallet'}
    mains = [a for a in cast if a.get('main')]
    return mains[0] if mains else None


def cam_sig(cam):
    if not cam:
        return ('static', 'wide')
    a, b = cam['from'], cam.get('to', cam['from'])
    if b['zoom'] > a['zoom'] + 0.05:
        move = 'push-in'
    elif b['zoom'] < a['zoom'] - 0.05:
        move = 'pull-back'
    elif abs(b['x'] - a['x']) + abs(b['y'] - a['y']) > 40:
        move = 'pan'
    else:
        move = 'static'
    z = max(a['zoom'], b['zoom'])
    return (move, 'close' if z >= 1.5 else 'medium' if z >= 1.15 else 'wide')


def cast_sig(shot):
    cast = shot.get('cast')
    if cast is None:
        return (shot.get('character', {}).get('ref'),)
    m = main_actor(shot)
    return (m.get('ref') if m else None, tuple(sorted(a.get('ref') or '?' for a in cast)))


def dominant_action(shot):
    c = Counter(b.get('action', 'idle') for b in shot.get('beats', []))
    return c.most_common(1)[0][0] if c else 'idle'


def check(story):
    errors, warns = [], []
    shots = story.get('shots', [])
    res = [resolve_shot(s) for s in shots]
    texts = [b['text'] for s in shots for b in s.get('beats', [])]
    # ---- each scene
    for i, (s, r) in enumerate(zip(shots, res)):
        name = f"scene {i + 1} ({s.get('id', r['preset'])})"
        if s.get('set') and load('sets', s['set']) is None:
            errors.append(f"[C1] {name}: set \"{s['set']}\" not found in {LIB}/sets/")
        audio = resolve_audio(s)
        if audio is None:
            errors.append(f"[C1] {story.get('name', '?')} {name}: audio must be an object like {{\"ambience\": \"file.wav\"}}")
        for field, value in (audio or {}).items():
            why = audio_problem(value)
            if why:
                errors.append(f"[C1] {story.get('name', '?')} {name}: audio.{field} {why} (leave it unset for silence)")
        cast = s.get('cast')
        if cast is not None:
            if sum(1 for a in cast if a.get('main')) > 1:
                errors.append(f'[B4] {name}: more than one main actor')
            for a in cast:
                if a.get('ref') and load('characters', a['ref']) is None:
                    errors.append(f"[B7] {name}: character \"{a['ref']}\" not found in {LIB}/characters/")
                if a.get('slot') and a['slot'] not in r['slots'] and 'x' not in a:
                    errors.append(f"[C1] {name}: slot \"{a['slot']}\" is not defined by set \"{s.get('set')}\"")
                if a.get('action') and load('motions', a['action']) is None:
                    errors.append(f"[B3] {name}: motion \"{a['action']}\" not found in {LIB}/motions/")
            for a in cast:
                if a.get('view') not in (None, 'front', 'side'):
                    errors.append(f"[B11] {name}: cast view must be \"front\" or \"side\" (got \"{a['view']}\")")
                clip_a = load('motions', a['action']) if a.get('action') else None
                if clip_a and clip_a.get('side') and clip_a.get('defaultView') == 'side' and a.get('view') == 'front':
                    warns.append(f"[B11] {name}: {a.get('ref')} does {a['action']} facing the camera — locomotion reads as marching in place; use side view")
        m = main_actor(s)
        for b in s.get('beats', []):
            act = b.get('action', 'idle')
            clip = load('motions', act)
            if clip is None:
                errors.append(f'[B3] {name}: motion "{act}" not found in {LIB}/motions/')
                continue
            view = b.get('view') or (m or {}).get('view') or clip.get('defaultView', 'front')
            if b.get('view') not in (None, 'front', 'side'):
                errors.append(f'[B11] {name}: view must be "front" or "side" (got "{b["view"]}")')
            elif clip.get('defaultView') == 'side' and view == 'front':
                warns.append(f'[B11] {name}: {act} facing the camera reads as marching in place — use "view": "side"')
            if act != 'idle' and m is None:
                errors.append(f'[B4] {name}: "{b["text"][:40]}…" uses {act} but the scene has no main actor')
            req = clip.get('requires', {})
            if req.get('block') and not r['block']:
                errors.append(f'[B8] {name}: {act} needs a stone block, but the set has none')
            if req.get('prop') and m is not None and m.get('prop', 'mallet' if cast is None else None) != req['prop']:
                errors.append(f'[B8] {name}: {act} needs the main actor to hold "{req["prop"]}"')
            n = len(b['text'].split())
            if n < 5 or n > 18:
                warns.append(f'[A2] {name}: line has {n} words (aim for 8–16): "{b["text"][:50]}"')
        if cam_sig(r['camera'])[0] == 'static':
            warns.append(f'[B6] {name}: static camera — add a push-in, pull-back or pan')
    # ---- consecutive scenes
    for i in range(1, len(shots)):
        a, b, ra, rb = shots[i - 1], shots[i], res[i - 1], res[i]
        diff = [ra['preset'] != rb['preset'], ra['mood'] != rb['mood'], cast_sig(a) != cast_sig(b), cam_sig(ra['camera']) != cam_sig(rb['camera'])]
        label = f'scene {i} → {i + 1}'
        if sum(diff) < 2:
            same = [n for n, d in zip(['location', 'lighting', 'cast', 'camera'], diff) if not d]
            errors.append(f'[B5] {label}: differs in only {sum(diff)}/4 factors (same: {", ".join(same)})')
        if ra['preset'] == rb['preset']:
            warns.append(f'[B5] {label}: same location ({ra["preset"]})')
        ma, mb = main_actor(a), main_actor(b)
        if ma and mb and ma.get('ref') and ma.get('ref') == mb.get('ref'):
            if dominant_action(a) == dominant_action(b):
                errors.append(f'[B4] {label}: {ma.get("ref")} leads both scenes doing the same thing ({dominant_action(a)}) — change the actor, the action, or drop the character from one scene')
            else:
                warns.append(f'[B4] {label}: {ma.get("ref")} leads both scenes — keep only if the story puts them in both places')
    # ---- whole video
    refs = [main_actor(s).get('ref') for s in shots if main_actor(s)]
    if len(shots) >= 3 and len(set(refs)) == 1 and len(refs) == len(shots):
        warns.append(f'[B4] all {len(shots)} scenes are led by {refs[0]} — consider another character or an empty wide shot')
    pivots = sum(1 for t in texts if t.strip().lower().startswith(PIVOTS))
    if texts and pivots < max(1, len(texts) // 4):
        warns.append(f'[A2] only {pivots} of {len(texts)} lines open with a But/Therefore turn (aim for ≥ {max(1, len(texts) // 4)})')
    has_fact = any(re.search(r'\d', t) or re.search(NUMBER_WORDS, t.lower()) for t in texts)
    if not has_fact:
        warns.append('[A1] the narration has no numbers or years — is the verified raw material missing?')
    if has_fact and not story.get('endCaption'):
        errors.append('[A5] the narration has facts/numbers but no endCaption (source line)')
    if shots:
        fb = shots[0].get('beats', [{}])[0]
        if fb.get('action', 'idle') == 'idle' and cam_sig(res[0]['camera'])[0] == 'static':
            warns.append('[A3] static opening: the first line has no action and the camera does not move')
        if len(shots) >= 2 and cam_sig(res[0]['camera'])[-1] == cam_sig(res[-1]['camera'])[-1]:
            warns.append(f'[B5] opening and closing shots have the same framing ({cam_sig(res[0]["camera"])[-1]}) — make one close and one wide')
    return errors, warns


def report(path):
    story = json.load(open(path))
    errors, warns = check(story)
    for e in errors:
        print('ERROR   ' + e)
    for w in warns:
        print('WARNING ' + w)
    if not errors and not warns:
        print('The script passes every rule in lessons.md')
    return errors, warns


if __name__ == '__main__':
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    errs, _ = report(sys.argv[1])
    sys.exit(1 if errs else 0)
