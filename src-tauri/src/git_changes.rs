//! 開いているフォルダの変更を、まだコミットしていない分、ブランチ全体、コミット 1 つのどれかの範囲で調べる。

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::OsString;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::UNIX_EPOCH;

use crate::diff_commands::{
    compare, decode, git_command, is_table_path, read_within, reject_lfs, run_git_command,
    size_limit, DiffResult, Side, TableOptions,
};
use crate::utils::catch_panic;

/// 画面に渡すファイルの上限
const MAX_CHANGES: usize = 2_000;
/// 名前の変更や増えた行数まで調べる、未追跡のファイルの上限
const MAX_UNTRACKED: usize = 2_000;
/// 選べるように並べる、コミットとブランチの上限
const MAX_COMMITS: usize = 500;
const MAX_BRANCHES: usize = 500;
/// これより大きいファイルは、中身の代わりに更新日時と大きさで見分ける
const MAX_HASHED_BYTES: u64 = 20 * 1024 * 1024;
/// 元のブランチとみなす名前。先にあるものを優先する
const MAIN_BRANCHES: [&str; 4] = ["main", "master", "develop", "trunk"];

/// どこからどこまでの変更を見るか
#[derive(Debug, Deserialize, Clone, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Scope {
    /// 前回のコミットから、今のファイルまで
    Working,
    /// 元のブランチから分かれた所から、今のファイルまで。base が None なら元のブランチを自動で選ぶ
    Branch { base: Option<String> },
    /// 1 つ前のコミットから、そのコミットまで
    Commit { id: String },
}

#[derive(Debug, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum FileChange {
    Modified,
    Added,
    Deleted,
    Renamed,
    Untracked,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct ChangedFile {
    /// 開いているフォルダからの相対パス
    pub path: String,
    /// 名前が変わったときの、変わる前の相対パス
    pub from: Option<String>,
    pub change: FileChange,
    /// 増減の行数。文字のファイルでなければ None
    pub added: Option<u64>,
    pub removed: Option<u64>,
    /// 変わる前と後の中身を表す文字。同じ変更なら、どの範囲で見ても同じになる
    pub id: String,
}

#[derive(Debug, Serialize)]
pub struct ChangeList {
    /// 比べる相手のコミットの短い名前。まだコミットが無いときと、最初のコミットを見るときは None
    pub commit: Option<String>,
    /// 比べた、元のブランチの名前
    pub branch: Option<String>,
    pub files: Vec<ChangedFile>,
    pub truncated: bool,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct CommitInfo {
    pub id: String,
    pub short: String,
    pub subject: String,
    pub author: String,
    /// UNIX 時刻 (秒)
    pub time: i64,
    pub is_merge: bool,
}

/// 範囲を選ぶための一覧
#[derive(Debug, Serialize)]
pub struct Revisions {
    pub branches: Vec<String>,
    /// 自動で選んだ、元のブランチ
    pub default_branch: Option<String>,
    /// 新しい順
    pub commits: Vec<CommitInfo>,
}

/// 比べる 2 つの版。どちらもコミットか、空のフォルダを表すオブジェクトの名前
struct Range {
    before: String,
    /// None なら今のファイル
    after: Option<String>,
    /// 変わる前のコミットの短い名前
    commit: Option<String>,
    branch: Option<String>,
}

/// 作業用のフォルダ。手放すと消える
struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Result<Self, String> {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("folio-changes-{}-{n}", std::process::id()));
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Ok(Self(dir))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Repo {
    root: PathBuf,
    /// リポジトリの一番上から root までのパス。末尾に / が付く。一番上なら空
    prefix: String,
    /// リポジトリの設定にある、ファイルを読むときに動くコマンドを止める指定
    safe: Vec<OsString>,
}

impl Repo {
    fn open(root: &Path) -> Result<Self, String> {
        let prefix = run_git_command(git_command(root).args(["rev-parse", "--show-prefix"]))?;
        let mut safe: Vec<OsString> = vec!["-c".into(), "core.fsmonitor=false".into()];
        // 設定が 1 つも無いときは失敗として返る
        let filters = run_git_command(git_command(root).args([
            "config",
            "-z",
            "--name-only",
            "--get-regexp",
            r"^filter\..*\.(clean|process|required)$",
        ]))
        .unwrap_or_default();
        for name in strings(&filters) {
            let value = if name.ends_with(".required") {
                "false"
            } else {
                ""
            };
            safe.push("-c".into());
            safe.push(format!("{name}={value}").into());
        }
        Ok(Self {
            root: root.to_path_buf(),
            prefix: String::from_utf8_lossy(&prefix)
                .trim_end_matches('\n')
                .to_string(),
            safe,
        })
    }

    fn git(&self) -> Command {
        let mut command = git_command(&self.root);
        command.args(&self.safe).arg("--literal-pathspecs");
        command
    }

    fn output(&self, args: &[&str]) -> Result<Vec<u8>, String> {
        run_git_command(self.git().args(args))
    }

    fn line(&self, args: &[&str]) -> Result<String, String> {
        Ok(String::from_utf8_lossy(&self.output(args)?)
            .trim_end_matches('\n')
            .to_string())
    }

