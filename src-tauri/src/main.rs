#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod fsops;

use fsops::{ProjectInfo, TreeNode};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

type CmdResult<T> = Result<T, String>;

#[derive(Default)]
struct AppState {
    root: Mutex<Option<PathBuf>>,
}

impl AppState {
    fn root(&self) -> CmdResult<PathBuf> {
        self.root
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| "No project is open".to_string())
    }
}

fn recent_file(app: &AppHandle) -> CmdResult<PathBuf> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("recent-projects.json"))
}

fn activate(app: &AppHandle, state: &AppState, root: PathBuf) -> CmdResult<ProjectInfo> {
    let _ = app.asset_protocol_scope().allow_directory(&root, true);
    let file = recent_file(app)?;
    let mut recent = fsops::load_recent(&file);
    fsops::push_recent(&mut recent, &root);
    fsops::save_recent(&file, &recent).map_err(|e| e.to_string())?;
    let info = ProjectInfo::from_path(&root);
    *state.root.lock().unwrap() = Some(root);
    Ok(info)
}

#[tauri::command]
fn open_project(app: AppHandle, state: State<AppState>, path: String) -> CmdResult<ProjectInfo> {
    let root = fsops::canonical_dir(&path)?;
    activate(&app, &state, root)
}

#[tauri::command]
fn create_project(
    app: AppHandle,
    state: State<AppState>,
    parent: String,
    name: String,
) -> CmdResult<ProjectInfo> {
    let root = fsops::create_project_dir(&parent, &name)?;
    activate(&app, &state, root)
}

#[tauri::command]
fn close_project(state: State<AppState>) {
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
fn list_tree(state: State<AppState>) -> CmdResult<Vec<TreeNode>> {
    Ok(fsops::list_tree(&state.root()?))
}

#[tauri::command]
fn read_file(state: State<AppState>, path: String) -> CmdResult<String> {
    fsops::read_file(&state.root()?, &path)
}

#[tauri::command]
fn write_file(state: State<AppState>, path: String, content: String) -> CmdResult<()> {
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

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            open_project,
            create_project,
            close_project,
            recent_projects,
            forget_project,
            list_tree,
            read_file,
            write_file,
            create_file,
            create_dir,
            rename_path,
            delete_path,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Parchment");
}
