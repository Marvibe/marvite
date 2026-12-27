#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod drafts;
mod fsops;
mod images;
mod migrate;
#[cfg(target_os = "linux")]
mod pdf;
mod search;
mod spell;
mod text;

use fsops::{ProjectInfo, ProjectSettings, TreeListing};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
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
    /// The newest project search; older ones stop when it changes.
    search: AtomicU64,
    speller: spell::Speller,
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
    let excludes = fsops::Excludes::new(&exclude);
    let relevant = move |p: &Path| {
        search::relative(&root, p).is_some_and(|rel| !rel.ends_with(".marvite-tmp") && !excludes.covers(&rel))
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
async fn list_tree(state: State<'_, AppState>, doc_exts: Vec<String>) -> CmdResult<TreeListing> {
    let root = state.root()?;
    tauri::async_runtime::spawn_blocking(move || {
        let settings = fsops::load_settings(&root);
        fsops::list_tree(&root, &settings, &doc_exts)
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

/// Reads a document. `encoding` overrides the detected one.
#[tauri::command]
fn read_file(state: State<AppState>, path: String, encoding: Option<String>) -> CmdResult<text::Document> {
    if let Some(p) = state.external_file(&path) {
        return fsops::read_text(&p, encoding.as_deref());
    }
    fsops::read_file(&state.root()?, &path, encoding.as_deref())
}

/// Saves a document in the given encoding and line endings. The error starts with "unmappable:"
/// if the encoding can't hold a character; nothing is written then.
#[tauri::command]
fn write_file(
    state: State<AppState>,
    path: String,
    content: String,
    encoding: String,
    bom: bool,
    eol: text::Eol,
) -> CmdResult<()> {
    let bytes = text::encode(&content, &encoding, bom, eol)?;
    if let Some(p) = state.external_file(&path) {
        return fsops::write_atomic(&p, &bytes);
    }
    fsops::write_file(&state.root()?, &path, &bytes)
}

/// The line ending new files get when the project setting is "auto".
#[tauri::command]
async fn project_eol(state: State<'_, AppState>) -> CmdResult<text::Eol> {
    let root = state.root()?;
    tauri::async_runtime::spawn_blocking(move || search::common_eol(&root, &fsops::load_settings(&root)))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn list_files(state: State<'_, AppState>) -> CmdResult<Vec<String>> {
    let root = state.root()?;
    tauri::async_runtime::spawn_blocking(move || search::list_files(&root, &fsops::load_settings(&root)))
        .await
        .map_err(|e| e.to_string())
}

/// Searches the project's files; `open` maps files with unsaved edits to their current text.
/// Starting another search makes this one stop.
#[tauri::command]
async fn search_project(
    app: AppHandle,
    state: State<'_, AppState>,
    query: search::Query,
    open: HashMap<String, String>,
) -> CmdResult<search::Results> {
    let root = state.root()?;
    let id = state.search.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let settings = fsops::load_settings(&root);
        search::search(&root, &settings, &query, &open, &|| state.search.load(Ordering::SeqCst) != id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cancel_search(state: State<AppState>) {
    state.search.fetch_add(1, Ordering::SeqCst);
}

/// Runs Cut, Copy or Paste as the web view's own menu would; page scripts aren't allowed to use the clipboard.
#[tauri::command]
fn edit_command(window: tauri::WebviewWindow, name: String) -> CmdResult<()> {
    if !["Cut", "Copy", "Paste"].contains(&name.as_str()) {
        return Err(format!("Unknown command: {name}"));
    }
    #[cfg(target_os = "linux")]
    return window
        .with_webview(move |view| webkit2gtk::WebViewExt::execute_editing_command(&view.inner(), &name))
        .map_err(|e| e.to_string());
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window;
        Err("Use the keyboard shortcut".into())
    }
}

/// Where a document's images go: its folder, its project if it is in one, and the image folder setting.
fn image_place(state: &AppState, doc: &str) -> CmdResult<(PathBuf, Option<PathBuf>, String)> {
    let parent = |p: &Path| p.parent().map(Path::to_path_buf).ok_or_else(|| "Invalid path".to_string());
    if let Some(p) = state.external_file(doc) {
        return Ok((parent(&p)?, None, ProjectSettings::default().image_folder));
    }
    let root = state.root()?;
    let doc = fsops::checked_existing(&root, doc, false)?;
    let folder = fsops::load_settings(&root).image_folder;
    Ok((parent(&doc)?, Some(root), folder))
}

/// Lets the preview load a stored image, and returns its path.
fn show_image(app: &AppHandle, image: PathBuf) -> String {
    let _ = app.asset_protocol_scope().allow_file(&image);
    image.to_string_lossy().into_owned()
}

/// Stores a pasted image, sent as the raw request body. The `doc` and `name` headers are URI-encoded.
#[tauri::command]
fn save_image(app: AppHandle, state: State<AppState>, request: tauri::ipc::Request) -> CmdResult<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected image data".into());
    };
    let header = |name: &str| {
        let value = request.headers().get(name).and_then(|v| v.to_str().ok()).ok_or(format!("Missing {name}"))?;
        let decoded = percent_encoding::percent_decode_str(value).decode_utf8().map_err(|e| e.to_string())?;
        Ok::<_, String>(decoded.into_owned())
    };
    let (dir, root, folder) = image_place(&state, &header("doc")?)?;
    images::save(&dir, root.as_deref(), &folder, &header("name")?, bytes).map(|p| show_image(&app, p))
}

/// What a paste brought that WebKitGTK doesn't show to the page.
#[derive(serde::Serialize, Default)]
struct Pasted {
    /// Paths of the stored images.
    images: Vec<String>,
    /// Paths of copied files that aren't all images, to paste as text.
    text: String,
}

/// The clipboard's image as PNG data, and the files copied in a file manager.
#[cfg(target_os = "linux")]
fn read_clipboard(app: &AppHandle) -> CmdResult<(Option<Vec<u8>>, Vec<PathBuf>)> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD).request_uris(move |clipboard, uris| {
            let files: Vec<PathBuf> =
                uris.iter().filter_map(|u| gtk::glib::filename_from_uri(u).ok()).map(|(path, _)| path).collect();
            if !files.is_empty() {
                let _ = tx.send(Ok((None, files)));
                return;
            }
            clipboard.request_image(move |_, image| {
                let png = image.map(|i| i.save_to_bufferv("png", &[]).map_err(|e| e.to_string()));
                let _ = tx.send(png.transpose().map(|png| (png, Vec::new())));
            });
        });
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(20)).map_err(|_| "The clipboard did not answer".to_string())?
}

/// Stores the images on the clipboard for a document. `name` is for one that isn't a file.
/// Only needed on Linux; elsewhere the page gets the images itself.
#[tauri::command]
async fn paste_images(app: AppHandle, doc: String, name: String) -> CmdResult<Pasted> {
    #[cfg(target_os = "linux")]
    return tauri::async_runtime::spawn_blocking(move || {
        let (image, files) = read_clipboard(&app)?;
        let (dir, root, folder) = image_place(&app.state::<AppState>(), &doc)?;
        let mut pasted = Pasted::default();
        if !files.iter().all(|f| images::is_image(f)) {
            let paths: Vec<_> = files.iter().map(|f| f.to_string_lossy()).collect();
            pasted.text = paths.join("\n");
            return Ok(pasted);
        }
        for file in files {
            let path = images::import(&dir, root.as_deref(), &folder, &file.to_string_lossy())?;
            pasted.images.push(show_image(&app, path));
        }
        if let Some(bytes) = image {
            let path = images::save(&dir, root.as_deref(), &folder, &name, &bytes)?;
            pasted.images.push(show_image(&app, path));
        }
        Ok(pasted)
    })
    .await
    .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, doc, name);
        Ok(Pasted::default())
    }
}

