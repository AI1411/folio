use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::cli;

/// macOS の標準の PATH に含まれる場所
const LINK_PATH: &str = "/usr/local/bin/folio";

/// `folio` コマンドが、いま動いているアプリを指しているか
#[tauri::command(async)]
pub fn is_cli_installed() -> bool {
    current_exe().is_ok_and(|exe| points_to(Path::new(LINK_PATH), &exe))
}

/// `folio` コマンドを /usr/local/bin に置く。入れたら true、利用者が認証をやめたら false
#[tauri::command(async)]
pub fn install_cli() -> Result<bool, String> {
    let exe = current_exe()?;
    let app = cli::app_bundle()?;
    // DMG の中や、隔離中に macOS が作る一時的な場所を指すと、すぐに使えなくなる
    if app.starts_with("/Volumes")
        || app
            .components()
            .any(|c| c.as_os_str() == "AppTranslocation")
    {
        return Err(
            "Folio を「アプリケーション」フォルダに移してから、もう一度お試しください".into(),
        );
    }
    let link = Path::new(LINK_PATH);
    if !can_replace(link, &exe) {
        return Err(format!(
            "{LINK_PATH} に別のコマンドがあるため、上書きしませんでした"
        ));
    }
    match replace_link(&exe, link) {
        Ok(()) => Ok(true),
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::PermissionDenied | io::ErrorKind::NotFound
            ) =>
        {
            link_as_admin(&exe)
        }
        Err(e) => Err(e.to_string()),
    }
}

fn current_exe() -> Result<PathBuf, String> {
    std::env::current_exe()
        .and_then(|p| p.canonicalize())
        .map_err(|e| e.to_string())
}

fn points_to(link: &Path, exe: &Path) -> bool {
    link.canonicalize().is_ok_and(|target| target == exe)
}

/// 何も無いか、以前の Folio (移動や削除で切れたリンクも含む) を指すリンクなら置き換えてよい
fn can_replace(link: &Path, exe: &Path) -> bool {
    if fs::symlink_metadata(link).is_err() {
        return true;
    }
    let tail = |p: &Path| -> Option<PathBuf> {
        let app = p
            .ancestors()
            .find(|a| a.extension().is_some_and(|e| e == "app"))?;
        p.strip_prefix(app).ok().map(Path::to_path_buf)
    };
    fs::read_link(link).is_ok_and(|target| tail(&target).is_some() && tail(&target) == tail(exe))
}

fn replace_link(exe: &Path, link: &Path) -> io::Result<()> {
    let temp = link.with_extension(format!("{}.tmp", std::process::id()));
    std::os::unix::fs::symlink(exe, &temp)?;
    fs::rename(&temp, link).inspect_err(|_| {
        let _ = fs::remove_file(&temp);
    })
}

/// /usr/local/bin は管理者しか書けないことが多いので、macOS の認証画面を出して作る
fn link_as_admin(exe: &Path) -> Result<bool, String> {
    let output = Command::new("/usr/bin/osascript")
        .args(["-e", "on run argv"])
        .args(["-e", "set exe to quoted form of (item 1 of argv)"])
        .args(["-e", "set link to quoted form of (item 2 of argv)"])
        .args([
            "-e",
            "do shell script \"mkdir -p /usr/local/bin && ln -sfn \" & exe & \" \" & link with administrator privileges",
        ])
        .args(["-e", "end run"])
        .arg(exe)
        .arg(LINK_PATH)
        .output()
        .map_err(|e| e.to_string())?;
    if output.status.success() {
        return Ok(true);
    }
    let message = String::from_utf8_lossy(&output.stderr);
    // -128: 利用者が認証画面でキャンセルした
    if message.contains("(-128)") {
        return Ok(false);
    }
    Err(message.trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn replaces_only_links_to_folio() {
        let dir = std::env::temp_dir().join(format!("folio-install-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let macos = dir.join("Folio.app/Contents/MacOS");
        fs::create_dir_all(&macos).unwrap();
        let exe = macos.join("tauri-app");
        fs::write(&exe, "").unwrap();
        let exe = exe.canonicalize().unwrap();
        let link = dir.join("folio");

        assert!(can_replace(&link, &exe));
        replace_link(&exe, &link).unwrap();
        assert!(points_to(&link, &exe));
        assert!(can_replace(&link, &exe));

        // 移動や削除でリンク先がなくなった以前の Folio
        fs::remove_file(&link).unwrap();
        symlink("/old/Folio.app/Contents/MacOS/tauri-app", &link).unwrap();
        assert!(!points_to(&link, &exe));
        assert!(can_replace(&link, &exe));
        replace_link(&exe, &link).unwrap();
        assert!(points_to(&link, &exe));

        // 同じ名前の別のコマンド
        fs::remove_file(&link).unwrap();
        symlink("/opt/homebrew/Cellar/folio/1.0/bin/folio", &link).unwrap();
        assert!(!can_replace(&link, &exe));
        fs::remove_file(&link).unwrap();
        fs::write(&link, "#!/bin/sh").unwrap();
        assert!(!can_replace(&link, &exe));

        fs::remove_dir_all(&dir).unwrap();
    }
}
