#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
tools="$(pwd)/../.artifacts/toolchain"
mkdir -p "$tools" ../bin
if ! command -v go >/dev/null; then
  if [[ ! -x "$tools/go/bin/go" ]]; then
    curl -fsSL --retry 2 -o "$tools/go.tar.gz" 'https://go.dev/dl/go1.27.5.linux-amd64.tar.gz'
    echo "174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91  $tools/go.tar.gz" | sha256sum -c -
    tar -C "$tools" -xzf "$tools/go.tar.gz"
  fi
  export PATH="$tools/go/bin:$PATH"
fi
export GOPATH="$tools/modules" GOCACHE="$tools/cache" CGO_ENABLED=0
go test -p 4 -trimpath . ./phone
go build -tags ts_omit_logtail -p 4 -mod=mod -trimpath -ldflags="-s -w" -o ../bin/private-connect .
