#!/usr/bin/env python3
"""Narrated story video, scene by scene: build → render each scene in parallel → stitch.

  python3 tools/story.py build  kich-ban/<name>.story.json [--regen-voice] [--skip-check]
  python3 tools/story.py render kich-ban/<name>.story.json [--jobs 2] [--force]

build:  checks the script (tools/check_story.py), generates the voice-over public/vo/<name>-NN.wav
        (existing files are kept), times everything to the voice, and writes one scene file per shot
        to scenes/<name>/NN-<id>.json (times relative to the scene) plus scenes/<name>/manifest.json.
render: renders each scene to out/<name>/NN-<id>.mp4. A scene whose JSON, engine, set, characters
        and motions are unchanged is reused. Then the scenes are joined with cross-fades and the
        voice-over is mixed in → out/<name>.mp4.
"""
import concurrent.futures as cf
import hashlib, json, math, os, platform, subprocess, sys, tempfile, time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import check_story  # noqa: E402

ENGINE = 'src/canvas/CanvasScene.tsx'
LIB = 'public/library'


def run(cmd, **kw):
    return subprocess.run(cmd, check=True, capture_output=True, text=True, **kw).stdout


def duration(path):
    return float(run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path]).strip())


def tts(text, out_wav, voice):
    """Draft voice with macOS `say`. For the published video, overwrite the wav files with a real voice."""
    if voice.get('engine', 'say') != 'say':
        raise SystemExit(f"Unsupported voice engine: {voice.get('engine')}")
    with tempfile.TemporaryDirectory() as d:
        aiff = os.path.join(d, 'a.aiff')
        run(['say', '-v', voice.get('voice', 'Linh'), '-r', str(voice.get('rate', 165)), '-o', aiff, text])
        run(['ffmpeg', '-loglevel', 'error', '-y', '-i', aiff, '-ar', '48000', '-ac', '1', out_wav])


def motion_frames(motion_id):
    clip = check_story.load('motions', motion_id)
    if clip is None:
        raise SystemExit(f'Motion "{motion_id}" not found in {LIB}/motions/')
    return clip


