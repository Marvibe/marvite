//! Search across every text file of a project.

use crate::fsops::{Excludes, ProjectSettings};
use crate::text;
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

const MAX_MATCHES: usize = 2000;
const MAX_PER_FILE: usize = 200;
const MAX_LISTED_FILES: usize = 100_000;
/// Bigger files are read in pieces instead of being held in memory.
const STREAM_ABOVE: u64 = 20 * 1024 * 1024;
const SAMPLE: usize = 64 * 1024;
const MAX_LINE: u64 = 1024 * 1024;
/// Characters shown around a match.
const CONTEXT_BEFORE: usize = 40;
const CONTEXT_AFTER: usize = 120;

#[derive(Deserialize, Default, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Query {
    pub text: String,
    pub match_case: bool,
    pub whole_word: bool,
    pub regex: bool,
    /// Only files with these extensions or full names (lower case); empty means all.
    pub names: Vec<String>,
}

impl Query {
    fn pattern(&self) -> Result<Regex, String> {
        let mut p = if self.regex { self.text.clone() } else { regex::escape(&self.text) };
        if self.whole_word {
            p = format!(r"\b{{start-half}}(?:{p})\b{{end-half}}");
        }
        RegexBuilder::new(&p)
            .case_insensitive(!self.match_case)
            .build()
            .map_err(|e| format!("Invalid expression: {}", e.to_string().lines().last().unwrap_or_default().trim()))
    }

    fn wants(&self, path: &Path) -> bool {
        if self.names.is_empty() {
            return true;
        }
        let name = path.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
        let ext = name.rsplit_once('.').map_or("", |(_, e)| e);
        self.names.iter().any(|n| *n == name || *n == ext)
    }
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Match {
    /// Zero-based line, and columns in UTF-16 units as the editor counts them.
    pub line: usize,
    pub start: usize,
    pub end: usize,
    pub before: String,
    pub text: String,
    pub after: String,
}

#[derive(Serialize, Debug)]
pub struct FileMatches {
    pub path: String,
    pub matches: Vec<Match>,
    /// More matches exist in this file than are listed.
    pub more: bool,
}

#[derive(Serialize, Debug, Default)]
pub struct Results {
    pub files: Vec<FileMatches>,
    pub total: usize,
    /// The search stopped at the limit.
    pub limited: bool,
    /// A newer search took over; the results are incomplete.
    pub cancelled: bool,
}

/// Visits the project's files in name order, folders after files. Symbolic links are not followed.
fn walk(dir: &Path, rel: &str, excludes: &Excludes, visit: &mut dyn FnMut(PathBuf) -> bool) -> bool {
    let Ok(entries) = fs::read_dir(dir) else { return true };
    let mut entries: Vec<_> = entries.flatten().filter_map(|e| Some((e.file_type().ok()?, e))).collect();
    entries.sort_by_key(|(t, e)| (t.is_dir(), e.file_name()));
    for (kind, entry) in entries {
        if kind.is_file() {
            if !visit(entry.path()) {
                return false;
            }
        } else if kind.is_dir() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let rel = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            if !excludes.contains(&name, &rel) && !walk(&entry.path(), &rel, excludes, visit) {
                return false;
            }
        }
    }
    true
}

/// Every file "Go to file" can offer.
pub fn list_files(root: &Path, settings: &ProjectSettings) -> Vec<String> {
    let mut files = Vec::new();
    walk(root, "", &Excludes::new(&settings.exclude), &mut |p| {
        files.push(p.to_string_lossy().into_owned());
        files.len() < MAX_LISTED_FILES
    });
    files
}

