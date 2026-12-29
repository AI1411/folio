#!/usr/bin/env bash
# 公開したタグのバージョンのコミットを main に入れる。
# ビルド中に main が進んでいたら、マージコミットを作る。
set -euo pipefail

tag="$1"
for attempt in 1 2 3; do
  git fetch origin main
  git checkout --quiet -B release-sync origin/main
  git merge --no-edit "$tag"
  if git push origin HEAD:main; then
    exit 0
  fi
  echo "main が進んだため、やり直します（$attempt 回目）"
  sleep 3
done
exit 1