    /// 前回のコミットの短い名前。まだ無ければ None
    fn commit(&self) -> Option<String> {
        self.line(&["rev-parse", "--short", "--verify", "--quiet", "HEAD"])
            .ok()
    }

    /// 未追跡のファイル。中にある別のリポジトリ (末尾が /) は除く
    fn untracked(&self) -> Result<Vec<String>, String> {
        let args = ["ls-files", "--others", "--exclude-standard", "-z"];
        let mut files = strings(&self.output(&args)?);
        files.retain(|p| !p.ends_with('/'));
        Ok(files)
    }

    /// 未追跡のファイルも「これから足すもの」として載せた、索引の写しを作る。
    /// 名前の変更を git に見つけてもらうためで、元の索引とオブジェクトには書き込まない
    fn index_with(&self, untracked: &[String], dir: &TempDir) -> Result<Command, String> {
        let index = dir.0.join("index");
        let original = self.root.join(self.git_path("index")?);
        if original.exists() {
            copy_with_time(&original, &index).map_err(|e| e.to_string())?;
        }
        let objects = dir.0.join("objects");
        fs::create_dir_all(&objects).map_err(|e| e.to_string())?;
        let real_objects = self.root.join(self.git_path("objects")?);
        let with_env = || {
            let mut command = self.git();
            command
                .env("GIT_INDEX_FILE", &index)
                .env("GIT_OBJECT_DIRECTORY", &objects)
                .env("GIT_ALTERNATE_OBJECT_DIRECTORIES", &real_objects);
            command
        };
        let mut add = with_env();
        add.args(["add", "--intent-to-add", "--ignore-errors"])
            .args(["--pathspec-from-file=-", "--pathspec-file-nul"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let mut child = add
            .spawn()
            .map_err(|e| format!("git を実行できません: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            // 途中で終わっても、載せられた分だけで比べる
            let _ = stdin.write_all(untracked.join("\0").as_bytes());
        }
        child.wait().map_err(|e| e.to_string())?;
        Ok(with_env())
    }

    fn is_listed(&self, path: &str) -> Result<bool, String> {
        let args = ["ls-files", "-z", "--cached", "--others"];
        let options = ["--exclude-standard", "--", path];
        Ok(!self
            .output(&[args.as_slice(), &options].concat())?
            .is_empty())
    }

    fn git_path(&self, name: &str) -> Result<String, String> {
        self.line(&["rev-parse", "--git-path", name])
    }

    /// リポジトリの一番上からのパスを、root からの相対パスにする
    fn relative<'a>(&self, path: &'a str) -> Option<&'a str> {
        path.strip_prefix(self.prefix.as_str())
    }

    /// 名前の付いた版のコミット。無ければ None
    fn resolve(&self, revision: &str) -> Option<String> {
        let revision = format!("{revision}^{{commit}}");
        let args = ["rev-parse", "--verify", "--quiet", "--end-of-options"];
        self.line(&[args.as_slice(), &[&revision]].concat())
            .ok()
            .filter(|id| !id.is_empty())
    }

    fn short(&self, id: &str) -> Result<String, String> {
        self.line(&["rev-parse", "--short", id])
    }

    /// 空のフォルダを表すオブジェクト。比べる相手のコミットが無いときに使う
    fn empty_tree(&self) -> Result<String, String> {
        self.line(&["hash-object", "-t", "tree", "--stdin"])
    }

    /// 元のブランチに選べるもの。新しく使われた順で、今いるブランチは除く
    fn branches(&self) -> Result<Vec<String>, String> {
        let current = self.line(&["symbolic-ref", "--quiet", "HEAD"]);
        let count = format!("--count={MAX_BRANCHES}");
        let listed = self.line(&[
            "for-each-ref",
            "--sort=-committerdate",
            &count,
            "--format=%(refname)",
            "refs/heads",
            "refs/remotes",
        ])?;
        Ok(listed
            .lines()
            .filter(|name| Some(*name) != current.as_deref().ok() && !name.ends_with("/HEAD"))
            .filter_map(branch_name)
            .map(str::to_string)
            .collect())
    }

    /// 元のブランチとみなすもの。リモートと手元の両方にあれば、今の場所に近い方にする
    fn default_branch(&self) -> Option<String> {
        let current = self.line(&["symbolic-ref", "--quiet", "HEAD"]).ok();
        let remote_head = self
            .line(&["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"])
            .ok();
        let named = remote_head
            .as_deref()
            .and_then(|name| name.strip_prefix("refs/remotes/origin/"));
        let names: Vec<&str> = named.into_iter().chain(MAIN_BRANCHES).collect();
        names.into_iter().find_map(|name| {
            [
                format!("refs/remotes/origin/{name}"),
                format!("refs/heads/{name}"),
            ]
            .into_iter()
            .filter(|full| Some(full) != current.as_ref())
            .filter_map(|full| {
                let range = format!("{}..HEAD", self.resolve(&full)?);
                let ahead: u64 = self
                    .line(&["rev-list", "--count", &range])
                    .ok()?
                    .parse()
                    .ok()?;
                Some((ahead, branch_name(&full)?.to_string()))
            })
            .min_by_key(|(ahead, _)| *ahead)
            .map(|(_, name)| name)
        })
    }

    fn revisions(&self) -> Result<Revisions, String> {
        let count = format!("--max-count={MAX_COMMITS}");
        let log = if self.commit().is_some() {
            self.output(&[
                "log",
                "-z",
                "--no-show-signature",
                "--no-color",
                &count,
                "--format=%H%n%h%n%P%n%at%n%an%n%s",
            ])?
        } else {
            Vec::new()
        };
        let commits = strings(&log).into_iter().filter_map(|c| parse_commit(&c));
        Ok(Revisions {
            branches: self.branches()?,
            default_branch: self.default_branch(),
            commits: commits.collect(),
        })
    }

    fn range(&self, scope: &Scope) -> Result<Range, String> {
        match scope {
            Scope::Working => Ok(match self.commit() {
                Some(commit) => Range {
                    before: "HEAD".to_string(),
                    after: None,
                    commit: Some(commit),
                    branch: None,
                },
                None => Range {
                    before: self.empty_tree()?,
                    after: None,
                    commit: None,
                    branch: None,
                },
            }),
            Scope::Branch { base } => {
                if self.commit().is_none() {
                    return Err("このリポジトリには、まだコミットがありません".to_string());
                }
                let name = match base {
                    Some(name) => name.clone(),
                    None => self.default_branch().ok_or(
                        "元のブランチが見つかりません。上の欄から、比べるブランチを選んでください",
                    )?,
                };
                // 同じ名前のタグがあっても、ブランチの方を見る
                let id = [format!("refs/heads/{name}"), format!("refs/remotes/{name}")]
                    .iter()
                    .find_map(|full| self.resolve(full))
                    .ok_or_else(|| format!("ブランチ「{name}」が見つかりません"))?;
                let before = self.line(&["merge-base", &id, "HEAD"]).map_err(|_| {
                    format!("ブランチ「{name}」と今のブランチには、共通のコミットがありません")
                })?;
                Ok(Range {
                    commit: Some(self.short(&before)?),
                    before,
                    after: None,
                    branch: Some(name),
                })
            }
            Scope::Commit { id } => {
                let id = self
                    .resolve(id)
                    .ok_or("このコミットは、リポジトリにもうありません")?;
                // マージコミットは、取り込んだ側の 1 つ目の親と比べる
                let (before, commit) =
                    match self.resolve(&format!("{id}^1")) {
                        Some(parent) => {
                            let short = self.short(&parent)?;
                            (parent, Some(short))
                        }
                        None if self.has_parent(&id)? => return Err(
                            "1 つ前のコミットが手元に無いため、比べられません (浅いクローンです)"
                                .to_string(),
                        ),
                        None => (self.empty_tree()?, None),
                    };
                Ok(Range {
                    before,
                    after: Some(id),
                    commit,
                    branch: None,
                })
            }
        }
    }

    /// 浅いクローンの端では、親が書かれているのに手元に無い
    fn has_parent(&self, id: &str) -> Result<bool, String> {
        let raw = self.output(&["cat-file", "commit", id])?;
        Ok(String::from_utf8_lossy(&raw)
            .lines()
            .take_while(|line| !line.is_empty())
            .any(|line| line.starts_with("parent ")))
    }

    fn stamp(&self, path: &str) -> Option<(String, fs::Metadata)> {
        let meta = fs::symlink_metadata(self.root.join(path)).ok()?;
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_nanos());
        Some((format!("{modified}-{}", meta.len()), meta))
    }

