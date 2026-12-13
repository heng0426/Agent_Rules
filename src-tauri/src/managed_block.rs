use crate::models::{AppError, InsertPosition, LineEnding, ManagedBlockMarkers};
use crate::normalize::{line_ending_str, normalize_for_compare, to_lf};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ManagedBlockParse {
    Found {
        /// Exact prefix bytes before the start marker line (including its trailing newline if any).
        before: String,
        /// Exact inner text between the start marker line and end marker line.
        inner: String,
        /// Exact suffix bytes after the end marker line (including any remaining newlines/content).
        after: String,
        /// 1-based line number of start marker.
        start_line: usize,
        /// 1-based line number of end marker.
        end_line: usize,
    },
    Missing,
    Broken {
        reason: String,
    },
}

#[derive(Debug, Clone)]
struct LineSpan {
    line_no: usize,
    byte_start: usize,
    byte_end: usize,
    content_without_nl: String,
}

fn split_line_spans(text: &str) -> Vec<LineSpan> {
    let mut spans = Vec::new();
    let bytes = text.as_bytes();
    let mut start = 0usize;
    let mut line_no = 1usize;

    while start < bytes.len() {
        let mut end = start;
        while end < bytes.len() && bytes[end] != b'\n' {
            end += 1;
        }
        let line_end = if end < bytes.len() && bytes[end] == b'\n' {
            end + 1
        } else {
            end
        };
        let raw_line = &text[start..line_end];
        let trimmed_nl = raw_line
            .strip_suffix("\r\n")
            .or_else(|| raw_line.strip_suffix('\n'))
            .unwrap_or(raw_line);
        spans.push(LineSpan {
            line_no,
            byte_start: start,
            byte_end: line_end,
            content_without_nl: trimmed_nl.to_string(),
        });
        start = line_end;
        line_no += 1;
    }

    spans
}

fn update_fence_state(line: &str, active_fence: &mut Option<(char, usize)>) {
    let trimmed = line.trim_start();
    let indent_len = line.len() - trimmed.len();
    if indent_len > 3 {
        return;
    }
    let first = match trimmed.chars().next() {
        Some(c @ ('`' | '~')) => c,
        _ => return,
    };
    let count = trimmed.chars().take_while(|&c| c == first).count();
    if count < 3 {
        return;
    }
    let rest = &trimmed[count..];
    match *active_fence {
        None => {
            // Backtick info strings cannot contain backticks in CommonMark
            if first == '`' && rest.contains('`') {
                return;
            }
            *active_fence = Some((first, count));
        }
        Some((fc, flen)) => {
            if fc == first && count >= flen && rest.trim().is_empty() {
                *active_fence = None;
            }
        }
    }
}

