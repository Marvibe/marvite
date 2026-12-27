//! Spell checking with Hunspell dictionaries: a bundled US English one and those installed on the system.

use crate::fsops::write_private;
use crate::text;
use serde::Serialize;
use spellbook::Dictionary;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

const BUNDLED: &str = "en_US";
const BUNDLED_AFF: &str = include_str!("../dictionaries/en_US.aff");
const BUNDLED_DIC: &str = include_str!("../dictionaries/en_US.dic");
const MAX_SUGGESTIONS: usize = 6;

#[derive(Serialize)]
pub struct Languages {
    /// Dictionary names such as "en_US" or "uk_UA".
    pub available: Vec<String>,
    /// The ones to start with: the system's language if there is a dictionary for it, and English.
    pub default: Vec<String>,
}

#[derive(Default)]
pub struct Speller {
    loaded: Mutex<HashMap<String, Arc<Dictionary>>>,
    /// Words the user added, read from their file on first use.
    personal: Mutex<Option<HashSet<String>>>,
}

fn dictionary_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = dirs::data_dir().into_iter().map(|d| d.join("hunspell")).collect();
    dirs.extend(
        ["/usr/share/hunspell", "/usr/share/myspell", "/usr/share/myspell/dicts", "/usr/local/share/hunspell", "/Library/Spelling"]
            .map(PathBuf::from),
    );
    dirs
}

/// Installed dictionaries by name; the first folder that has one wins.
fn installed(dirs: &[PathBuf]) -> BTreeMap<String, PathBuf> {
    let mut found = BTreeMap::new();
    for entry in dirs.iter().filter_map(|d| fs::read_dir(d).ok()).flatten().flatten() {
        let path = entry.path();
        let Some(name) = path.file_stem().map(|s| s.to_string_lossy().into_owned()) else { continue };
        // "hyph_…" files are for hyphenation.
        if path.extension().is_some_and(|x| x == "dic") && !name.starts_with("hyph") && path.with_extension("aff").is_file() {
            found.entry(name).or_insert(path);
        }
    }
    found
}

fn system_language() -> Option<String> {
    let value = ["LC_ALL", "LC_MESSAGES", "LANG"].iter().find_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty()))?;
    Some(value.split(['.', '@']).next()?.to_string())
}

fn default_languages(available: &[String], system: Option<&str>) -> Vec<String> {
    let system = system.and_then(|s| {
        let lang = s.split('_').next().unwrap_or(s);
        available
            .iter()
            .find(|a| *a == s)
            .or_else(|| available.iter().find(|a| a.split(['_', '-']).next() == Some(lang)))
    });
    match system {
        Some(s) if s.starts_with("en") => vec![s.clone()],
        Some(s) => vec![s.clone(), BUNDLED.into()],
        None => vec![BUNDLED.into()],
    }
}

pub fn languages() -> Languages {
    let mut available: Vec<String> = installed(&dictionary_dirs()).into_keys().collect();
    if !available.iter().any(|a| a == BUNDLED) {
        available.push(BUNDLED.into());
        available.sort();
    }
    let default = default_languages(&available, system_language().as_deref());
    Languages { available, default }
}

/// Reads a dictionary file in the encoding its .aff file names.
fn read_dictionary(dic: &Path) -> Result<Dictionary, String> {
    let read = |p: &Path| fs::read(p).map_err(|e| format!("{}: {e}", p.display()));
    let aff = read(&dic.with_extension("aff"))?;
    let label = String::from_utf8_lossy(&aff)
        .lines()
        .find_map(|l| l.trim_start_matches('\u{feff}').strip_prefix("SET ").map(|s| s.trim().to_string()))
        .unwrap_or_else(|| "ISO8859-1".into());
    // Hunspell writes "ISO8859-2" and "microsoft-cp1251" where everyone else has a standard name.
    let label = label.replace("ISO8859", "ISO-8859").replace("microsoft-cp", "windows-");
    let decode = |bytes: &[u8]| text::decode(bytes, Some(&label)).map(|d| d.text);
    Dictionary::new(&decode(&aff)?, &decode(&read(dic)?)?).map_err(|e| format!("{}: {e}", dic.display()))
}