/// Copies a dropped image next to the document, unless it is in the project already.
#[tauri::command]
fn import_image(app: AppHandle, state: State<AppState>, doc: String, source: String) -> CmdResult<String> {
    let (dir, root, folder) = image_place(&state, &doc)?;
    images::import(&dir, root.as_deref(), &folder, &source).map(|p| show_image(&app, p))
}

/// The bytes of a file the preview may show, to put them into an exported page.
#[tauri::command]
async fn read_asset(app: AppHandle, path: String) -> CmdResult<tauri::ipc::Response> {
    if !app.asset_protocol_scope().is_allowed(&path) {
        return Err(format!("{path} is outside the project"));
    }
    std::fs::read(&path).map(tauri::ipc::Response::new).map_err(|e| format!("{path}: {e}"))
}

#[tauri::command]
async fn export_html(path: String, html: String) -> CmdResult<()> {
    fsops::write_atomic(Path::new(&path), html.as_bytes())
}

/// Prints a page to a PDF file. `doc` is the document it was made from, which its links are relative to.
#[tauri::command]
async fn export_pdf(app: AppHandle, path: String, html: String, doc: String) -> CmdResult<()> {
    #[cfg(target_os = "linux")]
    return tauri::async_runtime::spawn_blocking(move || {
        let (tx, rx) = mpsc::channel();
        app.run_on_main_thread(move || pdf::export(&html, Path::new(&doc), Path::new(&path), tx))
            .map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(180)).map_err(|_| "Creating the PDF took too long".to_string())?
    })
    .await
    .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (app, path, html, doc);
        Err("PDF export only works on Linux so far".into())
    }
}