/// Parse a managed block while ignoring markers written inside fenced Markdown code blocks.
pub fn parse_managed_block(full_text: &str, markers: &ManagedBlockMarkers) -> ManagedBlockParse {
    let start_tok = markers.start_marker.trim();
    let end_tok = markers.end_marker.trim();
    if start_tok.is_empty() || end_tok.is_empty() || start_tok == end_tok {
        return ManagedBlockParse::Broken {
            reason: "受管区块起止标记无效或相同".to_string(),
        };
    }

    let spans = split_line_spans(full_text);
    let mut fence: Option<(char, usize)> = None;
    let mut starts: Vec<usize> = Vec::new();
    let mut ends: Vec<usize> = Vec::new();

    for (idx, span) in spans.iter().enumerate() {
        let trimmed = span.content_without_nl.trim();
        let was_in_fence = fence.is_some();
        update_fence_state(&span.content_without_nl, &mut fence);
        if was_in_fence || fence.is_some() {
            continue;
        }
        if trimmed == start_tok {
            starts.push(idx);
        } else if trimmed == end_tok {
            ends.push(idx);
        }
    }

    if starts.is_empty() && ends.is_empty() {
        return ManagedBlockParse::Missing;
    }

    if starts.len() != 1 || ends.len() != 1 {
        let s_lines: Vec<String> = starts.iter().map(|&i| spans[i].line_no.to_string()).collect();
        let e_lines: Vec<String> = ends.iter().map(|&i| spans[i].line_no.to_string()).collect();
        return ManagedBlockParse::Broken {
            reason: format!(
                "受管区块标记数量异常：START 出现 {} 次（行 {}），END 出现 {} 次（行 {}）",
                starts.len(),
                if s_lines.is_empty() { "无".to_string() } else { s_lines.join(", ") },
                ends.len(),
                if e_lines.is_empty() { "无".to_string() } else { e_lines.join(", ") }
            ),
        };
    }

    let s_idx = starts[0];
    let e_idx = ends[0];
    if e_idx <= s_idx {
        return ManagedBlockParse::Broken {
            reason: format!(
                "END 标记（第 {} 行）位于 START 标记（第 {} 行）之前",
                spans[e_idx].line_no, spans[s_idx].line_no
            ),
        };
    }

    let before = full_text[..spans[s_idx].byte_start].to_string();
    let inner = full_text[spans[s_idx].byte_end..spans[e_idx].byte_start].to_string();
    let after = full_text[spans[e_idx].byte_end..].to_string();

    ManagedBlockParse::Found {
        before,
        inner,
        after,
        start_line: spans[s_idx].line_no,
        end_line: spans[e_idx].line_no,
    }
}

pub fn render_block(
    canonical_text: &str,
    markers: &ManagedBlockMarkers,
    ending: LineEnding,
) -> String {
    let nl = line_ending_str(ending);
    let body_lf = normalize_for_compare(canonical_text);
    let body_formatted = match ending {
        LineEnding::Lf => body_lf,
        LineEnding::Crlf => body_lf.replace('\n', "\r\n"),
    };
    if body_formatted.is_empty() {
        format!("{}{}{}{}", markers.start_marker.trim(), nl, markers.end_marker.trim(), nl)
    } else {
        format!(
            "{}{}{}{}{}",
            markers.start_marker.trim(),
            nl,
            body_formatted,
            markers.end_marker.trim(),
            nl
        )
    }
}

/// Replace only the managed block region while keeping `before` and `after` verbatim.
pub fn replace_managed_block(
    full_text: &str,
    canonical_text: &str,
    markers: &ManagedBlockMarkers,
    ending: LineEnding,
) -> Result<String, AppError> {
    match parse_managed_block(full_text, markers) {
        ManagedBlockParse::Found {
            before,
            after,
            ..
        } => {
            let block = render_block(canonical_text, markers, ending);
            Ok(format!("{}{}{}", before, block, after))
        }
        ManagedBlockParse::Missing => Err(AppError::Validation(
            "目标文件尚未包含受管区块标记，已拒绝整文件覆盖；请先插入受管区块".to_string(),
        )),
        ManagedBlockParse::Broken { reason } => Err(AppError::Validation(reason)),
    }
}