    /// 今のファイルの中身を表す文字。コミットすると付く名前と同じにする
    fn content_ids(&self, paths: &[String], dir: &TempDir) -> HashMap<String, String> {
        /// 前に調べたときの、更新日時と大きさと中身を表す文字
        static KNOWN: LazyLock<Mutex<HashMap<PathBuf, (String, String)>>> =
            LazyLock::new(Mutex::default);
        let Ok(mut known) = KNOWN.lock() else {
            return HashMap::new();
        };
        let mut ids = HashMap::new();
        let mut unknown = Vec::new();
        for path in paths {
            let Some((stamp, meta)) = self.stamp(path) else {
                continue;
            };
            let simple = !path.contains('\n') && !path.starts_with('"');
            match known.get(&self.root.join(path)) {
                Some((at, id)) if *at == stamp => {
                    ids.insert(path.clone(), id.clone());
                }
                _ if meta.is_file() && meta.len() <= MAX_HASHED_BYTES && simple => {
                    unknown.push((path, stamp))
                }
                _ => {
                    ids.insert(path.clone(), stamp);
                }
            }
        }
        if unknown.is_empty() {
            return ids;
        }
        let names: Vec<&str> = unknown.iter().map(|(p, _)| p.as_str()).collect();
        let hashed = self.hash_files(&names, dir).unwrap_or_default();
        // 途中のファイルが読めないと、そこで終わる。残りは更新日時で見分ける
        for (i, (path, stamp)) in unknown.into_iter().enumerate() {
            let id = hashed.get(i).unwrap_or(&stamp).clone();
            if hashed.len() > i {
                known.insert(self.root.join(path), (stamp, id.clone()));
            }
            ids.insert(path.clone(), id);
        }
        ids
    }

