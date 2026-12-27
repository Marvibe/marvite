use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::migrate;

const MAX_RECENT: usize = 12;
const MAX_DEPTH: usize = 16;
const MAX_FILE_BYTES: u64 = 20 * 1024 * 1024;
const MAX_ENTRIES: usize = 20_000;
const DEFAULT_EXCLUDES: &[&str] = &["node_modules", "target", "__pycache__"];
/// Extensions Marvite edits; the "documents only" tree filter keeps these.
pub const DOC_EXTS: &[&str] = &["md", "markdown", "mdown", "mkd", "mdx", "json"];

#[derive(Serialize, Clone, Debug)]
pub struct ProjectInfo {
    pub name: String,
    pub path: String,
}

impl ProjectInfo {
    pub fn from_path(path: &Path) -> Self {
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.to_string_lossy().into_owned());
        Self {
            name,
            path: path.to_string_lossy().into_owned(),
        }
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TreeNode {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub children: Vec<TreeNode>,
}

fn path_string(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

pub fn canonical_dir(path: &str) -> Result<PathBuf, String> {
    let p = fs::canonicalize(path).map_err(|e| format!("{path}: {e}"))?;
    if !p.is_dir() {
        return Err(format!("{path} is not a folder"));
    }
    Ok(p)
}

pub fn validate_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Name cannot be empty".into());
    }
    if name == "." || name == ".." || name.contains(['/', '\\', '\0']) {
        return Err(format!("\"{name}\" is not a valid name"));
    }
    Ok(name)
}

/// Resolves an existing path and refuses anything that escapes the project root
/// (including via symlinks or `..`).
pub fn checked_existing(root: &Path, path: &str, allow_root: bool) -> Result<PathBuf, String> {
    let p = fs::canonicalize(path).map_err(|e| format!("{path}: {e}"))?;
    if !p.starts_with(root) {
        return Err("Path is outside the open project".into());
    }
    if !allow_root && p == root {
        return Err("This operation is not allowed on the project root".into());
    }
    Ok(p)
}

/// Turns `path` into a project folder: creates it (and missing parents) if needed and
/// optionally adds a README.md. Existing content is never touched.
pub fn init_project(path: &str, create_readme: bool) -> Result<PathBuf, String> {
    let raw = Path::new(path.trim());
    if path.trim().is_empty() || !raw.is_absolute() {
        return Err("Choose a full folder path for the project".into());
    }
    if raw.exists() && !raw.is_dir() {
        return Err(format!("{path} is a file, not a folder"));
    }
    fs::create_dir_all(raw).map_err(|e| format!("{path}: {e}"))?;
    let root = canonical_dir(path.trim())?;
    let has_readme = fs::read_dir(&root)
        .map_err(|e| e.to_string())?
        .flatten()
        .any(|e| e.file_name().to_string_lossy().eq_ignore_ascii_case("readme.md"));
    if create_readme && !has_readme {
        let name = ProjectInfo::from_path(&root).name;
        fs::write(root.join("README.md"), format!("# {name}\n"))
            .map_err(|e| e.to_string())?;
    }
    Ok(root)
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Startup {
    #[default]
    Last,
    Readme,
    None,
}

/// Per-project settings, stored in `<project>/.marvite/settings.json`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectSettings {
    /// Which document to open when the project opens.
    pub startup: Startup,
    /// Show only markdown files (and folders containing them) in the tree.
    pub markdown_only: bool,
    /// Folder names that are never scanned.
    pub exclude: Vec<String>,
}

impl Default for ProjectSettings {
    fn default() -> Self {
        Self {
            startup: Startup::Last,
            markdown_only: false,
            exclude: DEFAULT_EXCLUDES.iter().map(|s| s.to_string()).collect(),
        }
    }
}

fn settings_file(root: &Path) -> PathBuf {
    root.join(migrate::SETTINGS_DIR).join("settings.json")
}

pub fn load_settings(root: &Path) -> ProjectSettings {
    fs::read_to_string(settings_file(root))
        // Still under the old name when the folder couldn't be renamed (a read-only project).
        .or_else(|_| fs::read_to_string(root.join(migrate::OLD_SETTINGS_DIR).join("settings.json")))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_settings(root: &Path, settings: &ProjectSettings) -> Result<(), String> {
    let file = settings_file(root);
    fs::create_dir_all(file.parent().unwrap()).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    write_atomic(&file, &json)
}

pub fn is_document(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| DOC_EXTS.iter().any(|m| m.eq_ignore_ascii_case(e)))
}

#[derive(Serialize, Debug)]
pub struct TreeListing {
    pub nodes: Vec<TreeNode>,
    /// True when the scan stopped at `MAX_ENTRIES`.
    pub truncated: bool,
}

pub fn list_tree(root: &Path, settings: &ProjectSettings) -> TreeListing {
    let mut budget = MAX_ENTRIES;
    let nodes = read_children(root, 0, settings, &mut budget);
    TreeListing { nodes, truncated: budget == 0 }
}