/// Safely insert a new managed block at top or bottom of an unmarked file without losing existing text.
pub fn insert_managed_block(
    existing_text: &str,
    canonical_text: &str,
    markers: &ManagedBlockMarkers,
    position: InsertPosition,
    ending: LineEnding,
) -> Result<String, AppError> {
    match parse_managed_block(existing_text, markers) {
        ManagedBlockParse::Found { .. } => {
            return Err(AppError::Validation("目标文件已存在受管区块标记，无需重复插入".to_string()));
        }
        ManagedBlockParse::Broken { reason } => {
            return Err(AppError::Validation(format!(
                "目标文件存在损坏的标记（{}），请先手动修复",
                reason
            )));
        }
        ManagedBlockParse::Missing => {}
    }

    let nl = line_ending_str(ending);
    let block = render_block(canonical_text, markers, ending);
    if existing_text.trim().is_empty() {
        return Ok(block);
    }

    match position {
        InsertPosition::Top => Ok(format!("{}{}{}", block, nl, existing_text)),
        InsertPosition::Bottom => {
            let mut out = existing_text.to_string();
            if !to_lf(&out).ends_with('\n') {
                out.push_str(nl);
            }
            out.push_str(nl);
            out.push_str(&block);
            Ok(out)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_memory_outside_markers_byte_for_byte() {
        let markers = ManagedBlockMarkers::default();
        let original = "# User Memory\r\n\r\n- Likes Rust\r\n\r\n<!-- AGENT_RULES:START -->\r\nold rule\r\n<!-- AGENT_RULES:END -->\r\n\r\n## Notes\r\nKeep this exact footer.";
        let updated =
            replace_managed_block(original, "# New Rules\n- Clean", &markers, LineEnding::Crlf)
                .unwrap();

        assert!(updated.starts_with("# User Memory\r\n\r\n- Likes Rust\r\n\r\n"));
        assert!(updated.ends_with("\r\n## Notes\r\nKeep this exact footer."));
        assert!(updated.contains("<!-- AGENT_RULES:START -->\r\n# New Rules\r\n- Clean\r\n<!-- AGENT_RULES:END -->\r\n"));
    }

    #[test]
    fn ignores_markers_inside_fenced_code_blocks() {
        let markers = ManagedBlockMarkers::default();
        let content = concat!(
            "<!-- AGENT_RULES:START -->\n",
            "Example doc:\n",
            "```markdown\n",
            "<!-- AGENT_RULES:START -->\n",
            "<!-- AGENT_RULES:END -->\n",
            "```\n",
            "<!-- AGENT_RULES:END -->\n",
            "Outside memory\n"
        );
        match parse_managed_block(content, &markers) {
            ManagedBlockParse::Found {
                before,
                inner,
                after,
                start_line,
                end_line,
            } => {
                assert_eq!(before, "");
                assert!(inner.contains("```markdown"));
                assert_eq!(after, "Outside memory\n");
                assert_eq!(start_line, 1);
                assert_eq!(end_line, 7);
            }
            other => panic!("Expected Found, got {:?}", other),
        }
    }

    #[test]
    fn detects_missing_and_broken_markers_safely() {
        let markers = ManagedBlockMarkers::default();
        assert_eq!(
            parse_managed_block("# Plain memory\n- note\n", &markers),
            ManagedBlockParse::Missing
        );
        assert!(matches!(
            parse_managed_block("<!-- AGENT_RULES:START -->\nonly start", &markers),
            ManagedBlockParse::Broken { .. }
        ));
        assert!(matches!(
            parse_managed_block(
                "<!-- AGENT_RULES:END -->\n<!-- AGENT_RULES:START -->\n",
                &markers
            ),
            ManagedBlockParse::Broken { .. }
        ));
        assert!(matches!(
            parse_managed_block(
                "<!-- AGENT_RULES:START -->\na\n<!-- AGENT_RULES:END -->\n<!-- AGENT_RULES:START -->\nb\n<!-- AGENT_RULES:END -->\n",
                &markers
            ),
            ManagedBlockParse::Broken { .. }
        ));
    }

    #[test]
    fn inserts_block_at_top_and_bottom_without_losing_memory() {
        let markers = ManagedBlockMarkers::default();
        let existing = "## Dynamic Memory\n- Item 1\n";
        let top = insert_managed_block(
            existing,
            "# Global Rules",
            &markers,
            InsertPosition::Top,
            LineEnding::Lf,
        )
        .unwrap();
        assert!(top.starts_with("<!-- AGENT_RULES:START -->\n# Global Rules\n<!-- AGENT_RULES:END -->\n\n## Dynamic Memory\n- Item 1\n"));

        let bottom = insert_managed_block(
            existing,
            "# Global Rules",
            &markers,
            InsertPosition::Bottom,
            LineEnding::Lf,
        )
        .unwrap();
        assert!(bottom.starts_with("## Dynamic Memory\n- Item 1\n\n<!-- AGENT_RULES:START -->\n# Global Rules\n<!-- AGENT_RULES:END -->\n"));
    }
}