    fn hash_files(&self, paths: &[&str], dir: &TempDir) -> Result<Vec<String>, String> {
        let list = dir.0.join("paths");
        // --stdin-paths だけは、どのフォルダで動かしてもリポジトリの一番上からのパスとして読む
        let lines: String = paths
            .iter()
            .map(|p| format!("{}{p}\n", self.prefix))
            .collect();
        fs::write(&list, lines).map_err(|e| e.to_string())?;
        let input = fs::File::open(&list).map_err(|e| e.to_string())?;
        let output = self
            .git()
            .args(["hash-object", "--stdin-paths"])
            .stdin(input)
            .output()
            .map_err(|e| e.to_string())?;
        Ok(String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(str::to_string)
            .collect())
    }

    fn changes(&self, scope: &Scope) -> Result<ChangeList, String> {
        let range = self.range(scope)?;
        let dir = TempDir::new()?;
        let untracked = match range.after {
            Some(_) => Vec::new(),
            None => self.untracked()?,
        };
        let mut diff = if untracked.is_empty() || untracked.len() > MAX_UNTRACKED {
            self.git()
        } else {
            self.index_with(&untracked, &dir)?
        };
        diff.args(["diff", &range.before])
            .args(&range.after)
            .args(["--raw", "--numstat", "-z", "--find-renames", "--no-abbrev"])
            .args(["--no-ext-diff", "--no-textconv", "--no-relative"])
            .args(["--ignore-submodules=dirty", "--", "."]);
        let output = run_git_command(&mut diff)?;
        let is_new: HashSet<&str> = untracked.iter().map(String::as_str).collect();

        let mut files = BTreeMap::new();
        for entry in parse_diff(&strings(&output)) {
            let Some(path) = self.relative(&entry.path) else {
                continue;
            };
            let from = entry.from.as_deref().and_then(|p| self.relative(p));
            let change = match entry.status {
                'D' => FileChange::Deleted,
                'R' => FileChange::Renamed,
                'A' if is_new.contains(path) => FileChange::Untracked,
                'A' => FileChange::Added,
                _ => FileChange::Modified,
            };
            let file = ChangedFile {
                path: path.to_string(),
                from: from.map(str::to_string),
                change,
                added: entry.added,
                removed: entry.removed,
                id: String::new(),
            };
            files.insert(path.to_string(), (file, entry.before, entry.after));
        }
        for path in &untracked {
            files.entry(path.clone()).or_insert_with(|| {
                let file = ChangedFile {
                    path: path.clone(),
                    from: None,
                    change: FileChange::Untracked,
                    added: None,
                    removed: None,
                    id: String::new(),
                };
                (file, String::new(), String::new())
            });
        }
        let truncated = files.len() > MAX_CHANGES;
        let mut listed: Vec<_> = files.into_values().take(MAX_CHANGES).collect();
        let on_disk: Vec<String> = listed
            .iter()
            .filter(|(file, _, after)| after.is_empty() && file.change != FileChange::Deleted)
            .map(|(file, ..)| file.path.clone())
            .collect();
        let ids = if range.after.is_none() {
            self.content_ids(&on_disk, &dir)
        } else {
            HashMap::new()
        };
        for (file, before, after) in &mut listed {
            let after = ids.get(&file.path).unwrap_or(after);
            file.id = format!("{before}..{after}");
        }
        Ok(ChangeList {
            commit: range.commit,
            branch: range.branch,
            files: listed.into_iter().map(|(file, ..)| file).collect(),
            truncated,
        })
    }

    /// revision での内容。そこに無ければ None
    fn committed(&self, revision: &str, path: &str) -> Result<Option<Vec<u8>>, String> {
        let object = format!("{revision}:{}{path}", self.prefix);
        let args = ["rev-parse", "--verify", "--quiet", "--end-of-options"];
        if self.line(&[args.as_slice(), &[&object]].concat()).is_err() {
            return Ok(None);
        }
        if self.line(&["cat-file", "-t", &object]).as_deref() != Ok("blob") {
            return Err("別のリポジトリ (サブモジュール) のため、差分を出せません".to_string());
        }
        let content = self.output(&["cat-file", "blob", &object])?;
        reject_lfs(&content)?;
        Ok(Some(content))
    }

