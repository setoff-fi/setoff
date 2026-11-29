#!/usr/bin/env bash
# Rebuilds the netting guest from scratch in RISC Zero's pinned Docker image and compares its image ID with
# prover/IMAGE_ID (the Docker build, used for new receipts; the deployed verifiers and the epoch-19 receipt use the
# earlier local build in prover/ONCHAIN_IMAGE_ID). Needs Docker and cargo-risczero 3.1.0 (`rzup install
# cargo-risczero 3.1.0`); nothing else of the local toolchain enters the ELF.
#
#   prover/reproduce-image-id.sh            exit 0 iff the rebuilt image ID is prover/IMAGE_ID
#
# The build runs on a fresh copy of the committed prover/ sources (git ls-files) in a temporary directory, with a nonce
# file in the Docker context so that no cached layer is reused: the toolchain really recompiles the guest and every
# dependency from the committed lock file (prover/methods/guest/Cargo.lock, `cargo build --locked`).
set -euo pipefail

TAG=r0.1.97.0
# Digest of risczero/risc0-guest-builder:r0.1.97.0 (linux/amd64) when IMAGE_ID was pinned (29 Nov 2026).
DIGEST=sha256:7ae0a27fa72b10fb5c1066005bd949ae43dc4ead8a284f2d6572b99c82ab4468

here=$(cd "$(dirname "$0")" && pwd)
want=$(tr -d '[:space:]' < "$here/IMAGE_ID")

command -v docker >/dev/null || { echo "docker not found" >&2; exit 2; }
cargo risczero --version | grep -q '^cargo-risczero 3\.1\.' || { echo "need cargo-risczero 3.1.x (rzup install cargo-risczero 3.1.0)" >&2; exit 2; }

docker pull --platform=linux/amd64 "risczero/risc0-guest-builder:$TAG" >/dev/null
got_digest=$(docker image inspect "risczero/risc0-guest-builder:$TAG" --format '{{join .RepoDigests " "}}')
case "$got_digest" in
  *"$DIGEST"*) echo "builder image risczero/risc0-guest-builder:$TAG@$DIGEST" ;;
  *) echo "warning: risczero/risc0-guest-builder:$TAG is now $got_digest (pinned $DIGEST); the ID may differ" >&2 ;;
esac

work=$(mktemp -d "${TMPDIR:-/tmp}/setoff-guest-XXXXXX")
trap 'rm -rf "$work"' EXIT
(cd "$here" && git ls-files -z . | while IFS= read -r -d '' f; do mkdir -p "$work/prover/$(dirname "$f")"; cp "$f" "$work/prover/$f"; done)
date +%s%N > "$work/prover/.reproduce-nonce"   # changes the Docker context: no cached build layer

log="$work/build.log"
(cd "$work/prover" && RISC0_DOCKER_CONTAINER_TAG=$TAG cargo risczero build --manifest-path methods/guest/Cargo.toml) >"$log" 2>&1 \
  || { tail -40 "$log" >&2; exit 1; }
got=$(grep -o 'ImageID: [0-9a-f]\{64\}' "$log" | awk '{print $2}' | head -1)
elf=$(grep -o 'ImageID: [0-9a-f]\{64\} - .*' "$log" | sed 's/.* - //' | head -1)
[ -n "$got" ] || { tail -40 "$log" >&2; echo "no ImageID in the build output" >&2; exit 1; }

echo "guest ELF sha256 $(shasum -a 256 "$elf" | awk '{print $1}')"
echo "rebuilt  image ID $got"
echo "pinned   image ID $want (prover/IMAGE_ID)"
if [ -x "$here/target/release/setoff-stark" ]; then
  echo "host CLI image ID $("$here/target/release/setoff-stark" image-id) (prover/target/release/setoff-stark)"
fi
if [ "$got" = "$want" ]; then echo "REPRODUCED"; else echo "DIFFERENT"; exit 1; fi
