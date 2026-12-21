#!/bin/sh
# Runs tools/golden.py in the pinned render image (Dockerfile.render), offline (nuoikenh#52).
#
#   tools/golden-docker.sh            compare with tests/golden, then render each case again: 0 changed pixels
#   tools/golden-docker.sh --update   re-create tests/golden (say why in the PR)
#
# GOLDEN_IMAGE names the image (default nuoikenh-engine-render:local). With GOLDEN_SKIP_BUILD=1 the image
# must exist already (CI builds it with its layer cache first).
set -eu
cd "$(dirname "$0")/.."
# The image builds from the repository root (the engine is in the pnpm workspace, nuoikenh#99).
root=$(cd ../.. && pwd)

image=${GOLDEN_IMAGE:-nuoikenh-engine-render:local}
if [ "${GOLDEN_SKIP_BUILD:-0}" != 1 ]; then
  docker build --platform linux/amd64 --target golden -f Dockerfile.render -t "$image" "$root"
fi
echo "render image: $(docker image inspect --format '{{.Id}}' "$image")"

mkdir -p out tests/golden
golden_mount="$PWD/tests/golden:/repo/packages/engine/tests/golden:ro"
args="--repeat"
if [ "${1:-}" = "--update" ]; then
  golden_mount="$PWD/tests/golden:/repo/packages/engine/tests/golden"
  args="--update"
fi

# --network none: a render that needs a download fails here instead of quietly depending on it.
exec docker run --rm --platform linux/amd64 --network none \
  --user "$(id -u):$(id -g)" \
  -v "$golden_mount" -v "$PWD/out:/repo/packages/engine/out" \
  "$image" python3 tools/golden.py $args
