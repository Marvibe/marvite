//! Moves data saved under the app's old name, Parchment, to its new one.

use std::fs;
use std::io;
use std::path::Path;

const OLD_IDENTIFIER: &str = "dev.parchment.editor";
pub const OLD_SETTINGS_DIR: &str = ".parchment";
pub const SETTINGS_DIR: &str = ".marvite";

/// Copies the old app folders (recent projects, web view storage) on the first start under
/// `identifier`. The originals stay, so the old version keeps working.
pub fn app_data(identifier: &str) {
    let mut bases: Vec<_> = [dirs::config_dir(), dirs::data_local_dir()].into_iter().flatten().collect();
    bases.dedup();
    for base in bases {
        if let Err(e) = copy_once(&base.join(OLD_IDENTIFIER), &base.join(identifier)) {
            eprintln!("Could not copy Parchment's data in {}: {e}", base.display());
        }
    }
}

/// Copies `old` to `new` unless `new` exists. Goes through a temporary folder, so an interrupted
/// copy is never mistaken for a finished one.
fn copy_once(old: &Path, new: &Path) -> io::Result<()> {
    if !old.is_dir() || new.exists() {
        return Ok(());
    }
    let tmp = new.with_extension("migrating");
    if tmp.exists() {
        fs::remove_dir_all(&tmp)?;
    }
    copy_dir(old, &tmp)?;
    fs::rename(&tmp, new)
}

fn copy_dir(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    fs::set_permissions(to, fs::metadata(from)?.permissions())?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

/// Renames a project's `.parchment` folder to `.marvite`, unless it already has a `.marvite` one.
/// Only a folder holding Parchment's settings file is touched. If the rename fails, the settings
/// are still read from the old folder.
pub fn project_dir(root: &Path) {
    let old = root.join(OLD_SETTINGS_DIR);
    let new = root.join(SETTINGS_DIR);
    let ours = fs::symlink_metadata(&old).is_ok_and(|m| m.is_dir()) && old.join("settings.json").is_file();
    if ours && fs::symlink_metadata(&new).is_err() {
        if let Err(e) = fs::rename(&old, &new) {
            eprintln!("Could not rename {}: {e}", old.display());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fsops::{load_settings, save_settings, ProjectSettings, Startup};

    fn write(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    #[test]
    fn app_folder_is_copied_once() {
        let tmp = tempfile::tempdir().unwrap();
        let (old, new) = (tmp.path().join("dev.parchment.editor"), tmp.path().join("dev.marvite.editor"));
        copy_once(&old, &new).unwrap();
        assert!(!new.exists());

        write(&old.join("recent-projects.json"), "[\"/a\"]");
        write(&old.join("localstorage/state.db"), "x");
        // Left behind by an interrupted copy.
        write(&tmp.path().join("dev.marvite.migrating/junk"), "");
        copy_once(&old, &new).unwrap();
        assert_eq!(fs::read_to_string(new.join("recent-projects.json")).unwrap(), "[\"/a\"]");
        assert!(new.join("localstorage/state.db").exists());
        assert!(!new.join("junk").exists());
        assert!(old.join("recent-projects.json").exists());

        write(&old.join("recent-projects.json"), "[]");
        copy_once(&old, &new).unwrap();
        assert_eq!(fs::read_to_string(new.join("recent-projects.json")).unwrap(), "[\"/a\"]");
    }

    #[test]
    fn project_folder_is_renamed_with_its_settings() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        write(&root.join(".parchment/settings.json"), r#"{"startup":"readme"}"#);
        assert_eq!(load_settings(root).startup, Startup::Readme);
        project_dir(root);
        assert!(!root.join(".parchment").exists());
        assert_eq!(load_settings(root).startup, Startup::Readme);
        save_settings(root, &ProjectSettings::default()).unwrap();
        assert!(!root.join(".parchment").exists());
    }

    #[test]
    fn existing_new_folder_and_foreign_folders_are_left_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        write(&root.join(".parchment/other.txt"), "");
        project_dir(root);
        assert!(root.join(".parchment/other.txt").exists() && !root.join(".marvite").exists());

        write(&root.join(".parchment/settings.json"), r#"{"startup":"readme"}"#);
        write(&root.join(".marvite/settings.json"), r#"{"startup":"none"}"#);
        project_dir(root);
        assert!(root.join(".parchment/settings.json").exists());
        assert_eq!(load_settings(root).startup, Startup::None);
    }
}
