//! メニューバー。項目にはキー操作と同じ働きをさせ、処理はフロントに任せる。

use tauri::menu::{
    AboutMetadata, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu,
    WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Emitter, Runtime};

const QUIT_MENU_ID: &str = "quit";
const SHORTCUT_PREFIX: &str = "shortcut:";

/// フロントの useShortcuts に登録したキーの組み合わせを実行する項目。
fn shortcut<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    combo: &str,
    accelerator: &str,
) -> tauri::Result<MenuItem<R>> {
    MenuItem::with_id(
        app,
        format!("{SHORTCUT_PREFIX}{combo}"),
        label,
        true,
        Some(accelerator),
    )
}

fn submenu<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    label: &str,
    items: &[&dyn IsMenuItem<R>],
) -> tauri::Result<Submenu<R>> {
    Submenu::with_id_and_items(app, id, label, true, items)
}

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let info = app.package_info();
    let name = info.name.clone();
    let about = AboutMetadata {
        name: Some(name.clone()),
        version: Some(info.version.to_string()),
        ..Default::default()
    };
    let separator = || PredefinedMenuItem::separator(app);

    let app_menu = submenu(
        app,
        "app",
        &name,
        &[
            &PredefinedMenuItem::about(app, Some(&format!("{name} について")), Some(about))?,
            &separator()?,
            &shortcut(app, "設定…", "cmd+,", "CmdOrCtrl+,")?,
            &separator()?,
            &PredefinedMenuItem::services(app, Some("サービス"))?,
            &separator()?,
            &PredefinedMenuItem::hide(app, Some(&format!("{name} を隠す")))?,
            &PredefinedMenuItem::hide_others(app, Some("ほかを隠す"))?,
            &PredefinedMenuItem::show_all(app, Some("すべてを表示"))?,
            &separator()?,
            // macOS 標準の「終了」はウィンドウの close を経由せずにプロセスを終わらせるため、
            // 未保存の確認ができない。フロントへの quit-requested イベントに差し替える
            &MenuItem::with_id(
                app,
                QUIT_MENU_ID,
                format!("{name} を終了"),
                true,
                Some("CmdOrCtrl+Q"),
            )?,
        ],
    )?;

    let file_menu = submenu(
        app,
        "file",
        "ファイル",
        &[
            &shortcut(app, "開く…", "cmd+o", "CmdOrCtrl+O")?,
            &shortcut(app, "フォルダを開く…", "cmd+shift+o", "CmdOrCtrl+Shift+O")?,
            &shortcut(app, "名前で開く…", "cmd+p", "CmdOrCtrl+P")?,
            &separator()?,
            &shortcut(app, "保存", "cmd+s", "CmdOrCtrl+S")?,
            &separator()?,
            &shortcut(app, "タブを閉じる", "cmd+w", "CmdOrCtrl+W")?,
            &shortcut(
                app,
                "閉じたタブを開き直す",
                "cmd+shift+t",
                "CmdOrCtrl+Shift+T",
            )?,
        ],
    )?;

    let edit_menu = submenu(
        app,
        "edit",
        "編集",
        &[
            &PredefinedMenuItem::undo(app, Some("取り消す"))?,
            &PredefinedMenuItem::redo(app, Some("やり直す"))?,
            &separator()?,
            &PredefinedMenuItem::cut(app, Some("カット"))?,
            &PredefinedMenuItem::copy(app, Some("コピー"))?,
            &PredefinedMenuItem::paste(app, Some("ペースト"))?,
            &PredefinedMenuItem::select_all(app, Some("すべてを選択"))?,
            &separator()?,
            &shortcut(app, "検索…", "cmd+f", "CmdOrCtrl+F")?,
            &shortcut(app, "次の一致", "cmd+g", "CmdOrCtrl+G")?,
            &shortcut(app, "前の一致", "cmd+shift+g", "CmdOrCtrl+Shift+G")?,
            &separator()?,
            &shortcut(app, "フォルダ内を検索…", "cmd+shift+f", "CmdOrCtrl+Shift+F")?,
            &separator()?,
            &shortcut(app, "コメントを付ける", "cmd+shift+m", "CmdOrCtrl+Shift+M")?,
        ],
    )?;

    let view_menu = submenu(
        app,
        "view",
        "表示",
        &[
            &shortcut(app, "機能を名前で探す…", "cmd+shift+p", "CmdOrCtrl+Shift+P")?,
            &separator()?,
            &shortcut(app, "前の場所へ戻る", "cmd+[", "CmdOrCtrl+[")?,
            &shortcut(app, "次の場所へ進む", "cmd+]", "CmdOrCtrl+]")?,
            &separator()?,
            &shortcut(app, "サイドバー", "cmd+b", "CmdOrCtrl+B")?,
            &shortcut(app, "表への SQL", "cmd+shift+e", "CmdOrCtrl+Shift+E")?,
            &shortcut(app, "数字の出どころ", "cmd+shift+l", "CmdOrCtrl+Shift+L")?,
            &shortcut(
                app,
                "前回のコミットとの差分",
                "cmd+shift+d",
                "CmdOrCtrl+Shift+D",
            )?,
            &shortcut(
                app,
                "コミットしていない変更",
                "cmd+shift+r",
                "CmdOrCtrl+Shift+R",
            )?,
            &shortcut(
                app,
                "次の変更ファイル",
                "cmd+alt+arrowdown",
                "CmdOrCtrl+Alt+Down",
            )?,
            &shortcut(
                app,
                "前の変更ファイル",
                "cmd+alt+arrowup",
                "CmdOrCtrl+Alt+Up",
            )?,
            &separator()?,
            &shortcut(app, "拡大", "cmd++", "CmdOrCtrl+=")?,
            &shortcut(app, "縮小", "cmd+-", "CmdOrCtrl+-")?,
            &shortcut(app, "元の大きさ", "cmd+0", "CmdOrCtrl+0")?,
            &separator()?,
            &PredefinedMenuItem::fullscreen(app, Some("フルスクリーンにする"))?,
        ],
    )?;

    let window_menu = submenu(
        app,
        WINDOW_SUBMENU_ID,
        "ウインドウ",
        &[
            &PredefinedMenuItem::minimize(app, Some("しまう"))?,
            &PredefinedMenuItem::maximize(app, Some("拡大／縮小"))?,
            &separator()?,
            &shortcut(app, "次のタブ", "ctrl+tab", "Ctrl+Tab")?,
            &shortcut(app, "前のタブ", "ctrl+shift+tab", "Ctrl+Shift+Tab")?,
        ],
    )?;

    Menu::with_items(
        app,
        &[&app_menu, &file_menu, &edit_menu, &view_menu, &window_menu],
    )
}

pub fn on_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    let id = event.id().as_ref();
    if id == QUIT_MENU_ID {
        let _ = app.emit("quit-requested", ());
    } else if let Some(combo) = id.strip_prefix(SHORTCUT_PREFIX) {
        let _ = app.emit("menu-shortcut", combo);
    }
}