# ----------------------------------------------------------------- build
def build(story_path, regen=False, skip_check=False):
    errs, _ = check_story.report(story_path)
    if errs and not skip_check:
        raise SystemExit('The script does not pass the checks (see ERROR lines; rule ids are in lessons.md). '
                         'Fix it and run again, or use --skip-check only if the user explicitly wants it this way.')
    st = json.load(open(story_path))
    name = st['name']
    gap, lead, tail, xf = st.get('gap', 0.4), st.get('leadIn', 0.3), st.get('tail', 2.5), st.get('xfade', 0.5)
    os.makedirs('public/vo', exist_ok=True)
    outdir = f'scenes/{name}'
    os.makedirs(outdir, exist_ok=True)
    for old in os.listdir(outdir):
        if old.endswith('.json'):
            os.remove(os.path.join(outdir, old))
    t, k = lead, 0
    narration, shots = [], []
    for si, shot in enumerate(st['shots']):
        start = 0.0 if si == 0 else round(t - gap / 2, 3)
        beats = []
        for b in shot['beats']:
            k += 1
            rel = f'vo/{name}-{k:02d}.wav'
            wav = os.path.join('public', rel)
            if regen or not os.path.exists(wav):
                tts(b.get('speak', b['text']), wav, st.get('voice', {}))
            d = duration(wav)
            narration.append({'start': round(t, 3), 'end': round(t + d, 3), 'text': b['text'], 'audio': rel})
            beats.append((t, t + d, b))
            t += d + gap
        shots.append({'shot': shot, 'start': start, 'beats': beats})
    total = round(t - gap + tail, 3)
    for i, sh in enumerate(shots):
        sh['end'] = shots[i + 1]['start'] if i + 1 < len(shots) else total
    manifest = {'name': name, 'total': total, 'xfade': xf, 'shots': [], 'narration': narration}
    for i, sh in enumerate(shots):
        shot, s0, s1 = sh['shot'], sh['start'], sh['end']
        last = i == len(shots) - 1
        length = round(s1 - s0 + (0 if last else xf), 3)  # non-final scenes get a tail for the cross-fade
        # main actor actions: consecutive lines with the same action become one timeline item
        groups = []
        for (b0, b1, b) in sh['beats']:
            key = (b.get('action', 'idle'), b.get('look'), b.get('view'))
            if groups and groups[-1]['key'] == key:
                groups[-1]['end'] = b1
            else:
                groups.append({'key': key, 'start': b0, 'end': b1})
        timeline, cursor = [], 0.0
        for gi, g in enumerate(groups):
            g_end = (groups[gi + 1]['start'] - s0) if gi + 1 < len(groups) else length
            action, look, view = g['key']
            clip = motion_frames(action)
            # clips with an impact event end on whole cycles so the last swing is not cut off
            if clip.get('events') and clip.get('loop', True):
                cyc = clip['frames'] / 30
                n = math.floor((g_end - cursor - 0.05) / cyc)
                if n >= 1:
                    c_end = cursor + n * cyc
                    timeline.append({'type': action, 'start': round(cursor, 3), 'end': round(c_end, 3), **({'view': view} if view else {})})
                    if g_end - c_end > 0.05:
                        timeline.append({'type': 'idle', 'start': round(c_end, 3), 'end': round(g_end, 3), 'look': 'block'})
                    cursor = g_end
                    continue
                action = 'idle'
            item = {'type': action, 'start': round(cursor, 3), 'end': round(g_end, 3)}
            if look and action == 'idle':
                item['look'] = look
            if view:
                item['view'] = view
            timeline.append(item)
            cursor = g_end
        if last and st.get('endCaption'):
            last_n = narration[-1]['end'] - s0 + 0.3
            prev = timeline[-1]
            if prev['end'] - last_n > 0.5:
                prev_end = prev['end']
                prev['end'] = round(last_n, 3)
                timeline.append({'type': 'idle', 'start': round(last_n, 3), 'end': prev_end, 'caption': st['endCaption']})
        scene = {
            'durationSec': length,
            'timeline': timeline,
            'narration': [
                {'start': round(n['start'] - s0, 3), 'end': round(n['end'] - s0, 3), 'text': n['text']}
                for n in narration if s0 - 0.01 <= n['start'] < s1
            ],
        }
        if shot.get('set'):
            scene['set'] = shot['set']
        if 'preset' in shot or 'mood' in shot:
            scene['background'] = {k2: shot[k2] for k2 in ('preset', 'mood') if k2 in shot}
        for key in ('cast', 'camera', 'block', 'character', 'audio'):
            if key in shot:
                scene[key] = shot[key]
        fname = f"{i + 1:02d}-{shot.get('id', 'scene')}"
        json.dump(scene, open(f'{outdir}/{fname}.json', 'w'), ensure_ascii=False, indent=2)
        res = check_story.resolve_shot(shot)
        manifest['shots'].append({'file': fname, 'start': s0, 'end': s1, 'length': length, 'set': shot.get('set'),
                                  'preset': res['preset'], 'mood': res['mood'], 'note': shot.get('note', '')})
    json.dump(manifest, open(f'{outdir}/manifest.json', 'w'), ensure_ascii=False, indent=2)
    print(f'{name}: {total:.1f}s, {len(manifest["shots"])} scenes, {len(narration)} narration lines → {outdir}/')
    for s in manifest['shots']:
        print(f"  {s['file']}: {s['start']:.2f}–{s['end']:.2f}s ({s['set'] or s['preset']}) {s['note']}")


# ----------------------------------------------------------------- render
def scene_hash(scene_path):
    """Everything that changes how a scene looks: its JSON, the engine, and the library files it uses."""
    h = hashlib.sha1()
    h.update(open(scene_path, 'rb').read())
    h.update(open(ENGINE, 'rb').read())
    scene = json.load(open(scene_path))
    files = []
    if scene.get('set'):
        files.append(f"{LIB}/sets/{scene['set']}.json")
    for a in scene.get('cast', []) + ([scene['character']] if scene.get('character') else []):
        if a.get('ref'):
            files.append(f"{LIB}/characters/{a['ref']}.json")
        if a.get('action'):
            files.append(f"{LIB}/motions/{a['action']}.json")
    for it in scene.get('timeline', []):
        if it['type'] != 'say':
            files.append(f"{LIB}/motions/{it['type']}.json")
    for m in ('idle', 'talk-open', 'talk-side'):
        files.append(f'{LIB}/motions/{m}.json')
    for f in sorted(set(files)):
        if os.path.exists(f):
            h.update(open(f, 'rb').read())
    return h.hexdigest()


