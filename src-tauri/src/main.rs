#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod fsops;
mod migrate;

use fsops::{ProjectInfo, ProjectSettings, TreeListing};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};

type CmdResult<T> = Result<T, String>;

#[derive(Default)]
struct AppState {
    root: Mutex<Option<PathBuf>>,
    /// Files opened from outside the project (drag & drop, "Open file…").
    external: Mutex<HashSet<PathBuf>>,
    watcher: Mutex<Option<RecommendedWatcher>>,
    /// Files and folders Marvite was started with, until the UI takes them.
    launch: Mutex<Vec<String>>,
}

impl AppState {
    fn root(&self) -> CmdResult<PathBuf> {
        self.root
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| "No project is open".to_string())
    }

    fn external_file(&self, path: &str) -> Option<PathBuf> {
        let p = std::fs::canonicalize(path).ok()?;
        self.external.lock().unwrap().contains(&p).then_some(p)
    }
}

fn recent_file(app: &AppHandle) -> CmdResult<PathBuf> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("recent-projects.json"))
}

/// Watches the project and emits `fs-changed` with the changed paths, batched until
/// the filesystem has been quiet for 250 ms.
fn start_watcher(app: &AppHandle, root: &Path, exclude: Vec<String>) -> Option<RecommendedWatcher> {
    let (tx, rx) = mpsc::channel::<PathBuf>();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(event) = res {
            if !matches!(event.kind, EventKind::Access(_)) {
                for p in event.paths {
                    let _ = tx.send(p);
                }
            }
        }
    })
    .ok()?;
    watcher.watch(root, RecursiveMode::Recursive).ok()?;

    let app = app.clone();
    let root = root.to_path_buf();
    let relevant = move |p: &Path| {
        let Ok(rel) = p.strip_prefix(&root) else { return false };
        !rel.components().any(|c| {
            let c = c.as_os_str().to_string_lossy();
            c.starts_with('.') || exclude.iter().any(|x| *x == c)
        })
    };
    std::thread::spawn(move || {
        while let Ok(first) = rx.recv() {
            let mut changed = BTreeSet::new();
            changed.insert(first);
            while let Ok(p) = rx.recv_timeout(Duration::from_millis(250)) {
                changed.insert(p);
            }
            let changed: Vec<String> = changed
                .into_iter()
                .filter(|p| relevant(p))
                .take(200)
                .map(|p| p.to_string_lossy().into_owned())
                .collect();
            if !changed.is_empty() {
                let _ = app.emit("fs-changed", changed);
            }
        }
    });
    Some(watcher)
}

/// Starts watching in the background: registering inotify watches walks the whole tree.
fn restart_watcher(app: &AppHandle, root: PathBuf) {
    let app = app.clone();
    std::thread::spawn(move || {
        let exclude = fsops::load_settings(&root).exclude;
        let watcher = start_watcher(&app, &root, exclude);
        let state = app.state::<AppState>();
        if state.root.lock().unwrap().as_deref() == Some(root.as_path()) {
            *state.watcher.lock().unwrap() = watcher;
        }
    });
}

fn activate(app: &AppHandle, state: &AppState, root: PathBuf) -> CmdResult<ProjectInfo> {
    migrate::project_dir(&root);
    let _ = app.asset_protocol_scope().allow_directory(&root, true);
    let file = recent_file(app)?;
    let mut recent = fsops::load_recent(&file);
    fsops::push_recent(&mut recent, &root);
    fsops::save_recent(&file, &recent).map_err(|e| e.to_string())?;
    let info = ProjectInfo::from_path(&root);
    *state.watcher.lock().unwrap() = None;
    *state.root.lock().unwrap() = Some(root.clone());
    restart_watcher(app, root);
    Ok(info)
}

#[tauri::command]
fn open_project(app: AppHandle, state: State<AppState>, path: String) -> CmdResult<ProjectInfo> {
    let root = fsops::canonical_dir(&path)?;
    activate(&app, &state, root)
}

#[tauri::command]
fn init_project(
    app: AppHandle,
    state: State<AppState>,
    path: String,
    create_readme: bool,
) -> CmdResult<ProjectInfo> {
    let root = fsops::init_project(&path, create_readme)?;
    activate(&app, &state, root)
}

#[tauri::command]
fn close_project(state: State<AppState>) {
    *state.watcher.lock().unwrap() = None;
    *state.root.lock().unwrap() = None;
}

#[tauri::command]
fn recent_projects(app: AppHandle) -> CmdResult<Vec<ProjectInfo>> {
    let recent = fsops::load_recent(&recent_file(&app)?);
    Ok(recent
        .iter()
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .map(|p| ProjectInfo::from_path(&p))
        .collect())
}

