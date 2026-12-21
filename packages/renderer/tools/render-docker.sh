#!/bin/sh
# The render.video job in the render image, end to end, on ep01 (nuoikenh#99). Offline, capped at
# RENDER_CPUS cores (default 3, the renderer's cap on the CPX31-class box: architecture §6).
#
#   1. render ep01 from an empty scene cache: every scene renders, then the stitch (timed);
#   2. render it again: the stitch only, under 15 s, with the same scene hashes and no video piece
#      encoded (the stitch copies the cached pieces and mixes the sound; AC 2);
#   3. the output meets #51 (the job checks it with ffprobe; printed again here): H.264, AAC 48 kHz, +faststart;
#   4. the job's bundle renders ep01's golden frames, and they match tests/golden (the #52 check, AC 1);
#   5. render.still (nuoikenh#100): the quote card twice gives the same sha256, a 1080×1350 sRGB JPEG, and
#      the templates bundle draws the golden frames of both quote-card payloads.
#
# RENDER_IMAGE names the image (default nuoikenh-renderer:local); with RENDER_SKIP_BUILD=1 it must exist.
# The report goes to out/report.md (and to the GitHub job summary in CI).
set -eu
cd "$(dirname "$0")/.."
root=$(cd ../.. && pwd)
image=${RENDER_IMAGE:-nuoikenh-renderer:local}
cpus=${RENDER_CPUS:-3}
if [ "${RENDER_SKIP_BUILD:-0}" != 1 ]; then
  docker build --platform linux/amd64 --target renderer -f "$root/packages/engine/Dockerfile.render" -t "$image" "$root"
fi
echo "render image: $(docker image inspect --format '{{.Id}}' "$image")"

out="$PWD/out"
rm -rf "$out"
mkdir -p "$out/cache" "$out/store" "$out/stills" "$out/post-stills"
now() { python3 -c 'import time; print(f"{time.time():.3f}")'; }
dock() { docker run --rm --platform linux/amd64 --network none --user "$(id -u):$(id -g)" -v "$out/cache:/cache" -v "$out:/out" "$@"; }

media=$(python3 -c 'import uuid; print(uuid.uuid4())')
niche=$(python3 -c 'import uuid; print(uuid.uuid4())')
dock "$image" story /repo/packages/engine/scenes/duong-di-khoi-da --media-item "$media" \
  --library "$niche@1:$(python3 -c 'import hashlib; print(hashlib.sha256(b"ep01").hexdigest())')" --out /out/ep01.json

render() {
  dock --cpus "$cpus" -e RENDER_CPUS="$cpus" "$image" render-video /out/ep01.json --store /out/store
}
t0=$(now); render > "$out/first.json"; t1=$(now)
render > "$out/second.json"; t2=$(now)

dock "$image" stills /out/ep01.json /out/stills mo-da:240 tren-thuyen:240 dem-ben-song:330 toan-canh-giza:115
dock -v "$root/packages/engine/tests/golden:/repo/packages/engine/tests/golden:ro" -w /repo/packages/engine \
  --entrypoint python3 "$image" tools/golden.py --check /out/stills > "$out/golden.txt" || true
cat "$out/golden.txt"

# render.still: the quote card twice, then the PNG each payload draws, against the golden frames.
still() { dock --cpus "$cpus" "$image" render-still /repo/packages/renderer/test/quote-card.payload.json --store /out/store; }
s0=$(now); still > "$out/still-first.json"; s1=$(now)
still > "$out/still-second.json"
for payload in quote-card:quote-card-v1 quote-card-long:quote-card-v1-long; do
  dock "$image" still-png "/repo/packages/renderer/test/${payload%%:*}.payload.json" "/out/post-stills/${payload#*:}.png"
done
dock -v "$root/packages/engine/tests/golden:/repo/packages/engine/tests/golden:ro" -w /repo/packages/engine \
  --entrypoint python3 "$image" tools/golden.py --check /out/post-stills > "$out/golden-post.txt" || true
cat "$out/golden-post.txt"
stillkey=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["r2Key"])' "$out/still-first.json")
dock --entrypoint python3 "$image" -c 'import sys; from PIL import Image; im = Image.open(sys.argv[1]); print(im.format, im.size, im.mode, "icc" if im.info.get("icc_profile") else "no-icc")' "/out/store/$stillkey" > "$out/still-file.txt"

key=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["r2Key"])' "$out/first.json")
dock --entrypoint ffprobe "$image" -v error -show_entries \
  stream=codec_name,profile,width,height,pix_fmt,sample_rate,channels:format=duration -of compact "/out/store/$key" > "$out/ffprobe.txt"
dock --entrypoint ffprobe "$image" -v error -count_packets -select_streams v:0 -show_entries stream=nb_read_packets \
  -of csv=p=0 "/out/store/$key" > "$out/frames.txt"

