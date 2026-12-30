//! 開いているフォルダの、まだコミットしていない変更を調べる。

use serde::Serialize;
use std::collections::{BTreeMap, HashSet};
use std::ffi::OsString;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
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
    /// 中身が変わると変わる文字
    pub stamp: String,
}

#[derive(Debug, Serialize)]
pub struct ChangeList {
    /// 比べる相手のコミットの短い名前。まだコミットが無ければ None
    pub commit: Option<String>,
    pub files: Vec<ChangedFile>,
    pub truncated: bool,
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

    fn git_path(&self, name: &str) -> Result<String, String> {
        self.line(&["rev-parse", "--git-path", name])
    }

    /// リポジトリの一番上からのパスを、root からの相対パスにする
    fn relative<'a>(&self, path: &'a str) -> Option<&'a str> {
        path.strip_prefix(self.prefix.as_str())
    }

    fn stamp(&self, path: &str) -> String {
        let Ok(meta) = fs::symlink_metadata(self.root.join(path)) else {
            return String::new();
        };
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_nanos());
        format!("{modified}-{}", meta.len())
    }

    fn changes(&self) -> Result<ChangeList, String> {
        let commit = self.commit();
        let untracked = self.untracked()?;
        let base = match commit {
            Some(_) => "HEAD".to_string(),
            // 空のフォルダを表すオブジェクト。まだコミットが無いときの比べる相手にする
            None => self.line(&["hash-object", "-t", "tree", "--stdin"])?,
        };
        let dir;
        let mut diff = if untracked.is_empty() || untracked.len() > MAX_UNTRACKED {
            self.git()
        } else {
            dir = TempDir::new()?;
            self.index_with(&untracked, &dir)?
        };
        diff.args(["diff", &base, "--raw", "--numstat", "-z", "--find-renames"])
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
            files.insert(
                path.to_string(),
                ChangedFile {
                    path: path.to_string(),
                    from: from.map(str::to_string),
                    change,
                    added: entry.added,
                    removed: entry.removed,
                    stamp: self.stamp(path),
                },
            );
        }
        for path in &untracked {
            files.entry(path.clone()).or_insert_with(|| ChangedFile {
                path: path.clone(),
                from: None,
                change: FileChange::Untracked,
                added: None,
                removed: None,
                stamp: self.stamp(path),
            });
        }
        Ok(ChangeList {
            commit,
            truncated: files.len() > MAX_CHANGES,
            files: files.into_values().take(MAX_CHANGES).collect(),
        })
    }

    /// 前回のコミットでの内容。そのコミットに無ければ None
    fn committed(&self, path: &str) -> Result<Option<Vec<u8>>, String> {
        let object = format!("HEAD:{}{path}", self.prefix);
        if self
            .line(&["rev-parse", "--verify", "--quiet", &object])
            .is_err()
        {
            return Ok(None);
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
    added: Option<u64>,
    removed: Option<u64>,
}

/// `git diff --raw --numstat -z` の出力。--raw の並びの後に、--numstat の並びが続く
fn parse_diff(tokens: &[String]) -> Vec<Entry> {
    let mut entries: Vec<Entry> = Vec::new();
    let mut tokens = tokens.iter();
    while let Some(token) = tokens.next() {
        if let Some(raw) = token.strip_prefix(':') {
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

/// root の中の、まだコミットしていない変更
#[tauri::command(async)]
pub fn git_changes(root: String) -> Result<ChangeList, String> {
    catch_panic(move || Repo::open(Path::new(&root))?.changes())
}

/// root からの相対パスが、root の外を指していないか
fn is_inside(path: &str) -> bool {
    !path.is_empty()
        && Path::new(path)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
}

/// 変更のあるファイル 1 つを、前回のコミットと比べる。増えたファイルと消えたファイルは、無い側を空とみなす
#[tauri::command(async)]
pub fn diff_change(
    root: String,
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
        let before = repo.committed(old_path)?;
        // git が無視しているファイル (.env など) は読まない
        let listed = ["ls-files", "-z", "--cached", "--others"];
        let is_listed =
            !run_git_command(
                repo.git()
                    .args(listed)
                    .args(["--exclude-standard", "--", &path]),
            )?
            .is_empty();
        let by_table = !as_text && is_table_path(&path) && is_table_path(old_path);
        let limit = size_limit(by_table);
        let after = if is_listed || before.is_some() {
            repo.current(&path, limit)?
        } else {
            None
        };
        if before.is_none() && after.is_none() {
            return Err("このファイルの変更は、もうありません".to_string());
        }
        // 片方が無いときは、行を対応させる相手が無いので文字として見せる
        let table = (by_table && before.is_some() && after.is_some())
            .then_some(TableOptions { delimiter, key });
        let base = match repo.commit() {
            Some(commit) => format!("前回のコミット ({commit})"),
            None => "まだコミットがありません".to_string(),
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
            let list = git_changes(self.root(sub)).unwrap();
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
        let list = git_changes(repo.root("")).unwrap();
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
        let error = git_changes(plain.0.to_string_lossy().into_owned()).unwrap_err();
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
}