impl Speller {
    fn dictionary(&self, name: &str) -> Result<Arc<Dictionary>, String> {
        if let Some(d) = self.loaded.lock().unwrap().get(name) {
            return Ok(d.clone());
        }
        let dict = match installed(&dictionary_dirs()).get(name) {
            Some(path) => read_dictionary(path)?,
            None if name == BUNDLED => Dictionary::new(BUNDLED_AFF, BUNDLED_DIC).map_err(|e| e.to_string())?,
            None => return Err(format!("There is no dictionary for {name}")),
        };
        let dict = Arc::new(dict);
        self.loaded.lock().unwrap().insert(name.into(), dict.clone());
        Ok(dict)
    }

    fn dictionaries(&self, names: &[String]) -> Vec<Arc<Dictionary>> {
        names.iter().filter_map(|n| self.dictionary(n).ok()).collect()
    }

    fn with_personal<T>(&self, file: &Path, f: impl FnOnce(&mut HashSet<String>) -> T) -> T {
        let mut personal = self.personal.lock().unwrap();
        f(personal.get_or_insert_with(|| {
            fs::read_to_string(file).unwrap_or_default().lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect()
        }))
    }

    /// The words no chosen dictionary knows. Without any usable dictionary nothing is wrong.
    pub fn misspelled(&self, names: &[String], words: Vec<String>, personal: &Path) -> Vec<String> {
        let dicts = self.dictionaries(names);
        if dicts.is_empty() {
            return Vec::new();
        }
        let own = self.with_personal(personal, |p| p.clone());
        words
            .into_iter()
            .filter(|w| !own.contains(w) && !own.contains(&w.to_lowercase()) && !dicts.iter().any(|d| d.check(w)))
            .collect()
    }

    pub fn suggest(&self, names: &[String], word: &str) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for dict in self.dictionaries(names) {
            let mut found = Vec::new();
            dict.suggest(word, &mut found);
            for s in found {
                if !out.contains(&s) {
                    out.push(s);
                }
            }
        }
        out.truncate(MAX_SUGGESTIONS);
        out
    }

    pub fn add(&self, word: &str, personal: &Path) -> Result<(), String> {
        let word = word.trim();
        if word.is_empty() || word.contains('\n') {
            return Err("Not a word".into());
        }
        self.with_personal(personal, |words| {
            words.insert(word.into());
            let mut sorted: Vec<&str> = words.iter().map(String::as_str).collect();
            sorted.sort_unstable();
            write_private(personal, (sorted.join("\n") + "\n").as_bytes())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_suggests_and_learns() {
        let tmp = tempfile::tempdir().unwrap();
        let own = tmp.path().join("words.txt");
        let en = [BUNDLED.to_string()];
        let s = Speller::default();
        s.loaded.lock().unwrap().insert(BUNDLED.into(), Arc::new(Dictionary::new(BUNDLED_AFF, BUNDLED_DIC).unwrap()));
        let words = |w: &[&str]| w.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(s.misspelled(&en, words(&["hello", "Hello", "don't", "don’t", "recieve", "Marvite"]), &own), ["recieve", "Marvite"]);
        assert!(s.suggest(&en, "recieve").contains(&"receive".to_string()));
        s.add("Marvite", &own).unwrap();
        assert!(s.misspelled(&en, words(&["Marvite"]), &own).is_empty());
        assert_eq!(fs::read_to_string(&own).unwrap(), "Marvite\n");
        assert!(Speller::default().misspelled(&["xx_XX".into()], words(&["qqq"]), &own).is_empty());
    }

    #[test]
    fn installed_dictionaries_in_old_encodings() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_path_buf();
        fs::write(dir.join("xx_YY.aff"), "SET microsoft-cp1251\n").unwrap();
        fs::write(dir.join("xx_YY.dic"), b"1\n\xef\xf0\xe8\xe2\xb3\xf2\n").unwrap();
        fs::write(dir.join("hyph_xx.dic"), "").unwrap();
        let found = installed(&[dir]);
        assert_eq!(found.keys().collect::<Vec<_>>(), ["xx_YY"]);
        assert!(read_dictionary(&found["xx_YY"]).unwrap().check("привіт"));
    }

    #[test]
    fn starts_with_the_system_language() {
        let have: Vec<String> = ["en_GB", "en_US", "uk_UA"].map(String::from).into();
        assert_eq!(default_languages(&have, Some("uk_UA")), ["uk_UA", "en_US"]);
        assert_eq!(default_languages(&have, Some("en_GB")), ["en_GB"]);
        assert_eq!(default_languages(&have, Some("en_IE")), ["en_GB"]);
        assert_eq!(default_languages(&have, Some("C")), ["en_US"]);
    }
}