/// Searches the project. `open` holds the text of files with unsaved edits, which is searched
/// instead of what is on disk. Stops early when `cancelled` says so.
pub fn search(
    root: &Path,
    settings: &ProjectSettings,
    query: &Query,
    open: &HashMap<String, String>,
    cancelled: &(dyn Fn() -> bool + Sync),
) -> Result<Results, String> {
    if query.text.is_empty() {
        return Ok(Results::default());
    }
    let pattern = query.pattern()?;
    let mut files = Vec::new();
    walk(root, "", &Excludes::new(&settings.exclude), &mut |p| {
        if query.wants(&p) {
            files.push(p);
        }
        !cancelled()
    });

    let next = AtomicUsize::new(0);
    let total = AtomicUsize::new(0);
    let limited = AtomicBool::new(false);
    let found = Mutex::new(Vec::new());
    let workers = std::thread::available_parallelism().map_or(2, |n| n.get()).clamp(1, 8);
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(path) = files.get(i) else { break };
                if cancelled() {
                    break;
                }
                if total.load(Ordering::Relaxed) >= MAX_MATCHES {
                    limited.store(true, Ordering::Relaxed);
                    break;
                }
                let name = path.to_string_lossy();
                let mut hits = match open.get(name.as_ref()) {
                    Some(text) => Hits::in_text(&pattern, text),
                    None => search_file(&pattern, path, cancelled),
                };
                if hits.matches.is_empty() {
                    continue;
                }
                let before = total.fetch_add(hits.matches.len(), Ordering::Relaxed);
                if before + hits.matches.len() > MAX_MATCHES {
                    limited.store(true, Ordering::Relaxed);
                    hits.matches.truncate(MAX_MATCHES.saturating_sub(before));
                    if hits.matches.is_empty() {
                        break;
                    }
                }
                let entry = FileMatches { path: name.into_owned(), matches: hits.matches, more: hits.more };
                found.lock().unwrap().push((i, entry));
            });
        }
    });
    let mut found = found.into_inner().unwrap();
    found.sort_by_key(|(i, _)| *i);
    let files: Vec<_> = found.into_iter().map(|(_, f)| f).collect();
    Ok(Results {
        total: files.iter().map(|f| f.matches.len()).sum(),
        files,
        limited: limited.into_inner(),
        cancelled: cancelled(),
    })
}

#[derive(Default)]
struct Hits {
    matches: Vec<Match>,
    more: bool,
}

impl Hits {
    fn in_text(pattern: &Regex, text: &str) -> Self {
        let mut hits = Hits::default();
        for (n, line) in text.split('\n').enumerate() {
            if !hits.add_line(pattern, n, line) {
                break;
            }
        }
        hits
    }

    /// Returns false once the file has enough matches.
    fn add_line(&mut self, pattern: &Regex, n: usize, line: &str) -> bool {
        for m in pattern.find_iter(line).filter(|m| !m.is_empty()) {
            if self.matches.len() == MAX_PER_FILE {
                self.more = true;
                return false;
            }
            let units = |s: &str| s.chars().map(char::len_utf16).sum::<usize>();
            let start = units(&line[..m.start()]);
            let head = &line[..m.start()];
            let cut = head.char_indices().rev().nth(CONTEXT_BEFORE - 1).map_or(0, |(i, _)| i);
            let mut before = head[cut..].to_string();
            if cut == 0 {
                before = before.trim_start().to_string();
            } else {
                before.insert(0, '…');
            }
            self.matches.push(Match {
                line: n,
                start,
                end: start + units(m.as_str()),
                before,
                text: m.as_str().chars().take(200).collect(),
                after: line[m.end()..].chars().take(CONTEXT_AFTER).collect(),
            });
        }
        true
    }
}

fn search_file(pattern: &Regex, path: &Path, cancelled: &(dyn Fn() -> bool + Sync)) -> Hits {
    let Ok(meta) = fs::metadata(path) else { return Hits::default() };
    if meta.len() > STREAM_ABOVE {
        return search_large(pattern, path, cancelled).unwrap_or_default();
    }
    let Ok(bytes) = fs::read(path) else { return Hits::default() };
    match text::decode(&bytes, None) {
        Ok(doc) => Hits::in_text(pattern, &doc.text),
        Err(_) => Hits::default(),
    }
}