python3 - "$out" "$t0" "$t1" "$t2" "$cpus" "$s0" "$s1" <<'EOF'
import json, math, os, sys
out, t0, t1, t2, cpus, s0, s1 = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]), sys.argv[5], float(sys.argv[6]), float(sys.argv[7])
first, second = (json.load(open(os.path.join(out, f))) for f in ('first.json', 'second.json'))
still_a, still_b = (json.load(open(os.path.join(out, f))) for f in ('still-first.json', 'still-second.json'))
problems = []
if still_a['sha256'] != still_b['sha256']:
    problems.append(f"render.still twice gave two files: {still_a['sha256']} and {still_b['sha256']}")
if (still_a['width'], still_a['height'], still_a['mime'], still_a['colorSpace']) != (1080, 1350, 'image/jpeg', 'srgb'):
    problems.append(f"render.still output: {still_a}")
if 'All 2 stills match the golden frames' not in open(os.path.join(out, 'golden-post.txt')).read():
    problems.append("the quote card from the templates bundle differs from its golden frames")
if first['rendered'] != len(first['sceneHashes']):
    problems.append(f"first run rendered {first['rendered']} of {len(first['sceneHashes'])} scenes")
if second['rendered'] != 0:
    problems.append(f"second run rendered {second['rendered']} scenes; want the stitch only")
if second['sceneHashes'] != first['sceneHashes']:
    problems.append('scene hashes changed between two renders of the same story')
if second['piecesEncoded'] != 0:
    problems.append(f"second run encoded {second['piecesEncoded']} video pieces; want 0")
frames, want = int(open(os.path.join(out, 'frames.txt')).read().strip()), math.ceil(first['durationSec'] * 30 - 1e-6)
if frames != want:
    problems.append(f"the Short has {frames} video frames; want {want}")
if second['ms'] >= 15000:
    problems.append(f"second run took {second['ms']} ms; want under 15 s")
if 'All 4 stills match the golden frames' not in open(os.path.join(out, 'golden.txt')).read():
    problems.append("ep01's frames from the job's bundle differ from the golden frames")
for r in (first, second):
    if (r['codec'], r['audioRate'], r['faststart'], r['width'], r['height']) != ('h264', 48000, True, 1080, 1920):
        problems.append(f"output spec: {r}")
report = f"""## render.video on ep01 (nuoikenh#99)

Capped at {cpus} cores, offline, in the render image. Short: {first['durationSec']} s, {first['bytes'] / 1e6:.1f} MB, sha256 `{first['sha256'][:16]}…`.

| Run | Scenes rendered | Video pieces encoded | Job time | Stitch | Wall (with container start) |
|---|---|---|---|---|---|
| empty scene cache | {first['rendered']} of {len(first['sceneHashes'])} | {first['piecesEncoded']} | {first['ms'] / 1000:.1f} s | {first['stitchMs'] / 1000:.1f} s | {t1 - t0:.1f} s |
| unchanged story | {second['rendered']} of {len(second['sceneHashes'])} | {second['piecesEncoded']} | {second['ms'] / 1000:.1f} s | {second['stitchMs'] / 1000:.1f} s | {t2 - t1:.1f} s |

Scene hashes equal: {second['sceneHashes'] == first['sceneHashes']}. Video frames: {frames} (want {want}).

ffprobe:
```
{open(os.path.join(out, 'ffprobe.txt')).read().strip()}
```

Golden frames of ep01 from the job's bundle:
```
{open(os.path.join(out, 'golden.txt')).read().strip()}
```

## render.still, the quote card (nuoikenh#100)

| Run | sha256 | Size | Job time |
|---|---|---|---|
| first | `{still_a['sha256'][:16]}…` | {still_a['bytes'] / 1e3:.0f} kB | {still_a['ms'] / 1000:.1f} s (wall {s1 - s0:.1f} s) |
| second | `{still_b['sha256'][:16]}…` | {still_b['bytes'] / 1e3:.0f} kB | {still_b['ms'] / 1000:.1f} s |

Same sha256: {still_a['sha256'] == still_b['sha256']}. File: `{open(os.path.join(out, 'still-file.txt')).read().strip()}`, key `{still_a['r2Key']}`.

Golden frames of the post templates from the templates bundle:
```
{open(os.path.join(out, 'golden-post.txt')).read().strip()}
```
"""
open(os.path.join(out, 'report.md'), 'w').write(report)
if os.environ.get('GITHUB_STEP_SUMMARY'):
    open(os.environ['GITHUB_STEP_SUMMARY'], 'a').write(report)
print(report)
if problems:
    print('FAILED:\n  ' + '\n  '.join(problems))
    sys.exit(1)
print('render.video and render.still: all checks passed')
EOF
