use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

const MAX_RECENT: usize = 12;
const MAX_DEPTH: usize = 16;
const MAX_FILE_BYTES: u64 = 20 * 1024 * 1024;
const SKIPPED_DIRS: &[&str] = &["node_modules", "target", "__pycache__"];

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

pub fn create_project_dir(parent: &str, name: &str) -> Result<PathBuf, String> {
    let parent = canonical_dir(parent)?;
    let name = validate_name(name)?;
    let root = parent.join(name);
    if root.exists() {
        return Err(format!("{} already exists", path_string(&root)));
    }
    fs::create_dir(&root).map_err(|e| e.to_string())?;
    fs::write(
        root.join("README.md"),
        format!("# {name}\n\nWelcome to your new Parchment project.\n"),
    )
    .map_err(|e| e.to_string())?;
    Ok(root)
}

pub fn list_tree(root: &Path) -> Vec<TreeNode> {
    read_children(root, 0)
}

fn read_children(dir: &Path, depth: usize) -> Vec<TreeNode> {
    if depth > MAX_DEPTH {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut nodes: Vec<TreeNode> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                return None;
            }
            let file_type = entry.file_type().ok()?;
            // Symlinked directories are not followed to avoid cycles.
            let is_dir = file_type.is_dir();
            if is_dir && SKIPPED_DIRS.contains(&name.as_str()) {
                return None;
            }
            let path = entry.path();
            let children = if is_dir {
                read_children(&path, depth + 1)
            } else {
                Vec::new()
            };
            Some(TreeNode {
                name,
                path: path_string(&path),
                is_dir,
                children,
            })
        })
        .collect();
    nodes.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    nodes
}

pub fn read_file(root: &Path, path: &str) -> Result<String, String> {
    let p = checked_existing(root, path, false)?;
    let meta = fs::metadata(&p).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("Not a file".into());
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err("File is too large to open (over 20 MB)".into());
    }
    let bytes = fs::read(&p).map_err(|e| e.to_string())?;
    String::from_utf8(bytes).map_err(|_| "File is not valid UTF-8 text".into())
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
    let parent = target.parent().ok_or("Invalid path")?;
    let tmp = parent.join(format!(
        ".{}.parchment-tmp",
        target.file_name().unwrap_or_default().to_string_lossy()
    ));
    let write = || -> std::io::Result<()> {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(content.as_bytes())?;
        f.sync_all()?;
        if let Ok(meta) = fs::metadata(&target) {
            fs::set_permissions(&tmp, meta.permissions())?;
        }
        fs::rename(&tmp, &target)
    };
    write().map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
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
        let tree = list_tree(&root);
        let names: Vec<_> = tree.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, ["b_dir", "a.md"]);
        assert_eq!(tree[0].children[0].name, "c.md");
    }

    #[test]
    fn recent_dedupes() {
        let mut r = vec!["/a".to_string(), "/b".to_string()];
        push_recent(&mut r, Path::new("/b"));
        assert_eq!(r, ["/b", "/a"]);
    }
}
