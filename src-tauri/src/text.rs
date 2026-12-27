//! Turning file bytes into text and back without changing anything but the user's edits:
//! detects binary files, encodings and line endings.

use chardetng::EncodingDetector;
use encoding_rs::{Encoding, UTF_16BE, UTF_16LE, UTF_8};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Eol {
    Lf,
    Crlf,
    Cr,
}

impl Eol {
    pub fn as_str(self) -> &'static str {
        match self {
            Eol::Lf => "\n",
            Eol::Crlf => "\r\n",
            Eol::Cr => "\r",
        }
    }
}

/// A text file as the editor sees it. `text` always uses `\n`.
#[derive(Serialize, Debug)]
pub struct Document {
    pub text: String,
    pub encoding: &'static str,
    pub bom: bool,
    /// The most common line ending, or none for a file without line breaks.
    pub eol: Option<Eol>,
    pub mixed_eol: bool,
    /// Some bytes don't fit the encoding, so saving would not write them back unchanged.
    pub lossy: bool,
}

pub const BINARY: &str = "This is a binary file, so it can't be shown as text";

fn bom_encoding(bytes: &[u8]) -> Option<(&'static Encoding, usize)> {
    Encoding::for_bom(bytes)
}

/// UTF-16 without a byte order mark: mostly-Latin text has a zero in every other byte.
fn utf16_without_bom(bytes: &[u8]) -> Option<&'static Encoding> {
    let sample = &bytes[..bytes.len().min(4096) & !1];
    if sample.len() < 4 || bytes.len() % 2 != 0 {
        return None;
    }
    let half = sample.len() / 2;
    let even = sample.iter().step_by(2).filter(|b| **b == 0).count();
    let odd = sample.iter().skip(1).step_by(2).filter(|b| **b == 0).count();
    if even == 0 && odd * 10 >= half * 7 {
        Some(UTF_16LE)
    } else if odd == 0 && even * 10 >= half * 7 {
        Some(UTF_16BE)
    } else {
        None
    }
}

/// Decides by content: text has no zero bytes (outside UTF-16) and hardly any control characters.
pub fn is_binary(bytes: &[u8]) -> bool {
    if bom_encoding(bytes).is_some() || utf16_without_bom(bytes).is_some() {
        return false;
    }
    if bytes.contains(&0) {
        return true;
    }
    let control = bytes
        .iter()
        .filter(|b| **b < 0x20 && !matches!(**b, b'\t' | b'\n' | b'\r' | 0x0c | 0x1b | 0x08))
        .count();
    control * 20 > bytes.len()
}

/// The encoding of non-binary content. `complete` is false when `bytes` is only the start of a file.
pub fn detect(bytes: &[u8], complete: bool) -> &'static Encoding {
    if let Some((encoding, _)) = bom_encoding(bytes) {
        return encoding;
    }
    if let Some(encoding) = utf16_without_bom(bytes) {
        return encoding;
    }
    match std::str::from_utf8(bytes) {
        Ok(_) => return UTF_8,
        // A character cut in half at the end of a sample.
        Err(e) if !complete && e.error_len().is_none() => return UTF_8,
        Err(_) => {}
    }
    let mut detector = EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
    detector.feed(bytes, complete);
    detector.guess(None, chardetng::Utf8Detection::Deny)
}

/// Decodes a file, with the encoding given by `label` or the detected one.
pub fn decode(bytes: &[u8], label: Option<&str>) -> Result<Document, String> {
    let encoding = match label {
        Some(l) => Encoding::for_label(l.as_bytes()).ok_or_else(|| format!("Unknown encoding: {l}"))?,
        None if is_binary(bytes) => return Err(BINARY.into()),
        None => detect(bytes, true),
    };
    let bom = match bom_encoding(bytes) {
        Some((e, len)) if e == encoding => len,
        _ => 0,
    };
    let (raw, had_errors) = encoding.decode_without_bom_handling(&bytes[bom..]);
    let lossy = had_errors || encode_raw(&raw, encoding).map_or(true, |b| b != bytes[bom..]);
    let (eol, mixed_eol) = line_endings(&raw);
    Ok(Document {
        text: normalize(raw.into_owned()),
        encoding: encoding.name(),
        bom: bom > 0,
        eol,
        mixed_eol,
        lossy,
    })
}

/// Encodes editor text for saving. Fails, naming the character, if the encoding can't hold it.
pub fn encode(text: &str, label: &str, bom: bool, eol: Eol) -> Result<Vec<u8>, String> {
    let encoding = Encoding::for_label(label.as_bytes()).ok_or_else(|| format!("Unknown encoding: {label}"))?;
    let mut text = normalize(text.to_string());
    if eol != Eol::Lf {
        text = text.replace('\n', eol.as_str());
    }
    let body = encode_raw(&text, encoding)
        .map_err(|c| format!("unmappable: {} can't store the character \u{201c}{c}\u{201d}", encoding.name()))?;
    let mark: &[u8] = match bom {
        true if encoding == UTF_8 => &[0xef, 0xbb, 0xbf],
        true if encoding == UTF_16LE => &[0xff, 0xfe],
        true if encoding == UTF_16BE => &[0xfe, 0xff],
        _ => &[],
    };
    Ok([mark, &body].concat())
}