fn read_children(dir: &Path, depth: usize, settings: &ProjectSettings, budget: &mut usize) -> Vec<TreeNode> {
    if depth > MAX_DEPTH || *budget == 0 {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    let mut nodes = Vec::new();
    for entry in entries {
        if *budget == 0 {
            break;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let Ok(file_type) = entry.file_type() else { continue };
        // Symlinked directories are not followed to avoid cycles.
        let is_dir = file_type.is_dir();
        if is_dir && settings.exclude.iter().any(|x| x == &name) {
            continue;
        }
        if !is_dir && settings.markdown_only && !is_document(&name) {
            continue;
        }
        *budget -= 1;
        let path = entry.path();
        let children = if is_dir {
            read_children(&path, depth + 1, settings, budget)
        } else {
            Vec::new()
        };
        if is_dir && settings.markdown_only && children.is_empty() && !dir_is_empty(&path) {
            continue;
        }
        nodes.push(TreeNode { name, path: path_string(&path), is_dir, children });
    }
    nodes.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    nodes
}

fn dir_is_empty(dir: &Path) -> bool {
    fs::read_dir(dir).map(|mut d| d.next().is_none()).unwrap_or(false)
}

/// Reads a text document, refusing directories, huge files and non-UTF-8 content.
pub fn read_text(p: &Path) -> Result<String, String> {
    let meta = fs::metadata(p).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("Not a file".into());
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err("File is too large to open (over 20 MB)".into());
    }
    let bytes = fs::read(p).map_err(|e| e.to_string())?;
    String::from_utf8(bytes).map_err(|_| "File is not valid UTF-8 text".into())
}

/// Writes via a temporary sibling file and rename, so a crash never leaves a half-written file.
pub fn write_atomic(target: &Path, content: &str) -> Result<(), String> {
    let parent = target.parent().ok_or("Invalid path")?;
    let tmp = parent.join(format!(
        ".{}.marvite-tmp",
        target.file_name().unwrap_or_default().to_string_lossy()
    ));
    let write = || -> std::io::Result<()> {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(content.as_bytes())?;
        f.sync_all()?;
        if let Ok(meta) = fs::metadata(target) {
            fs::set_permissions(&tmp, meta.permissions())?;
        }
        fs::rename(&tmp, target)
    };
    write().map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

pub fn read_file(root: &Path, path: &str) -> Result<String, String> {
    read_text(&checked_existing(root, path, false)?)
}

pub fn write_file(root: &Path, path: &str, content: &str) -> Result<(), String> {
    let target = if Path::new(path).exists() {
        checked_existing(root, path, false)?
    } else {
        let p = Path::new(path);
        let parent = p.parent().ok_or("Invalid path")?;
        let name = validate_name(&p.file_name().ok_or("Invalid path")?.to_string_lossy())?.to_string();
        checked_existing(root, &path_string(parent), true)?.join(name)
    };
    write_atomic(&target, content)
}

pub fn create_entry(root: &Path, dir: &str, name: &str, is_dir: bool) -> Result<String, String> {
    let dir = checked_existing(root, dir, true)?;
    if !dir.is_dir() {
        return Err("Target is not a folder".into());
    }
    let mut name = validate_name(name)?.to_string();
    if !is_dir && Path::new(&name).extension().is_none() {
        name.push_str(".md");
    }
    let target = dir.join(&name);
    if target.exists() {
        return Err(format!("\"{name}\" already exists"));
    }
    if is_dir {
        fs::create_dir(&target).map_err(|e| e.to_string())?;
    } else {
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
            .map_err(|e| e.to_string())?;
    }
    Ok(path_string(&target))
}

pub fn rename_entry(root: &Path, path: &str, new_name: &str) -> Result<String, String> {
    let src = checked_existing(root, path, false)?;
    let new_name = validate_name(new_name)?;
    let dest = src.parent().ok_or("Invalid path")?.join(new_name);
    if dest == src {
        return Ok(path_string(&src));
    }
    if dest.exists() {
        return Err(format!("\"{new_name}\" already exists"));
    }
    fs::rename(&src, &dest).map_err(|e| e.to_string())?;
    Ok(path_string(&dest))
}

pub fn load_recent(file: &Path) -> Vec<String> {
    fs::read_to_string(file)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn push_recent(recent: &mut Vec<String>, root: &Path) {
    let p = path_string(root);
    recent.retain(|r| r != &p);
    recent.insert(0, p);
    recent.truncate(MAX_RECENT);
}

pub fn save_recent(file: &Path, recent: &[String]) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        fs::create_dir_all(dir)?;
    }
    fs::write(file, serde_json::to_string_pretty(recent)?)
}

/// Existing files and folders among command-line arguments (the launcher's `%F`), resolved
/// against `cwd`. Options and paths that don't exist are skipped.
pub fn launch_paths(args: impl IntoIterator<Item = String>, cwd: &Path) -> Vec<String> {
    args.into_iter()
        .filter(|a| !a.is_empty() && !a.starts_with('-'))
        .filter_map(|a| fs::canonicalize(cwd.join(a)).ok())
        .map(|p| path_string(&p))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(tmp.path()).unwrap().join("proj");
        fs::create_dir(&root).unwrap();
        (tmp, root)
    }

    #[test]
    fn launch_paths_resolve_existing_only() {
        let (_t, root) = setup();
        fs::write(root.join("a.md"), "").unwrap();
        let args = ["a.md", "--flag", "missing.md", ".", &path_string(&root.join("a.md"))];
        let got = launch_paths(args.iter().map(|s| s.to_string()), &root);
        let file = path_string(&root.join("a.md"));
        assert_eq!(got, vec![file.clone(), path_string(&root), file]);
    }

    #[test]
    fn create_rename_write_read() {
        let (_t, root) = setup();
        let f = create_entry(&root, &path_string(&root), "notes", false).unwrap();
        assert!(f.ends_with("notes.md"));
        write_file(&root, &f, "# hi").unwrap();
        assert_eq!(read_file(&root, &f).unwrap(), "# hi");
        let renamed = rename_entry(&root, &f, "ideas.md").unwrap();
        assert!(renamed.ends_with("ideas.md"));
        assert!(!Path::new(&f).exists());
        let d = create_entry(&root, &path_string(&root), "sub", true).unwrap();
        assert!(Path::new(&d).is_dir());
        assert!(create_entry(&root, &path_string(&root), "sub", true).is_err());
    }

    #[test]
    fn rejects_escapes() {
        let (tmp, root) = setup();
        let outside = tmp.path().join("outside.md");
        fs::write(&outside, "x").unwrap();
        assert!(read_file(&root, &path_string(&outside)).is_err());
        let sneaky = format!("{}/../outside.md", path_string(&root));
        assert!(read_file(&root, &sneaky).is_err());
        assert!(create_entry(&root, &path_string(&root), "../evil", false).is_err());
        assert!(rename_entry(&root, &path_string(&root), "x").is_err());
        assert!(write_file(&root, &path_string(&outside), "y").is_err());
    }

    #[test]
    fn tree_sorted_and_filtered() {
        let (_t, root) = setup();
        fs::create_dir(root.join("b_dir")).unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        fs::create_dir(root.join("node_modules")).unwrap();
        fs::write(root.join("a.md"), "").unwrap();
        fs::write(root.join("b_dir/c.md"), "").unwrap();
        fs::create_dir(root.join("code")).unwrap();
        fs::write(root.join("code/main.rs"), "").unwrap();
        fs::write(root.join("notes.txt"), "").unwrap();
        fs::write(root.join("data.JSON"), "").unwrap();
        let tree = list_tree(&root, &ProjectSettings::default()).nodes;
        let names: Vec<_> = tree.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, ["b_dir", "code", "a.md", "data.JSON", "notes.txt"]);
        assert_eq!(tree[0].children[0].name, "c.md");

        let md_only = ProjectSettings { markdown_only: true, ..Default::default() };
        let names: Vec<_> = list_tree(&root, &md_only).nodes.iter().map(|n| n.name.clone()).collect();
        assert_eq!(names, ["b_dir", "a.md", "data.JSON"]);
    }

    #[test]
    fn init_project_uses_folder_itself() {
        let (_t, root) = setup();
        fs::write(root.join("existing.md"), "keep").unwrap();
        let p = init_project(&path_string(&root), false).unwrap();
        assert_eq!(p, root);
        assert!(!root.join("README.md").exists());
        assert_eq!(fs::read_to_string(root.join("existing.md")).unwrap(), "keep");

        let fresh = root.join("a/b");
        let p = init_project(&path_string(&fresh), true).unwrap();
        assert!(p.join("README.md").exists());
        assert!(init_project("relative/path", false).is_err());
    }

    #[test]
    fn settings_roundtrip_and_defaults() {
        let (_t, root) = setup();
        assert_eq!(load_settings(&root), ProjectSettings::default());
        let s = ProjectSettings { startup: Startup::Readme, markdown_only: true, exclude: vec![] };
        save_settings(&root, &s).unwrap();
        assert_eq!(load_settings(&root), s);
        fs::write(root.join(".marvite/settings.json"), r#"{"startup":"none"}"#).unwrap();
        let partial = load_settings(&root);
        assert_eq!(partial.startup, Startup::None);
        assert_eq!(partial.exclude, ProjectSettings::default().exclude);
    }

    #[test]
    fn recent_dedupes() {
        let mut r = vec!["/a".to_string(), "/b".to_string()];
        push_recent(&mut r, Path::new("/b"));
        assert_eq!(r, ["/b", "/a"]);
    }
}