/// Line by line, for files too big to open. Finding a zero byte anywhere means the file is binary.
fn search_large(pattern: &Regex, path: &Path, cancelled: &(dyn Fn() -> bool + Sync)) -> std::io::Result<Hits> {
    let mut sample = Vec::new();
    fs::File::open(path)?.take(SAMPLE as u64).read_to_end(&mut sample)?;
    if text::is_binary(&sample) {
        return Ok(Hits::default());
    }
    let encoding = text::detect(&sample, false);
    let wide = encoding == encoding_rs::UTF_16LE || encoding == encoding_rs::UTF_16BE;
    let mut decoder = encoding.new_decoder();
    let mut reader = BufReader::with_capacity(SAMPLE, fs::File::open(path)?);
    let mut hits = Hits::default();
    let (mut line, mut n) = (String::new(), 0);
    let mut chunk = Vec::new();
    loop {
        chunk.clear();
        let read = if wide {
            reader.by_ref().take(SAMPLE as u64).read_to_end(&mut chunk)?
        } else {
            reader.by_ref().take(MAX_LINE).read_until(b'\n', &mut chunk)?
        };
        if !wide && chunk.contains(&0) {
            return Ok(Hits::default());
        }
        let mut piece = String::with_capacity(decoder.max_utf8_buffer_length(read).unwrap_or(read * 3));
        let _ = decoder.decode_to_string(&chunk, &mut piece, read == 0);
        line.push_str(&piece);
        while let Some(end) = line.find('\n') {
            if !hits.add_line(pattern, n, line[..end].trim_end_matches('\r')) {
                return Ok(hits);
            }
            line.drain(..=end);
            n += 1;
        }
        // An endless line is searched in pieces.
        if read == 0 || line.len() as u64 >= MAX_LINE {
            if !hits.add_line(pattern, n, &line) || read == 0 {
                return Ok(hits);
            }
            line.clear();
        }
        if cancelled() {
            return Ok(hits);
        }
    }
}