/// The exact bytes of `text` in `encoding`, or the first character it can't represent.
fn encode_raw(text: &str, encoding: &'static Encoding) -> Result<Vec<u8>, char> {
    // encoding_rs only decodes UTF-16.
    if encoding == UTF_16LE {
        return Ok(text.encode_utf16().flat_map(u16::to_le_bytes).collect());
    }
    if encoding == UTF_16BE {
        return Ok(text.encode_utf16().flat_map(u16::to_be_bytes).collect());
    }
    let (bytes, _, unmappable) = encoding.encode(text);
    if unmappable {
        let bad = text.chars().find(|c| encoding.encode(c.encode_utf8(&mut [0; 4])).2);
        return Err(bad.unwrap_or('?'));
    }
    Ok(bytes.into_owned())
}

pub fn normalize(text: String) -> String {
    if text.contains('\r') {
        text.replace("\r\n", "\n").replace('\r', "\n")
    } else {
        text
    }
}

/// The most common line ending and whether there is more than one kind.
pub fn line_endings(text: &str) -> (Option<Eol>, bool) {
    let crlf = text.matches("\r\n").count();
    let lf = text.matches('\n').count() - crlf;
    let cr = text.matches('\r').count() - crlf;
    let kinds = [(lf, Eol::Lf), (crlf, Eol::Crlf), (cr, Eol::Cr)];
    let mixed = kinds.iter().filter(|(n, _)| *n > 0).count() > 1;
    // On a tie the earlier kind wins.
    let best = kinds.iter().rev().max_by_key(|(n, _)| *n).unwrap();
    ((best.0 > 0).then_some(best.1), mixed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn round_trip(bytes: &[u8], encoding: &str) {
        let doc = decode(bytes, None).unwrap();
        assert_eq!(doc.encoding, encoding);
        assert!(!doc.lossy);
        let out = encode(&doc.text, doc.encoding, doc.bom, doc.eol.unwrap_or(Eol::Lf)).unwrap();
        assert_eq!(out, bytes);
    }

    #[test]
    fn files_survive_a_round_trip() {
        round_trip("# Olá\r\nmundo\r\n".as_bytes(), "UTF-8");
        round_trip(b"\xef\xbb\xbfbom\n", "UTF-8");
        round_trip(b"old\rmac\r", "UTF-8");
        round_trip(b"", "UTF-8");
        let russian = "<?php // Привет, это старый файл с комментариями\r\necho 'Здравствуйте, мир';\r\n";
        round_trip(&encoding_rs::WINDOWS_1251.encode(russian).0, "windows-1251");
        let french = "Les élèves ont déjà mangé à la cantine, où l'été était très agréable.\n";
        round_trip(&encoding_rs::WINDOWS_1252.encode(french).0, "windows-1252");
        let utf16: Vec<u8> = "plain text\r\n".encode_utf16().flat_map(u16::to_le_bytes).collect();
        round_trip(&utf16, "UTF-16LE");
        round_trip(&[&[0xfe, 0xff][..], &[0x04, 0x1f, 0, 10]].concat(), "UTF-16BE");
    }

    #[test]
    fn binary_is_decided_by_content() {
        assert!(is_binary(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR"));
        assert!(is_binary(b"\x01\x02\x03\x04abc"));
        assert!(!is_binary(b""));
        assert!(!is_binary(b"\x1b[31mlog\x1b[0m\n"));
        assert!(!is_binary("日本語".as_bytes()));
        assert_eq!(decode(b"a\0b", None).unwrap_err(), BINARY);
    }

    #[test]
    fn line_endings_are_counted() {
        assert_eq!(line_endings("a"), (None, false));
        assert_eq!(line_endings("a\r\nb\r\n"), (Some(Eol::Crlf), false));
        assert_eq!(line_endings("a\r\nb\r\nc\n"), (Some(Eol::Crlf), true));
        assert_eq!(line_endings("a\r\nb\n"), (Some(Eol::Lf), true));
    }

    #[test]
    fn unmappable_characters_are_named() {
        let err = encode("price € → 5", "windows-1252", false, Eol::Lf).unwrap_err();
        assert!(err.starts_with("unmappable:") && err.contains('→'), "{err}");
    }

    #[test]
    fn a_wrong_encoding_is_flagged() {
        assert!(decode(b"caf\xe9\n", Some("utf-8")).unwrap().lossy);
        assert!(!decode(b"caf\xe9\n", Some("windows-1252")).unwrap().lossy);
    }
}