#[tauri::command]
fn forget_project(app: AppHandle, path: String) -> CmdResult<()> {
    let file = recent_file(&app)?;
    let mut recent = fsops::load_recent(&file);
    recent.retain(|p| p != &path);
    fsops::save_recent(&file, &recent).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_project_settings(state: State<AppState>) -> CmdResult<ProjectSettings> {
    Ok(fsops::load_settings(&state.root()?))
}

#[tauri::command]
fn save_project_settings(
    app: AppHandle,
    state: State<AppState>,
    settings: ProjectSettings,
) -> CmdResult<()> {
    let root = state.root()?;
    fsops::save_settings(&root, &settings)?;
    restart_watcher(&app, root);
    Ok(())
}

#[tauri::command]
async fn list_tree(state: State<'_, AppState>) -> CmdResult<TreeListing> {
    let root = state.root()?;
    tauri::async_runtime::spawn_blocking(move || {
        let settings = fsops::load_settings(&root);
        fsops::list_tree(&root, &settings)
    })
    .await
    .map_err(|e| e.to_string())
}

/// "dir", "file" or "missing"; used to decide what a dropped path should do.
#[tauri::command]
fn path_kind(path: String) -> &'static str {
    match std::fs::metadata(&path) {
        Ok(m) if m.is_dir() => "dir",
        Ok(_) => "file",
        Err(_) => "missing",
    }
}

/// Allows a file outside the project to be read and saved; returns its canonical path.
#[tauri::command]
fn open_external_file(app: AppHandle, state: State<AppState>, path: String) -> CmdResult<String> {
    let p = std::fs::canonicalize(&path).map_err(|e| format!("{path}: {e}"))?;
    if !p.is_file() {
        return Err(format!("{path} is not a file"));
    }
    if let Some(dir) = p.parent() {
        let _ = app.asset_protocol_scope().allow_directory(dir, false);
    }
    state.external.lock().unwrap().insert(p.clone());
    Ok(p.to_string_lossy().into_owned())
}

#[tauri::command]
fn read_file(state: State<AppState>, path: String) -> CmdResult<String> {
    if let Some(p) = state.external_file(&path) {
        return fsops::read_text(&p);
    }
    fsops::read_file(&state.root()?, &path)
}

#[tauri::command]
fn write_file(state: State<AppState>, path: String, content: String) -> CmdResult<()> {
    if let Some(p) = state.external_file(&path) {
        return fsops::write_atomic(&p, &content);
    }
    fsops::write_file(&state.root()?, &path, &content)
}

#[tauri::command]
fn create_file(state: State<AppState>, dir: String, name: String) -> CmdResult<String> {
    fsops::create_entry(&state.root()?, &dir, &name, false)
}

#[tauri::command]
fn create_dir(state: State<AppState>, dir: String, name: String) -> CmdResult<String> {
    fsops::create_entry(&state.root()?, &dir, &name, true)
}

#[tauri::command]
fn rename_path(state: State<AppState>, path: String, new_name: String) -> CmdResult<String> {
    fsops::rename_entry(&state.root()?, &path, &new_name)
}

#[tauri::command]
fn delete_path(state: State<AppState>, path: String) -> CmdResult<()> {
    let target = fsops::checked_existing(&state.root()?, &path, false)?;
    trash::delete(&target).map_err(|e| format!("Could not move to trash: {e}"))
}

/// WebKitGTK's DMA-BUF renderer stalls or hangs on the proprietary NVIDIA driver, typically while
/// scrolling large SVGs. Must run before WebKit initializes; an explicit setting from the user wins.
#[cfg(target_os = "linux")]
fn apply_webkit_workarounds() {
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none()
        && std::path::Path::new("/proc/driver/nvidia/version").exists()
    {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

#[tauri::command]
fn take_launch_paths(state: State<AppState>) -> Vec<String> {
    std::mem::take(&mut *state.launch.lock().unwrap())
}

fn main() {
    #[cfg(target_os = "linux")]
    apply_webkit_workarounds();
    let context = tauri::generate_context!();
    // Before Tauri creates the window: the web view opens its storage right away.
    migrate::app_data(&context.config().identifier);
    let cwd = std::env::current_dir().unwrap_or_default();
    let state = AppState {
        launch: Mutex::new(fsops::launch_paths(std::env::args().skip(1), &cwd)),
        ..Default::default()
    };
    tauri::Builder::default()
        // Opening a file while Marvite runs hands it to the running window instead.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let paths = fsops::launch_paths(argv.into_iter().skip(1), Path::new(&cwd));
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            if !paths.is_empty() {
                let _ = app.emit("open-paths", paths);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            take_launch_paths,
            open_project,
            init_project,
            close_project,
            recent_projects,
            forget_project,
            get_project_settings,
            save_project_settings,
            list_tree,
            path_kind,
            open_external_file,
            read_file,
            write_file,
            create_file,
            create_dir,
            rename_path,
            delete_path,
        ])
        .run(context)
        .expect("error while running Marvite");
}
