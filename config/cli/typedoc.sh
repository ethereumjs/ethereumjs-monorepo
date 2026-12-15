#!/usr/bin/env bash
# Run TypeDoc from the monorepo root install. `typescript` resolves to the TS 6
# API (`@typescript/typescript6`), which TypeDoc needs; `tsc` is TS 7.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TYPEDOC="$ROOT/node_modules/typedoc/bin/typedoc"

if [[ ! -f "$TYPEDOC" ]]; then
  echo "typedoc not found; run npm install from the monorepo root" >&2
  exit 1
fi

exec node "$TYPEDOC" "$@"
