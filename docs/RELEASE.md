# リリース手順

`main` にマージすると、CI が通ったあとに GitHub Actions が番号を決めて公開します。手元での作業は要りません。

## 全体フロー

```
PR を main にマージ
  → CI（ci.yml）が main で通る
  → release.yml が起動
     1. 前回のタグの後にマージした PR を見て、次の番号を決める（公開するものが無ければここで終わる）
     2. バージョンを書き換えて、macOS (aarch64) 向けにビルドする
     3. GitHub Release を下書きで作り、.dmg / .app.tar.gz / .sig / latest.json を載せる
     4. ファイルが揃っていることを確かめて、タグを push し、公開する
     5. バージョンを書き換えたコミットを main に入れる
```

ビルドが失敗したときは、タグも公開版も作られません。直したものをマージするか、Actions の画面で Release を「Re-run」してください。

公開は 1 つずつ進みます。続けて何度もマージすると、待っている分は 1 つの公開にまとまることがあります。

公開すると `main` に `chore: bump version to X.Y.Z` のコミットが増えます。手元の `main` は、次に作業する前に `git pull` してください。

## 番号の決まり方

PR のタイトルで決まります。前回のタグの後に main に入ったもののうち、いちばん大きいものを使います。

普通のマージ（マージコミット）でも、squash でも同じです。PR の途中のコミットの題名は、番号にもチェンジログにも影響しません。マージコミットの場合は、GitHub が本文に入れる PR のタイトルを読みます。マージするときに本文を消すと、公開されません。main に直接 push したコミットは、その題名で判定します。

| 題名 | 上がる番号 | 例 |
|---|---|---|
| `feat!:` のように `!` が付く、または本文に `BREAKING CHANGE:` の行がある | major | 2.1.3 → 3.0.0 |
| `feat:` | minor | 2.1.3 → 2.2.0 |
| `fix:` / `perf:` / `revert:` / `Revert "…"` | patch | 2.1.3 → 2.1.4 |
| 上のどれでもない（`docs:` / `ci:` / `chore:` / `refactor:` など） | 公開しない | |

`package.json` の番号が最後のタグより大きいときは、手で決めた番号とみなして、そのまま使います。

次の番号は手元でも確かめられます。

```bash
node scripts/next-version.mjs "$(git describe --tags --abbrev=0)"
task changelog       # 次のリリースに入る変更点
```

## 必要な secret

アプリ内の更新に使う署名鍵を、リポジトリの Settings → Secrets and variables → Actions に置きます。無いとビルドが失敗し、公開されません。

- `TAURI_SIGNING_PRIVATE_KEY`
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`（鍵にパスワードを付けた場合）

今の鍵は 2026-12-29 に作ったもので、パスワードはありません。GitHub に登録した secret は読み出せないので、元の鍵ファイルを必ず控えておいてください。

鍵は `src-tauri/tauri.conf.json` の `pubkey` と対になっている必要があります。対でない鍵で公開すると、使っている人のアプリが更新を受け付けません。

## 手でリリースする

番号を自分で決めたいときは、[go-task](https://taskfile.dev/)（`brew install go-task/tap/go-task`）で次を実行します。

```bash
git pull
task release:patch   # 0.1.2 -> 0.1.3
task release:minor   # 0.1.2 -> 0.2.0
task release:major   # 0.1.2 -> 1.0.0
```

内部で `changelog` → `bump:<level>` → `push` を続けて実行します。タグが push されると `release.yml` が起動し、そのタグで公開します。タグの付いたコミットは、自動のほうでは公開済みとして飛ばされます。

push の前に確かめたいときは、`task bump:patch` と `task push` を分けて実行してください。

## チェンジログに載る / 載らない変更

PR のタイトルの種類で決まります（`scripts/version.mjs` の `changelog`）。

| 種類 | 扱い |
|---|---|
| `feat:` | ### 新機能 |
| `fix:` | ### バグ修正 |
| `perf:` | ### パフォーマンス |
| `chore:` / `docs:` / `test:` / `ci:` / `style:` / `refactor:` | 除外 |

scope は `**scope:**` の形で先頭に表示されます（例: `**csv:** Support flexible column counts to avoid parse errors`）。

## エンドユーザ向けの既知の問題

### 「Folio が壊れているため開けません」

macOS Gatekeeper が未署名アプリ + quarantine 属性を組み合わせて「damaged」判定するため。Apple Developer Program での正式署名／公証を行なっていないので回避策の案内が必要。

```bash
xattr -cr /Applications/Folio.app
```

Release body と README に同じ案内を記載済み。将来 $99/年の Developer ID を取得して `.github/workflows/release.yml` の `env:` に Apple 関連 secret を戻せば根本解決できる（`3e33cc0` のコミットコメント参照）。

## トラブルシュート

### タグを間違えて作った

まだ push していない場合:

```bash
git tag -d vX.Y.Z              # ローカルタグ削除
git reset --hard HEAD~1        # bump コミットも取り消したい場合
```

push 済みの場合（Release も作成済みなら、GitHub の Release ページから手動で削除が必要）:

```bash
git push origin :refs/tags/vX.Y.Z   # リモートタグ削除
git tag -d vX.Y.Z                   # ローカルも削除
```

### CI が失敗した

`.github/workflows/release.yml` の Actions ログを確認。よくある原因:

- `TAURI_SIGNING_PRIVATE_KEY` が無い → 「必要な secret」を参照
- Rust コンパイルエラー → 先にローカルで `pnpm tauri build` が通るか確認
- 「Push tag」のあとで失敗した → タグはあるのに公開されていない。Release ページに残っている下書きを、手で公開する

### リリース body のチェンジログが変

ローカルで同じ出力を再現するには:

```bash
task changelog                        # まだ公開していない変更点
node scripts/changelog.mjs vX.Y.Z     # 公開したタグの変更点
```

テンプレートやグループ分けを変えるときは、`scripts/version.mjs` の `changelog` を編集します。

## 関連ファイル

- `Taskfile.yml` — ローカルの release ラッパー
- `scripts/version.mjs` — 番号の決め方、チェンジログの分け方と、4 ファイルのバージョンの書き換え
- `scripts/release-prepare.sh` / `scripts/release-sync-main.sh` — 自動リリースの準備と、main への反映
- `scripts/bump-version.mjs` — 手でリリースするときの検査、commit + tag
- `scripts/changelog.mjs` — チェンジログの出力
- `.github/workflows/release.yml` — main の CI の完了と、タグの push で起動する
- `src-tauri/tauri.conf.json` — `bundle.icon` 参照の設定