    /// 今の内容。消えていれば None。シンボリックリンクは、git と同じくリンク先のパスを内容とみなす
    fn current(&self, path: &str, limit: u64) -> Result<Option<Vec<u8>>, String> {
        let file = self.root.join(path);
        let Ok(meta) = fs::symlink_metadata(&file) else {
            return Ok(None);
        };
        if meta.is_symlink() {
            let target = fs::read_link(&file).map_err(|e| e.to_string())?;
            return Ok(Some(target.to_string_lossy().into_owned().into_bytes()));
        }
        if meta.is_dir() {
            return Err("別のリポジトリ (サブモジュール) のため、差分を出せません".to_string());
        }
        read_within(&file, limit).map(Some)
    }
}

/// refs/heads/ などを除いた、人が見る名前
fn branch_name(full: &str) -> Option<&str> {
    full.strip_prefix("refs/heads/")
        .or(full.strip_prefix("refs/remotes/"))
}

/// `%H%n%h%n%P%n%at%n%an%n%s` の 1 件
fn parse_commit(raw: &str) -> Option<CommitInfo> {
    let mut lines = raw.splitn(6, '\n');
    let id = lines.next()?.to_string();
    let short = lines.next()?.to_string();
    let is_merge = lines.next()?.contains(' ');
    let time = lines.next()?.parse().ok()?;
    let author = lines.next()?.to_string();
    let subject = lines.next()?.to_string();
    Some(CommitInfo {
        id,
        short,
        subject,
        author,
        time,
        is_merge,
    })
}

/// 更新日時も写す。git は索引の更新日時を見て、直後に書き換わったファイルを読み直すか決めているため、
/// 日時が新しくなると、大きさの変わらない変更を見落とす
fn copy_with_time(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::copy(from, to)?;
    let modified = fs::metadata(from)?.modified()?;
    fs::File::options()
        .write(true)
        .open(to)?
        .set_modified(modified)
}

/// NUL で区切られた文字の並び
fn strings(raw: &[u8]) -> Vec<String> {
    raw.split(|b| *b == 0)
        .filter(|s| !s.is_empty())
        .map(|s| String::from_utf8_lossy(s).into_owned())
        .collect()
}

#[derive(Debug, PartialEq)]
struct Entry {
    status: char,
    path: String,
    from: Option<String>,
    /// 変わる前と後の中身の名前。無いか、まだ分からなければ空
    before: String,
    after: String,
    added: Option<u64>,
    removed: Option<u64>,
}

/// `git diff --raw --numstat -z` の出力。--raw の並びの後に、--numstat の並びが続く
fn parse_diff(tokens: &[String]) -> Vec<Entry> {
    let mut entries: Vec<Entry> = Vec::new();
    let mut tokens = tokens.iter();
    while let Some(token) = tokens.next() {
        if let Some(raw) = token.strip_prefix(':') {
            // 「前の種類 後の種類 前の中身 後の中身 変更の種類」
            let mut contents = raw.split(' ').skip(2).map(|id| {
                let is_known = id.bytes().any(|b| b != b'0');
                if is_known { id } else { "" }.to_string()
            });
            let before = contents.next().unwrap_or_default();
            let after = contents.next().unwrap_or_default();
            let status = raw
                .rsplit(' ')
                .next()
                .and_then(|s| s.chars().next())
                .unwrap_or('M');
            let moved = matches!(status, 'R' | 'C');
            let from = moved.then(|| tokens.next().cloned()).flatten();
            let Some(path) = tokens.next().cloned() else {
                break;
            };
            entries.push(Entry {
                status,
                path,
                from,
                before,
                after,
                added: None,
                removed: None,
            });
            continue;
        }
        let mut parts = token.splitn(3, '\t');
        let (Some(added), Some(removed), Some(path)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        // 名前が変わったときは、変わる前と後のパスが別に続く
        let path = if path.is_empty() {
            tokens.next();
            match tokens.next() {
                Some(path) => path,
                None => break,
            }
        } else {
            path
        };
        for entry in entries.iter_mut().filter(|e| e.path == *path) {
            entry.added = added.parse().ok();
            entry.removed = removed.parse().ok();
        }
    }
    entries
}

/// root の中の、scope の範囲の変更
#[tauri::command(async)]
pub fn git_changes(root: String, scope: Scope) -> Result<ChangeList, String> {
    catch_panic(move || Repo::open(Path::new(&root))?.changes(&scope))
}

/// 範囲に選べるブランチとコミット
#[tauri::command(async)]
pub fn git_revisions(root: String) -> Result<Revisions, String> {
    catch_panic(move || Repo::open(Path::new(&root))?.revisions())
}

/// root からの相対パスが、root の外を指していないか
fn is_inside(path: &str) -> bool {
    !path.is_empty()
        && Path::new(path)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
}

/// 変更のあるファイル 1 つを、scope の前と後で比べる。増えたファイルと消えたファイルは、無い側を空とみなす
#[tauri::command(async)]
pub fn diff_change(
    root: String,
    scope: Scope,
    path: String,
    from: Option<String>,
    delimiter: Option<String>,
    key: Option<String>,
    as_text: bool,
) -> Result<DiffResult, String> {
    catch_panic(move || {
        let old_path = from.as_deref().unwrap_or(&path);
        if !is_inside(&path) || !is_inside(old_path) {
            return Err("フォルダの外のファイルは比べられません".to_string());
        }
        let repo = Repo::open(Path::new(&root))?;
        let range = repo.range(&scope)?;
        let before = repo.committed(&range.before, old_path)?;
        let by_table = !as_text && is_table_path(&path) && is_table_path(old_path);
        let limit = size_limit(by_table);
        let after = match &range.after {
            Some(id) => repo.committed(id, &path)?,
            // git が無視しているファイル (.env など) は読まない
            None if before.is_some() || repo.is_listed(&path)? => repo.current(&path, limit)?,
            None => None,
        };
        if before.is_none() && after.is_none() {
            return Err("このファイルの変更は、もうありません".to_string());
        }
        // 片方が無いときは、行を対応させる相手が無いので文字として見せる
        let table = (by_table && before.is_some() && after.is_some())
            .then_some(TableOptions { delimiter, key });
        let base = match (&scope, range.commit) {
            (Scope::Working, Some(commit)) => format!("前回のコミット ({commit})"),
            (Scope::Commit { .. }, Some(commit)) => format!("1 つ前のコミット ({commit})"),
            (Scope::Branch { .. }, Some(commit)) => format!(
                "{} から分かれた所 ({commit})",
                range.branch.unwrap_or_default()
            ),
            (Scope::Commit { .. }, None) => "最初のコミットの前".to_string(),
            (_, None) => "まだコミットがありません".to_string(),
        };
        let text = |raw: Option<Vec<u8>>| decode(&raw.unwrap_or_default(), limit);
        compare(
            base,
            Side {
                text: text(before)?,
                path: old_path,
            },
            Side {
                text: text(after)?,
                path: &path,
            },
            table,
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diff_commands::DiffLine;

    struct Fixture(TempDir);

    impl Fixture {
        fn new() -> Self {
            let fixture = Self(TempDir::new().unwrap());
            fixture.git(&["init", "-q"]);
            fixture
        }
        fn git(&self, args: &[&str]) {
            let status = git_command(&self.0 .0)
                .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
                .args(["-c", "commit.gpgsign=false"])
                .args(args)
                .stdout(Stdio::null())
                .status()
                .unwrap();
            assert!(status.success(), "{args:?}");
        }
        fn write(&self, path: &str, content: &str) {
            let file = self.0 .0.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, content).unwrap();
        }
        fn commit(&self) {
            self.git(&["add", "-A"]);
            self.git(&["commit", "-q", "-m", "x"]);
        }
        fn root(&self, sub: &str) -> String {
            self.0 .0.join(sub).to_string_lossy().into_owned()
        }
        fn list(&self, sub: &str) -> Vec<(FileChange, String, Option<u64>, Option<u64>)> {
            let list = git_changes(self.root(sub), Scope::Working).unwrap();
            list.files
                .into_iter()
                .map(|f| {
                    let path = match f.from {
                        Some(from) => format!("{from} -> {}", f.path),
                        None => f.path,
                    };
                    (f.change, path, f.added, f.removed)
                })
                .collect()
        }
        fn diff(&self, path: &str, from: Option<&str>) -> Result<DiffResult, String> {
            diff_change(
                self.root(""),
                Scope::Working,
                path.into(),
                from.map(str::to_string),
                None,
                None,
                false,
            )
        }
    }

    const BODY: &str = "one\ntwo\nthree\nfour\nfive\nsix\n";

    #[test]
    fn lists_every_kind_of_change_without_touching_the_repository() {
        let repo = Fixture::new();
        repo.write("sub/edit 日本.txt", "a\nb\n");
        repo.write("sub/gone.txt", "x\n");
        repo.write("sub/moved.txt", BODY);
        repo.write("sub/git-moved.txt", &BODY.replace("one", "uno"));
        repo.write("top.txt", "t\n");
        repo.write(".gitignore", "*.env\n");
        repo.commit();
        repo.write("sub/edit 日本.txt", "a\nB\nc\n");
        repo.write("top.txt", "T\n");
        fs::remove_file(repo.0 .0.join("sub/gone.txt")).unwrap();
        // git を通さずに名前を変え、中身も少し変える
        fs::remove_file(repo.0 .0.join("sub/moved.txt")).unwrap();
        repo.write("sub/moved to.txt", &format!("{BODY}seven\n"));
        repo.git(&["mv", "sub/git-moved.txt", "sub/z.txt"]);
        repo.write("sub/staged.txt", "s\n");
        repo.git(&["add", "sub/staged.txt"]);
        repo.write("sub/[new]*.txt", "n\nn\n");
        repo.write("sub/secret.env", "KEY=1\n");
        repo.write("sub/bin.dat", "a\0b");
        let index = fs::read(repo.0 .0.join(".git/index")).unwrap();

        let some = |n| Some(n);
        let expected = vec![
            (
                FileChange::Untracked,
                "[new]*.txt".to_string(),
                some(2),
                some(0),
            ),
            (FileChange::Untracked, "bin.dat".into(), None, None),
            (
                FileChange::Modified,
                "edit 日本.txt".into(),
                some(2),
                some(1),
            ),
            (FileChange::Deleted, "gone.txt".into(), some(0), some(1)),
            (
                FileChange::Renamed,
                "moved.txt -> moved to.txt".into(),
                some(1),
                some(0),
            ),
            (FileChange::Added, "staged.txt".into(), some(1), some(0)),
            (
                FileChange::Renamed,
                "git-moved.txt -> z.txt".into(),
                some(0),
                some(0),
            ),
        ];
        assert_eq!(repo.list("sub"), expected);
        assert_eq!(repo.list("").len(), expected.len() + 1);
        assert_eq!(fs::read(repo.0 .0.join(".git/index")).unwrap(), index);
    }

    #[test]
    fn works_before_the_first_commit_and_explains_a_plain_folder() {
        let repo = Fixture::new();
        repo.write("a.txt", "a\n");
        let list = git_changes(repo.root(""), Scope::Working).unwrap();
        assert_eq!(list.commit, None);
        assert_eq!(
            repo.list(""),
            [(FileChange::Untracked, "a.txt".to_string(), Some(1), Some(0))]
        );
        assert!(matches!(
            repo.diff("a.txt", None).unwrap(),
            DiffResult::Text { lines, .. } if lines.len() == 1 && lines[0].left.is_none()
        ));
        let plain = TempDir::new().unwrap();
        let error =
            git_changes(plain.0.to_string_lossy().into_owned(), Scope::Working).unwrap_err();
        assert!(error.contains("Git で管理しているフォルダ"), "{error}");
    }

    #[test]
    fn diffs_added_deleted_and_renamed_files() {
        let repo = Fixture::new();
        repo.write("gone.txt", "x\ny\n");
        repo.write("old.txt", BODY);
        repo.write("data.csv", "id,x\n1,a\n");
        repo.write(".gitignore", "*.env\n");
        repo.commit();
        fs::remove_file(repo.0 .0.join("gone.txt")).unwrap();
        repo.git(&["mv", "old.txt", "new.txt"]);
        repo.write("new.txt", &BODY.replace("two", "2"));
        repo.write("data.csv", "id,x\n1,b\n");
        repo.write("more.csv", "id,x\n1,b\n");
        repo.write("secret.env", "KEY=1\n");
        repo.write("bin.dat", "a\0b");
        let lines = |result: DiffResult| match result {
            DiffResult::Text { lines, .. } => lines,
            DiffResult::Table { .. } => panic!("not text"),
        };
        let gone = lines(repo.diff("gone.txt", None).unwrap());
        assert_eq!(gone.len(), 2);
        assert!(gone.iter().all(|l| l.right.is_none()));
        let renamed = lines(repo.diff("new.txt", Some("old.txt")).unwrap());
        assert_eq!(renamed.iter().filter(|l| !l.same).count(), 1);
        assert!(matches!(
            repo.diff("data.csv", None).unwrap(),
            DiffResult::Table { table, .. } if table.changed == 1
        ));
        assert_eq!(lines(repo.diff("more.csv", None).unwrap()).len(), 2);
        assert!(repo.diff("bin.dat", None).unwrap_err().contains("バイナリ"));
        assert!(repo.diff("secret.env", None).is_err());
        assert!(repo.diff("../x.txt", None).unwrap_err().contains("外"));
        assert!(repo
            .diff("none.txt", None)
            .unwrap_err()
            .contains("もうありません"));
    }

    #[test]
    fn notices_a_change_of_the_same_size_right_after_a_commit() {
        let repo = Fixture::new();
        for i in 0..5 {
            repo.write("a.txt", "a\n");
            repo.write("b.txt", &format!("{i}\n"));
            repo.commit();
            repo.write("a.txt", "b\n");
            repo.write("new.txt", "n\n");
            let paths: Vec<_> = repo.list("").into_iter().map(|c| c.1).collect();
            assert_eq!(paths, ["a.txt", "new.txt"]);
            fs::remove_file(repo.0 .0.join("new.txt")).unwrap();
        }
    }

    #[test]
    fn does_not_run_commands_from_the_repository_settings() {
        let repo = Fixture::new();
        repo.write("a.txt", "a\n");
        repo.write(".gitattributes", "*.txt filter=evil diff=evil\n");
        repo.commit();
        let mark = repo.0 .0.join("ran");
        let command = format!("touch '{}'; cat", mark.display());
        for name in [
            "filter.evil.clean",
            "filter.evil.process",
            "diff.evil.textconv",
            "diff.evil.command",
            "diff.external",
            "core.fsmonitor",
        ] {
            repo.git(&["config", name, &command]);
        }
        repo.git(&["config", "filter.evil.required", "true"]);
        repo.write("a.txt", "b\nc\n");
        assert_eq!(
            repo.list(""),
            [(FileChange::Modified, "a.txt".to_string(), Some(2), Some(1))]
        );
        assert!(!mark.exists());
    }

    impl Fixture {
        fn id(&self, revision: &str) -> String {
            Repo::open(&self.0 .0).unwrap().resolve(revision).unwrap()
        }
        fn paths(&self, scope: Scope) -> Vec<String> {
            let list = git_changes(self.root(""), scope).unwrap();
            list.files.into_iter().map(|f| f.path).collect()
        }
        fn lines(&self, scope: Scope, path: &str) -> (String, Vec<DiffLine>) {
            let result = diff_change(self.root(""), scope, path.into(), None, None, None, false);
            match result.unwrap() {
                DiffResult::Text { base, lines } => (base, lines),
                DiffResult::Table { .. } => panic!("not text"),
            }
        }
    }

    fn commit(id: String) -> Scope {
        Scope::Commit { id }
    }

    #[test]
    fn shows_one_commit_including_the_first_and_merges() {
        let repo = Fixture::new();
        repo.git(&["checkout", "-q", "-b", "main"]);
        repo.write("a.txt", "one\n");
        repo.commit();
        repo.git(&["checkout", "-q", "-b", "side"]);
        repo.write("side.txt", "s\n");
        repo.commit();
        repo.git(&["checkout", "-q", "main"]);
        repo.write("a.txt", "two\n");
        repo.commit();
        repo.git(&["merge", "-q", "--no-ff", "-m", "merge", "side"]);
        // 後の変更と手元の変更は、過去のコミットに混ざらない
        repo.write("a.txt", "three\n");
        repo.write("new.txt", "n\n");

        assert_eq!(repo.paths(commit(repo.id("HEAD~2"))), ["a.txt"]);
        let first = git_changes(repo.root(""), commit(repo.id("HEAD~2"))).unwrap();
        assert_eq!(first.commit, None);
        assert_eq!(first.files[0].change, FileChange::Added);
        let (base, lines) = repo.lines(commit(repo.id("HEAD~2")), "a.txt");
        assert_eq!(base, "最初のコミットの前");
        assert_eq!(lines[0].after.as_deref(), Some("one"));

        let (base, lines) = repo.lines(commit(repo.id("HEAD~1")), "a.txt");
        assert!(base.starts_with("1 つ前のコミット ("), "{base}");
        assert_eq!(lines[0].before.as_deref(), Some("one"));
        assert_eq!(lines[0].after.as_deref(), Some("two"));

        // マージは、取り込んだ変更だけが出る
        assert_eq!(repo.paths(commit(repo.id("HEAD"))), ["side.txt"]);
        let revisions = git_revisions(repo.root("")).unwrap();
        let merges: Vec<_> = revisions.commits.iter().map(|c| c.is_merge).collect();
        assert_eq!(merges, [true, false, false, false]);
        assert_eq!(revisions.commits[0].subject, "merge");
        assert_eq!(revisions.commits[0].author, "t");
        let gone = git_changes(repo.root(""), commit("0123456789".into())).unwrap_err();
        assert!(gone.contains("もうありません"), "{gone}");
    }

    #[test]
    fn collects_everything_since_the_branch_left_its_base() {
        let repo = Fixture::new();
        repo.git(&["checkout", "-q", "-b", "main"]);
        repo.write("a.txt", "one\n");
        repo.write("b.txt", "b\n");
        repo.commit();
        repo.git(&["checkout", "-q", "-b", "work/日本"]);
        repo.write("a.txt", "two\n");
        repo.commit();
        repo.write("c.txt", "c\n");
        repo.commit();
        repo.git(&["checkout", "-q", "main"]);
        repo.write("b.txt", "main moved on\n");
        repo.commit();
        repo.git(&["checkout", "-q", "work/日本"]);
        repo.write("draft.txt", "d\n");

        let auto = Scope::Branch { base: None };
        assert_eq!(repo.paths(auto.clone()), ["a.txt", "c.txt", "draft.txt"]);
        let list = git_changes(repo.root(""), auto.clone()).unwrap();
        assert_eq!(list.branch.as_deref(), Some("main"));
        let (base, _) = repo.lines(auto.clone(), "a.txt");
        assert!(base.starts_with("main から分かれた所 ("), "{base}");

        // main にいて、リモートも無ければ、選んでもらう
        repo.git(&["stash", "-q", "-u"]);
        repo.git(&["checkout", "-q", "main"]);
        let error = git_changes(repo.root(""), auto.clone()).unwrap_err();
        assert!(error.contains("元のブランチが見つかりません"), "{error}");
        let revisions = git_revisions(repo.root("")).unwrap();
        assert_eq!(revisions.default_branch, None);
        assert_eq!(revisions.branches, ["work/日本"]);
        let chosen = Scope::Branch {
            base: Some("work/日本".into()),
        };
        assert_eq!(repo.paths(chosen), ["b.txt"]);

        // まだ push していない分は、リモートの同じブランチと比べる
        let before = repo.id("HEAD~1");
        repo.git(&["update-ref", "refs/remotes/origin/main", &before]);
        assert_eq!(repo.paths(auto), ["b.txt"]);
        let missing = Scope::Branch {
            base: Some("--output=x".into()),
        };
        assert!(git_changes(repo.root(""), missing).is_err());
    }

    #[test]
    fn a_change_keeps_its_id_after_it_is_committed() {
        let repo = Fixture::new();
        fs::create_dir_all(repo.0 .0.join("sub")).unwrap();
        repo.write("sub/a.txt", "one\n");
        repo.commit();
        repo.write("sub/a.txt", "two\n");
        repo.write("sub/new 日本.txt", "n\n");
        let ids = |scope| -> Vec<String> {
            let list = git_changes(repo.root("sub"), scope).unwrap();
            list.files.into_iter().map(|f| f.id).collect()
        };
        let before = ids(Scope::Working);
        assert!(before.iter().all(|id| id.len() > 40), "{before:?}");
        repo.write("sub/a.txt", "2wo\n");
        assert_ne!(ids(Scope::Working)[0], before[0]);
        repo.write("sub/a.txt", "two\n");
        repo.commit();
        assert_eq!(ids(commit(repo.id("HEAD"))), before);
    }
}