/// The line ending most of the project's text files use, from a sample of them.
pub fn common_eol(root: &Path, settings: &ProjectSettings) -> text::Eol {
    let (mut lf, mut crlf, mut seen) = (0, 0, 0);
    walk(root, "", &Excludes::new(&settings.exclude), &mut |p| {
        let hidden = p.strip_prefix(root).is_ok_and(|r| r.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.')));
        if hidden {
            return true;
        }
        let mut sample = Vec::new();
        let read = fs::File::open(&p).and_then(|f| f.take(8192).read_to_end(&mut sample));
        if read.is_ok() && !text::is_binary(&sample) {
            match text::line_endings(&String::from_utf8_lossy(&sample)).0 {
                Some(text::Eol::Lf) => lf += 1,
                Some(text::Eol::Crlf) => crlf += 1,
                _ => {}
            }
        }
        seen += 1;
        seen < 300
    });
    if crlf > lf {
        text::Eol::Crlf
    } else {
        text::Eol::Lf
    }
}

/// `path` relative to the root with forward slashes, as folder exclusions are written.
pub fn relative(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    Some(rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(tmp.path()).unwrap();
        for (name, content) in [
            ("notes.md", &b"# Title\nThe needle is here\r\nand Needle again"[..]),
            ("src/deep/page.php", b"<?php\n// needles\n"),
            (".env", b"KEY=needle\n"),
            ("old.txt", b"caf\xe9 d\xe9j\xe0 needle, tr\xe8s bien\n"),
            ("image.png", b"\x89PNG\0\0needle"),
            ("node_modules/x/index.js", b"needle"),
            ("a/build/out.txt", b"needle"),
            ("build/out.txt", b"needle"),
        ] {
            let p = root.join(name);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, content).unwrap();
        }
        (tmp, root)
    }

    fn run(root: &Path, settings: &ProjectSettings, q: Query) -> Vec<(String, usize)> {
        let r = search(root, settings, &q, &HashMap::new(), &|| false).unwrap();
        r.files.iter().map(|f| (relative(root, Path::new(&f.path)).unwrap(), f.matches.len())).collect()
    }

    fn q(text: &str) -> Query {
        Query { text: text.into(), ..Default::default() }
    }

    #[test]
    fn finds_all_text_and_skips_binary_and_excluded() {
        let (_t, root) = project();
        let mut settings = ProjectSettings::default();
        settings.exclude.push("/build".into());
        let got = run(&root, &settings, q("needle"));
        let expected = [(".env", 1), ("notes.md", 2), ("old.txt", 1), ("a/build/out.txt", 1), ("src/deep/page.php", 1)];
        assert_eq!(got, expected.map(|(p, n)| (p.to_string(), n)));

        settings.exclude.clear();
        assert!(run(&root, &settings, q("needle")).iter().any(|(p, _)| p.starts_with("node_modules")));
    }

    #[test]
    fn options_narrow_the_search() {
        let (_t, root) = project();
        let s = ProjectSettings::default();
        let md = |q: Query| run(&root, &s, Query { names: vec!["md".into()], ..q });
        assert_eq!(md(Query { match_case: true, ..q("Needle") }), [("notes.md".to_string(), 1)]);
        assert_eq!(md(Query { regex: true, ..q("n[e]+dle|title") }), [("notes.md".to_string(), 3)]);
        assert!(md(q("n[e]+dle")).is_empty());
        let words = run(&root, &s, Query { whole_word: true, names: vec!["php".into()], ..q("needle") });
        assert!(words.is_empty());
        assert!(search(&root, &s, &Query { regex: true, ..q("(") }, &HashMap::new(), &|| false).is_err());
    }

    #[test]
    fn unsaved_text_replaces_the_file_and_columns_are_utf16() {
        let (_t, root) = project();
        let path = root.join("notes.md").to_string_lossy().into_owned();
        let open = HashMap::from([(path.clone(), "x\n\t😀é fresh!".to_string())]);
        let s = ProjectSettings::default();
        let r = search(&root, &s, &q("fresh"), &open, &|| false).unwrap();
        let m = &r.files[0].matches[0];
        assert_eq!((m.line, m.start, m.end), (1, 5, 10));
        assert_eq!((m.before.as_str(), m.text.as_str(), m.after.as_str()), ("😀é ", "fresh", "!"));
        let r = search(&root, &s, &Query { names: vec!["md".into()], ..q("needle") }, &open, &|| false).unwrap();
        assert!(r.files.is_empty());
    }

    #[test]
    fn stops_at_the_limit_and_when_cancelled() {
        let tmp = tempfile::tempdir().unwrap();
        for i in 0..30 {
            fs::write(tmp.path().join(format!("{i}.txt")), "hit\n".repeat(300)).unwrap();
        }
        let s = ProjectSettings::default();
        let r = search(tmp.path(), &s, &q("hit"), &HashMap::new(), &|| false).unwrap();
        assert!(r.limited && r.total == MAX_MATCHES && r.files.iter().all(|f| f.more || f.matches.len() < 200));
        assert!(search(tmp.path(), &s, &q("hit"), &HashMap::new(), &|| true).unwrap().cancelled);
    }

    #[test]
    fn large_files_are_searched_in_pieces() {
        let tmp = tempfile::tempdir().unwrap();
        let mut text = "filler line\r\n".repeat(2_000_000);
        text.push_str("the needle\r\n");
        fs::write(tmp.path().join("big.log"), &text).unwrap();
        let r = search(tmp.path(), &ProjectSettings::default(), &q("needle"), &HashMap::new(), &|| false).unwrap();
        let m = &r.files[0].matches[0];
        assert_eq!((m.line, m.start), (2_000_000, 4));
    }

    #[test]
    fn project_line_endings_follow_the_majority() {
        let tmp = tempfile::tempdir().unwrap();
        let s = ProjectSettings::default();
        assert_eq!(common_eol(tmp.path(), &s), text::Eol::Lf);
        fs::write(tmp.path().join("a"), "a\r\nb\r\n").unwrap();
        fs::write(tmp.path().join("b"), "a\r\n").unwrap();
        fs::write(tmp.path().join("c"), "a\n").unwrap();
        assert_eq!(common_eol(tmp.path(), &s), text::Eol::Crlf);
    }

    #[test]
    fn files_are_listed_for_go_to_file() {
        let (_t, root) = project();
        let files = list_files(&root, &ProjectSettings::default());
        assert!(files.iter().any(|f| f.ends_with(".env")) && !files.iter().any(|f| f.contains("node_modules")));
    }
}
