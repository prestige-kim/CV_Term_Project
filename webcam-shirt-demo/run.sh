#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ -z "${OpenCV_DIR:-}" ]] && command -v brew >/dev/null 2>&1; then
  opencv_prefix="$(brew --prefix opencv@5 2>/dev/null || true)"
  if [[ -d "$opencv_prefix/lib/cmake/opencv5" ]]; then
    export OpenCV_DIR="$opencv_prefix/lib/cmake/opencv5"
  fi
fi
cmake_args=(-S . -B build -DCMAKE_BUILD_TYPE=Release)
if [[ -n "${OpenCV_DIR:-}" ]]; then
  cmake_args+=("-DOpenCV_DIR=$OpenCV_DIR")
fi
cmake "${cmake_args[@]}"
cmake --build build --parallel 4
if [[ -f .env.local ]]; then
  exec node --env-file=.env.local server.mjs
fi
exec node server.mjs