def render_scene(scene_path, out_mp4, threads, hw):
    cmd = ['npx', 'remotion', 'render', 'CanvasScene', out_mp4, f'--props={scene_path}', f'--concurrency={threads}',
           '--enforce-audio-track']  # keep a (silent) audio track when a scene has no sounds, so the stitch's acrossfade has input
    if hw:
        cmd += ['--hardware-acceleration=if-possible', '--video-bitrate=6M']
    t0 = time.time()
    run(cmd)
    return time.time() - t0


def render(story_path, jobs=2, force=False):
    st = json.load(open(story_path))
    name = st['name']
    man = json.load(open(f'scenes/{name}/manifest.json'))
    os.makedirs(f'out/{name}', exist_ok=True)
    threads = max(2, (os.cpu_count() or 4) // jobs)
    hw = platform.system() == 'Darwin'
    todo, parts = [], []
    for s in man['shots']:
        scene = f"scenes/{name}/{s['file']}.json"
        mp4 = f"out/{name}/{s['file']}.mp4"
        hfile = mp4 + '.hash'
        h = scene_hash(scene)
        parts.append(mp4)
        if not force and os.path.exists(mp4) and os.path.exists(hfile) and open(hfile).read() == h:
            print(f"  = {s['file']}: unchanged, reused")
            continue
        todo.append((scene, mp4, hfile, h, s['file']))
    t0 = time.time()
    with cf.ThreadPoolExecutor(max_workers=jobs) as ex:
        futs = {ex.submit(render_scene, sc, mp4, threads, hw): (hf, h, nm) for sc, mp4, hf, h, nm in todo}
        for fu in cf.as_completed(futs):
            hf, h, nm = futs[fu]
            secs = fu.result()
            open(hf, 'w').write(h)
            print(f'  + {nm}: rendered in {secs:.1f}s')
    t_render = time.time() - t0
    # join: video cross-fade (xfade) + ambience cross-fade (acrossfade), then mix the voice-over at absolute times
    xf = man['xfade']
    inputs, fc = [], []
    for p in parts:
        inputs += ['-i', p]
    v_prev, a_prev = '[0:v]', '[0:a]'
    for i in range(1, len(parts)):
        off = man['shots'][i]['start']
        fc.append(f'{v_prev}[{i}:v]xfade=transition=fade:duration={xf}:offset={off:.3f}[v{i}]')
        fc.append(f'{a_prev}[{i}:a]acrossfade=d={xf}[a{i}]')
        v_prev, a_prev = f'[v{i}]', f'[a{i}]'
    n0 = len(parts)
    vo = []
    for j, n in enumerate(man['narration']):
        inputs += ['-i', os.path.join('public', n['audio'])]
        ms = int(round(n['start'] * 1000))
        fc.append(f'[{n0 + j}:a]adelay={ms}|{ms},volume=1.25[n{j}]')
        vo.append(f'[n{j}]')
    fc.append(f'{a_prev}volume=0.5[bed]')
    fc.append(f"[bed]{''.join(vo)}amix=inputs={len(vo) + 1}:duration=first:normalize=0[aout]")
    out = f'out/{name}.mp4'
    venc = ['-c:v', 'h264_videotoolbox', '-b:v', '6M'] if hw else ['-c:v', 'libx264', '-crf', '20']
    t1 = time.time()
    run(['ffmpeg', '-loglevel', 'error', '-y', *inputs, '-filter_complex', ';'.join(fc), '-map', v_prev, '-map', '[aout]',
         *venc, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000',
         '-movflags', '+faststart', '-t', str(man['total']), out])
    print(f'→ {out}: {duration(out):.1f}s · scenes rendered in {t_render:.1f}s ({len(todo)}/{len(parts)}) · joined in {time.time() - t1:.1f}s')


if __name__ == '__main__':
    if len(sys.argv) < 3 or sys.argv[1] not in ('build', 'render'):
        raise SystemExit(__doc__)
    if sys.argv[1] == 'build':
        build(sys.argv[2], regen='--regen-voice' in sys.argv, skip_check='--skip-check' in sys.argv)
    else:
        jobs = int(sys.argv[sys.argv.index('--jobs') + 1]) if '--jobs' in sys.argv else 2
        render(sys.argv[2], jobs=jobs, force='--force' in sys.argv)