#[tauri::command]
async fn spell_languages() -> spell::Languages {
    spell::languages()
}

fn personal_words(app: &AppHandle) -> CmdResult<PathBuf> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("dictionary.txt"))
}

#[tauri::command]
async fn spell_check(app: AppHandle, languages: Vec<String>, words: Vec<String>) -> CmdResult<Vec<String>> {
    let personal = personal_words(&app)?;
    tauri::async_runtime::spawn_blocking(move || app.state::<AppState>().speller.misspelled(&languages, words, &personal))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn spell_suggest(app: AppHandle, languages: Vec<String>, word: String) -> CmdResult<Vec<String>> {
    tauri::async_runtime::spawn_blocking(move || app.state::<AppState>().speller.suggest(&languages, &word))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn spell_add(app: AppHandle, state: State<AppState>, word: String) -> CmdResult<()> {
    state.speller.add(&word, &personal_words(&app)?)
}

fn drafts_dir(app: &AppHandle) -> CmdResult<PathBuf> {
    Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("drafts"))
}

#[tauri::command]
async fn save_draft(app: AppHandle, draft: drafts::Draft) -> CmdResult<()> {
    drafts::save(&drafts_dir(&app)?, &draft)
}

#[tauri::command]
async fn delete_draft(app: AppHandle, id: String) -> CmdResult<()> {
    drafts::delete(&drafts_dir(&app)?, &id)
}

#[tauri::command]
async fn list_drafts(app: AppHandle) -> CmdResult<Vec<drafts::Draft>> {
    Ok(drafts::list(&drafts_dir(&app)?))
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

#[derive(serde::Serialize)]
struct About {
    version: String,
    copyright: &'static str,
    license: &'static str,
}

#[tauri::command]
fn about(app: AppHandle) -> About {
    About {
        version: app.package_info().version.to_string(),
        copyright: include_str!("../../COPYRIGHT").lines().nth(1).unwrap_or_default(),
        license: include_str!("../../LICENSE"),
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
            about,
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
            project_eol,
            list_files,
            search_project,
            cancel_search,
            save_draft,
            delete_draft,
            list_drafts,
            edit_command,
            save_image,
            paste_images,
            import_image,
            read_asset,
            export_html,
            export_pdf,
            spell_languages,
            spell_check,
            spell_suggest,
            spell_add,
            create_file,
            create_dir,
            rename_path,
            delete_path,
        ])
        .run(context)
        .expect("error while running Marvite");
}
