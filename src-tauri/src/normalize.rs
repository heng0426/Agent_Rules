use crate::models::{AppError, LineEnding};
use sha2::{Digest, Sha256};

const UTF8_BOM: &[u8] = &[0xEF, 0xBB, 0xBF];

/// Decode UTF-8 bytes and report whether a leading BOM was present.
pub fn decode_utf8(bytes: &[u8]) -> Result<(String, bool), AppError> {
    let (slice, has_bom) = if bytes.starts_with(UTF8_BOM) {
        (&bytes[3..], true)
    } else {
        (bytes, false)
    };
    let text = std::str::from_utf8(slice)
        .map_err(|_| AppError::Validation("文件不是有效的 UTF-8 编码，已拒绝自动处理".to_string()))?;
    Ok((text.to_string(), has_bom))
}

/// Detect dominant line ending (`CRLF` vs `LF`). Defaults to `LF` when ambiguous/single-line.
pub fn detect_line_ending(text: &str) -> LineEnding {
    let bytes = text.as_bytes();
    let mut crlf = 0usize;
    let mut lf_only = 0usize;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
            crlf += 1;
            i += 2;
        } else if bytes[i] == b'\n' {
            lf_only += 1;
            i += 1;
        } else {
            i += 1;
        }
    }
    if crlf > 0 && crlf >= lf_only {
        LineEnding::Crlf
    } else {
        LineEnding::Lf
    }
}

/// Convert all line endings to `\n` without stripping trailing newlines.
pub fn to_lf(text: &str) -> String {
    let stripped = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    stripped.replace("\r\n", "\n").replace('\r', "\n")
}

/// Normalize content for consistency verification:
/// - strip optional UTF-8 BOM
/// - normalize line endings to `\n`
/// - ignore trailing blank-line variance (trim trailing `\n`, ensure single trailing `\n` if non-empty)
pub fn normalize_for_compare(text: &str) -> String {
    let lf = to_lf(text);
    let trimmed = lf.trim_end_matches('\n');
    if trimmed.is_empty() {
        String::new()
    } else {
        format!("{}\n", trimmed)
    }
}

/// Format LF text using the chosen target line ending, preserving single trailing newline if non-empty.
pub fn format_with_line_ending(text: &str, ending: LineEnding) -> String {
    let normalized = normalize_for_compare(text);
    match ending {
        LineEnding::Lf => normalized,
        LineEnding::Crlf => normalized.replace('\n', "\r\n"),
    }
}

pub fn line_ending_str(ending: LineEnding) -> &'static str {
    match ending {
        LineEnding::Lf => "\n",
        LineEnding::Crlf => "\r\n",
    }
}

pub fn sha256_hex(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())
}

pub fn count_lines(text: &str) -> usize {
    if text.is_empty() {
        0
    } else {
        to_lf(text).lines().count()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crlf_and_lf_and_trailing_newlines_normalize_identically() {
        let a = "# Rules\n\n- A\n- B\n";
        let b = "# Rules\r\n\r\n- A\r\n- B\r\n\r\n\r\n";
        let c = "\u{FEFF}# Rules\n\n- A\n- B";
        assert_eq!(normalize_for_compare(a), normalize_for_compare(b));
        assert_eq!(normalize_for_compare(a), normalize_for_compare(c));
        assert_eq!(
            sha256_hex(&normalize_for_compare(a)),
            sha256_hex(&normalize_for_compare(b))
        );
    }

    #[test]
    fn detects_and_preserves_line_ending() {
        assert_eq!(detect_line_ending("a\r\nb\r\n"), LineEnding::Crlf);
        assert_eq!(detect_line_ending("a\nb\n"), LineEnding::Lf);
        assert_eq!(detect_line_ending("single line"), LineEnding::Lf);
        assert_eq!(
            format_with_line_ending("a\nb\n", LineEnding::Crlf),
            "a\r\nb\r\n"
        );
    }

    #[test]
    fn rejects_invalid_utf8_and_flags_bom() {
        let with_bom = [0xEF, 0xBB, 0xBF, b'h', b'i'];
        let (text, has_bom) = decode_utf8(&with_bom).unwrap();
        assert_eq!(text, "hi");
        assert!(has_bom);

        let invalid = [0xFF, 0xFE, 0x00];
        assert!(decode_utf8(&invalid).is_err());
    }
}
