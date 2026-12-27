//! Backup copies of unsaved edits, kept in the app's own data folder so a crash doesn't lose them.

use crate::fsops::write_private;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub id: String,
    /// The document's path, and its project's (none for a file opened on its own).
    pub path: String,
    pub project: Option<String>,
    pub text: String,
    pub encoding: String,
    pub bom: bool,
    pub eol: Option<crate::text::Eol>,
    /// Fingerprint of the file's text when editing began, to notice changes made since.
    pub base: String,
    /// Milliseconds since 1970.
    pub saved_at: u64,
}

fn file(dir: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || id.len() > 80 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("Invalid draft id".into());
    }
    Ok(dir.join(format!("{id}.json")))
}

pub fn save(dir: &Path, draft: &Draft) -> Result<(), String> {
    let target = file(dir, &draft.id)?;
    let json = serde_json::to_vec(draft).map_err(|e| e.to_string())?;
    write_private(&target, &json)
}

pub fn delete(dir: &Path, id: &str) -> Result<(), String> {
    match fs::remove_file(file(dir, id)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// All readable drafts, oldest first.
pub fn list(dir: &Path) -> Vec<Draft> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let mut drafts: Vec<Draft> = entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| serde_json::from_slice(&fs::read(e.path()).ok()?).ok())
        .collect();
    drafts.sort_by_key(|d| d.saved_at);
    drafts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drafts_are_stored_listed_and_deleted() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("drafts");
        assert!(list(&dir).is_empty());
        let draft = |id: &str, saved_at| Draft {
            id: id.into(),
            path: "/p/a.md".into(),
            project: Some("/p".into()),
            text: "línea\n".into(),
            encoding: "UTF-8".into(),
            bom: false,
            eol: Some(crate::text::Eol::Crlf),
            base: "0".into(),
            saved_at,
        };
        save(&dir, &draft("s1-2", 2)).unwrap();
        save(&dir, &draft("s1-1", 1)).unwrap();
        fs::write(dir.join("broken.json"), "{").unwrap();
        assert_eq!(list(&dir), [draft("s1-1", 1), draft("s1-2", 2)]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(dir.join("s1-1.json")).unwrap().permissions().mode() & 0o777, 0o600);
        }
        delete(&dir, "s1-1").unwrap();
        delete(&dir, "s1-1").unwrap();
        assert_eq!(list(&dir).len(), 1);
        assert!(save(&dir, &draft("../evil", 1)).is_err());
    }
}
