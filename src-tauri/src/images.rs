//! Images pasted or dropped into a document: stored in a folder near it.

use crate::fsops::canonical_dir;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};

const EXTENSIONS: [&str; 9] = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico"];
const MAX_BYTES: usize = 100 * 1024 * 1024;

/// The image folder for a document in `doc_dir`. `folder` is relative to the document, or to the
/// project if it starts with a slash. Inside a project it can't lead out of it.
fn target_dir(doc_dir: &Path, root: Option<&Path>, folder: &str) -> Result<PathBuf, String> {
    let folder = folder.trim().replace('\\', "/");
    let base = match root {
        Some(root) if folder.starts_with('/') => root,
        _ => doc_dir,
    };
    let mut dir = base.to_path_buf();
    for part in Path::new(folder.trim_start_matches('/')).components() {
        match part {
            Component::Normal(p) => dir.push(p),
            Component::ParentDir => {
                dir.pop();
            }
            _ => {}
        }
    }
    let limit = root.unwrap_or(doc_dir);
    let outside = || format!("The image folder is outside {}", if root.is_some() { "the project" } else { "the document's folder" });
    if !dir.starts_with(limit) {
        return Err(outside());
    }
    fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    // A link in the path may still point elsewhere.
    let dir = canonical_dir(&dir.to_string_lossy())?;
    if !dir.starts_with(limit) {
        return Err(outside());
    }
    Ok(dir)
}

pub fn is_image(path: &Path) -> bool {
    path.extension().is_some_and(|e| EXTENSIONS.contains(&e.to_string_lossy().to_lowercase().as_str()))
}

/// A file name that needs no escaping in a markdown link.
fn clean_name(name: &str) -> Result<String, String> {
    let path = Path::new(name);
    let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if !EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!("{name} is not an image"));
    }
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let safe: String = stem.chars().map(|c| if c.is_alphanumeric() || "._-".contains(c) { c } else { '-' }).collect();
    let safe = safe.trim_matches(['.', '-']);
    Ok(format!("{}.{ext}", if safe.is_empty() { "image" } else { safe }))
}

/// Stores an image and returns its path. An equal image of the same name is used as it is.
pub fn save(doc_dir: &Path, root: Option<&Path>, folder: &str, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    if bytes.is_empty() {
        return Err("The image is empty".into());
    }
    if bytes.len() > MAX_BYTES {
        return Err("The image is larger than 100 MB".into());
    }
    let name = clean_name(name)?;
    let dir = target_dir(doc_dir, root, folder)?;
    let (stem, ext) = name.rsplit_once('.').unwrap_or((&name, ""));
    for n in 1.. {
        let file = dir.join(if n == 1 { name.clone() } else { format!("{stem}-{n}.{ext}") });
        match fs::OpenOptions::new().write(true).create_new(true).open(&file) {
            Ok(mut f) => {
                return f.write_all(bytes).map(|_| file.clone()).map_err(|e| {
                    let _ = fs::remove_file(&file);
                    format!("{}: {e}", file.display())
                });
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                if fs::read(&file).is_ok_and(|old| old == bytes) {
                    return Ok(file);
                }
            }
            Err(e) => return Err(format!("{}: {e}", file.display())),
        }
    }
    unreachable!()
}

/// Brings a dropped image file near the document. One that is there already stays where it is.
pub fn import(doc_dir: &Path, root: Option<&Path>, folder: &str, source: &str) -> Result<PathBuf, String> {
    let source = fs::canonicalize(source).map_err(|e| format!("{source}: {e}"))?;
    let name = source.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    clean_name(&name)?;
    if source.starts_with(root.unwrap_or(doc_dir)) {
        return Ok(source);
    }
    if fs::metadata(&source).map_err(|e| e.to_string())?.len() > MAX_BYTES as u64 {
        return Err("The image is larger than 100 MB".into());
    }
    save(doc_dir, root, folder, &name, &fs::read(&source).map_err(|e| e.to_string())?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn images_get_free_names_in_the_chosen_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let root = canonical_dir(&tmp.path().to_string_lossy()).unwrap();
        let docs = root.join("docs");
        fs::create_dir(&docs).unwrap();
        let put = |folder: &str, name: &str, bytes: &[u8]| save(&docs, Some(&root), folder, name, bytes);
        assert_eq!(put("images", "My photo (1).PNG", b"a").unwrap(), docs.join("images/My-photo--1.png"));
        assert_eq!(put("images", "a.png", b"a").unwrap(), docs.join("images/a.png"));
        assert_eq!(put("images", "a.png", b"b").unwrap(), docs.join("images/a-2.png"));
        assert_eq!(put("images", "a.png", b"b").unwrap(), docs.join("images/a-2.png"));
        assert_eq!(put("/assets/img", "a.png", b"b").unwrap(), root.join("assets/img/a.png"));
        assert_eq!(put("../shared", "a.png", b"b").unwrap(), root.join("shared/a.png"));
        assert!(put("../../out", "a.png", b"b").is_err());
        assert!(put("images", "a.sh", b"b").is_err());
        assert!(put("images", "a.png", b"").is_err());
        assert!(!root.parent().unwrap().join("out").exists());
    }

    #[test]
    fn dropped_images_are_copied_only_from_outside() {
        let tmp = tempfile::tempdir().unwrap();
        let root = canonical_dir(&tmp.path().to_string_lossy()).unwrap().join("p");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("in.png"), b"x").unwrap();
        let outer = root.parent().unwrap().join("out.png");
        fs::write(&outer, b"y").unwrap();
        let import = |p: &Path| import(&root, Some(&root), "images", &p.to_string_lossy()).unwrap();
        assert_eq!(import(&root.join("in.png")), root.join("in.png"));
        assert_eq!(import(&outer), root.join("images/out.png"));
        assert!(outer.exists());
    }
}
