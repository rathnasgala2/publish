#!/usr/bin/env bash
# The author-build sandbox (S4-T07).
#
# Untrusted repository code runs only here. A `container:` declaration alone
# is not sandbox proof, so this script states and enforces every property
# the brief requires, and `test/sandbox.test.mjs` proves each one by
# running a build that tries to violate it and asserting it fails:
#
#   * no network of any kind once the build starts (`--network none`);
#   * the source tree is mounted read-only, so the build cannot write to,
#     delete from or mutate the repository (DEC-016);
#   * exactly one writable path, the output directory, mounted separately;
#   * non-root execution with every Linux capability dropped and no new
#     privileges;
#   * bounded memory, CPU and process count, and a hard wall-clock timeout
#     that terminates the container rather than the script;
#   * a deterministic environment: fixed SOURCE_DATE_EPOCH, TZ and LC_ALL,
#     and an otherwise empty environment, so a build cannot read a runner
#     secret out of the ambient environment;
#   * unconditional container removal, including on timeout or interrupt.
#
# Dependency installation, which does need the network, is a separate
# earlier step the caller performs before invoking this script: by the time
# the build runs there is nothing left for it to fetch.
set -euo pipefail

SOURCE=""
OUTPUT=""
TOOLCHAIN=""
IMAGE="node:24.18.0-alpine@sha256:a0b9bf06e4e6193cf7a0f58816cc935ff8c2a908f81e6f1a95432d679c54fbfd"
COMMAND="npm run build"
TIMEOUT_SECONDS=900
MEMORY="2g"
CPUS="2"
SHARING_DIR=""
PIDS_LIMIT="256"

usage() {
  cat >&2 <<'USAGE'
usage: sandbox-build.sh --source DIR --output DIR [options]

  --source DIR             the author source tree; mounted read-only
  --output DIR             the only writable path; created if absent
  --toolchain DIR          optional pinned Galascribe toolchain; mounted read-only
  --image REF              the build image, pinned by sha256 digest
  --command CMD            the build command (default: npm run build)
  --timeout-seconds N      wall-clock ceiling (default: 900)
  --memory SIZE            memory ceiling (default: 2g)
  --cpus N                 CPU ceiling (default: 2)
  --pids-limit N           process ceiling (default: 256)
  --sharing-dir DIR        directory holding the platform sharing list file
                           (sharing.json, possibly absent); mounted read-only
USAGE
  exit 2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --source) SOURCE="${2:?}"; shift 2 ;;
    --output) OUTPUT="${2:?}"; shift 2 ;;
    --toolchain) TOOLCHAIN="${2:?}"; shift 2 ;;
    --image) IMAGE="${2:?}"; shift 2 ;;
    --command) COMMAND="${2:?}"; shift 2 ;;
    --timeout-seconds) TIMEOUT_SECONDS="${2:?}"; shift 2 ;;
    --memory) MEMORY="${2:?}"; shift 2 ;;
    --cpus) CPUS="${2:?}"; shift 2 ;;
    --pids-limit) PIDS_LIMIT="${2:?}"; shift 2 ;;
    --sharing-dir) SHARING_DIR="${2:?}"; shift 2 ;;
    -h|--help) usage ;;
    *) echo "SANDBOX_ARGUMENT_UNKNOWN: $1" >&2; usage ;;
  esac
done

[ -n "${SOURCE}" ] || { echo "SANDBOX_SOURCE_REQUIRED" >&2; usage; }
[ -n "${OUTPUT}" ] || { echo "SANDBOX_OUTPUT_REQUIRED" >&2; usage; }
[ -d "${SOURCE}" ] || { echo "SANDBOX_SOURCE_NOT_A_DIRECTORY: ${SOURCE}" >&2; exit 1; }

SOURCE_ABS="$(cd "${SOURCE}" && pwd)"
mkdir -p "${OUTPUT}"
OUTPUT_ABS="$(cd "${OUTPUT}" && pwd)"

