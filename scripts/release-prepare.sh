#!/usr/bin/env bash
# 自動リリースの準備。最後のタグを取り込み、次のバージョンを決めて、コミットとタグを手元に作る。
# 公開するものが無ければ何もしない。結果は GITHUB_OUTPUT の version に書く（無ければ空）。
# push はしない。ビルドが失敗したときに、番号だけが進むのを防ぐため。
set -euo pipefail

output="${GITHUB_OUTPUT:-/dev/stdout}"

last_tag=$(git tag --list --sort=-v:refname 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sed -n 1p)

# 新しいコミットまで公開済みの状態で、古い CI がやり直された場合など
if git merge-base --is-ancestor HEAD "$last_tag"; then
  echo "このコミットは $last_tag で公開済みです"
  echo "version=" >> "$output"
  exit 0
fi

# 前回のリリースが付けたバージョンのコミットが、まだこのコミットに入っていない場合がある
if ! git merge-base --is-ancestor "$last_tag" HEAD; then
  git merge --no-edit "$last_tag"
fi

version=$(node scripts/next-version.mjs "$last_tag")
if [ -z "$version" ]; then
  echo "$last_tag のあとに、公開する変更（feat / fix / perf）はありません"
  echo "version=" >> "$output"
  exit 0
fi

node scripts/set-version.mjs "$version"
if ! git diff --quiet; then
  git commit --quiet --all -m "chore: bump version to $version"
fi
git tag "v$version"
echo "$last_tag の次は v$version です"
echo "version=$version" >> "$output"