TOOLCHAIN_DOCKER_ARGS=()
if [ -n "${TOOLCHAIN}" ]; then
  [ -d "${TOOLCHAIN}" ] || { echo "SANDBOX_TOOLCHAIN_NOT_A_DIRECTORY: ${TOOLCHAIN}" >&2; exit 1; }
  TOOLCHAIN_ABS="$(cd "${TOOLCHAIN}" && pwd)"
  case "${OUTPUT_ABS}/" in
    "${TOOLCHAIN_ABS}"/*)
      echo "SANDBOX_OUTPUT_INSIDE_TOOLCHAIN: the output directory must not live inside the read-only toolchain" >&2
      exit 1
      ;;
  esac
  case "${TOOLCHAIN_ABS}/" in
    "${OUTPUT_ABS}"/*)
      echo "SANDBOX_TOOLCHAIN_INSIDE_OUTPUT: the read-only toolchain must not live inside the writable output directory" >&2
      exit 1
      ;;
  esac
  TOOLCHAIN_DOCKER_ARGS=(
    --env WORKSPACE_ROOT=/gala/toolchain/node_modules/@rathnasgala2
    --volume "${TOOLCHAIN_ABS}:/gala/toolchain:ro"
  )
  # Forward only the non-secret, operation-bound identity facts used by the
  # managed renderer. No token, secret, arbitrary runner variable or complete
  # environment enters the container.
  for FACT_NAME in \
    GITHUB_ACTIONS \
    GITHUB_SHA \
    GITHUB_REPOSITORY \
    GITHUB_REPOSITORY_ID \
    GITHUB_REPOSITORY_OWNER_ID \
    GITHUB_WORKFLOW_REF \
    GITHUB_WORKFLOW \
    GITHUB_RUN_ID \
    GITHUB_RUN_ATTEMPT \
    GALA_BUILD_EPOCH \
    GALA_API_ORIGIN \
    GALA_APP_ORIGIN
  do
    FACT_VALUE="$(printenv "${FACT_NAME}" 2>/dev/null || true)"
    if [ -n "${FACT_VALUE}" ]; then
      TOOLCHAIN_DOCKER_ARGS+=(--env "${FACT_NAME}=${FACT_VALUE}")
    fi
  done
fi

case "${OUTPUT_ABS}/" in
  "${SOURCE_ABS}"/*)
    echo "SANDBOX_OUTPUT_INSIDE_SOURCE: the output directory must not live inside the read-only source tree" >&2
    exit 1
    ;;
esac
if [ "${OUTPUT_ABS}" = "${SOURCE_ABS}" ]; then
  echo "SANDBOX_OUTPUT_EQUALS_SOURCE" >&2
  exit 1
fi

# The platform sharing list is fetched by a networked step before this one
# and handed over as data: the directory is mounted read-only and the build is
# told where to read it, so it never needs the network for it.
SHARING_DOCKER_ARGS=()
if [ -n "${SHARING_DIR}" ]; then
  [ -d "${SHARING_DIR}" ] || { echo "SANDBOX_SHARING_DIR_NOT_A_DIRECTORY: ${SHARING_DIR}" >&2; exit 1; }
  SHARING_ABS="$(cd "${SHARING_DIR}" && pwd)"
  SHARING_DOCKER_ARGS=(
    --env GALA_SHARING_LIST_FILE=/gala/sharing/sharing.json
    --volume "${SHARING_ABS}:/gala/sharing:ro"
  )
fi

# The container always runs as the fixed unprivileged uid:gid 65534:65534
# (see --user below), never as whatever uid invoked this script. On a
# rootful Linux Docker daemon (e.g. GitHub's ubuntu-24.04 runners) a bind
# mount keeps the host file's real ownership and mode, so a directory
# freshly created by `mkdir -p` above (owned by the invoking user, mode
# 0755) is not writable by uid 65534 inside the container. Docker Desktop /
# OrbStack's VM-backed bind mounts paper over this, which is why the same
# script passes there without it. `chmod 0777` widens only this one
# directory, after the source/toolchain overlap checks prove it does not
# mutate either read-only input tree.
chmod 0777 "${OUTPUT}"

command -v docker >/dev/null 2>&1 || {
  echo "SANDBOX_RUNTIME_UNAVAILABLE: docker is required; the sandbox never falls back to running author code unsandboxed" >&2
  exit 1
}

CONTAINER="gala-sandbox-build-$$-$(date +%s)"
cleanup() {
  docker rm --force "${CONTAINER}" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

set +e
docker run \
  --name "${CONTAINER}" \
  --rm \
  --network none \
  --user 65534:65534 \
  --cap-drop ALL \
  --security-opt no-new-privileges \
  --read-only \
  --memory "${MEMORY}" \
  --memory-swap "${MEMORY}" \
  --cpus "${CPUS}" \
  --pids-limit "${PIDS_LIMIT}" \
  --stop-timeout 5 \
  --env-file /dev/null \
  --env HOME=/tmp \
  --env TZ=UTC \
  --env LC_ALL=C.UTF-8 \
  --env SOURCE_DATE_EPOCH=0 \
  --env NPM_CONFIG_UPDATE_NOTIFIER=false \
  --tmpfs /tmp:rw,noexec,nosuid,size=256m \
  --volume "${SOURCE_ABS}:/gala/source:ro" \
  --volume "${OUTPUT_ABS}:/gala/output:rw" \
  ${TOOLCHAIN_DOCKER_ARGS[@]+"${TOOLCHAIN_DOCKER_ARGS[@]}"} \
  ${SHARING_DOCKER_ARGS[@]+"${SHARING_DOCKER_ARGS[@]}"} \
  --workdir /gala/source \
  --entrypoint /bin/sh \
  "${IMAGE}" \
  -c "set -eu; export GALA_OUTPUT_DIR=/gala/output; ${COMMAND}" &
BUILD_PID=$!

WAITED=0
while kill -0 "${BUILD_PID}" 2>/dev/null; do
  if [ "${WAITED}" -ge "${TIMEOUT_SECONDS}" ]; then
    echo "SANDBOX_BUILD_TIMEOUT: the build exceeded ${TIMEOUT_SECONDS} seconds and its container was terminated" >&2
    docker kill "${CONTAINER}" >/dev/null 2>&1 || true
    wait "${BUILD_PID}" >/dev/null 2>&1 || true
    exit 124
  fi
  sleep 1
  WAITED=$((WAITED + 1))
done
wait "${BUILD_PID}"
STATUS=$?
set -e

if [ "${STATUS}" -ne 0 ]; then
  echo "SANDBOX_BUILD_FAILED: the author build exited ${STATUS}" >&2
  exit "${STATUS}"
fi

echo "SANDBOX_BUILD_OK: output in ${OUTPUT_ABS}"
