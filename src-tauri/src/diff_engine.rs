use crate::models::{DiffRow, DiffRowKind, InlineSegment};
use similar::{ChangeTag, TextDiff};

pub struct ComputedDiff {
    pub rows: Vec<DiffRow>,
    pub hunk_indices: Vec<usize>,
    pub added_lines: usize,
    pub removed_lines: usize,
}

fn strip_line_nl(s: &str) -> String {
    s.strip_suffix("\r\n")
        .or_else(|| s.strip_suffix('\n'))
        .unwrap_or(s)
        .to_string()
}

fn build_inline_pair(left_line: &str, right_line: &str) -> (Vec<InlineSegment>, Vec<InlineSegment>) {
    let diff = TextDiff::from_words(left_line, right_line);
    let mut left_segs: Vec<InlineSegment> = Vec::new();
    let mut right_segs: Vec<InlineSegment> = Vec::new();

    for change in diff.iter_all_changes() {
        let text = change.value().to_string();
        if text.is_empty() {
            continue;
        }
        match change.tag() {
            ChangeTag::Equal => {
                push_segment(&mut left_segs, text.clone(), false);
                push_segment(&mut right_segs, text, false);
            }
            ChangeTag::Delete => {
                push_segment(&mut left_segs, text, true);
            }
            ChangeTag::Insert => {
                push_segment(&mut right_segs, text, true);
            }
        }
    }

    (left_segs, right_segs)
}

fn push_segment(segs: &mut Vec<InlineSegment>, text: String, emphasized: bool) {
    if let Some(last) = segs.last_mut() {
        if last.emphasized == emphasized {
            last.text.push_str(&text);
            return;
        }
    }
    segs.push(InlineSegment { text, emphasized });
}

fn flush_pending(
    pending_del: &mut Vec<(usize, String)>,
    pending_ins: &mut Vec<(usize, String)>,
    rows: &mut Vec<DiffRow>,
) {
    if pending_del.is_empty() && pending_ins.is_empty() {
        return;
    }

    let paired = pending_del.len().min(pending_ins.len());
    for i in 0..paired {
        let (lno, ref ltxt) = pending_del[i];
        let (rno, ref rtxt) = pending_ins[i];
        let (lsegs, rsegs) = build_inline_pair(ltxt, rtxt);
        rows.push(DiffRow {
            kind: DiffRowKind::Modify,
            left_line: Some(lno),
            right_line: Some(rno),
            left_segments: lsegs,
            right_segments: rsegs,
        });
    }

    for (lno, ltxt) in pending_del.drain(paired..) {
        rows.push(DiffRow {
            kind: DiffRowKind::Delete,
            left_line: Some(lno),
            right_line: None,
            left_segments: vec![InlineSegment {
                text: ltxt,
                emphasized: false,
            }],
            right_segments: Vec::new(),
        });
    }

    for (rno, rtxt) in pending_ins.drain(paired..) {
        rows.push(DiffRow {
            kind: DiffRowKind::Insert,
            left_line: None,
            right_line: Some(rno),
            left_segments: Vec::new(),
            right_segments: vec![InlineSegment {
                text: rtxt,
                emphasized: false,
            }],
        });
    }

    pending_del.clear();
    pending_ins.clear();
}

/// Compute aligned Side-by-Side / Unified diff rows with inline word highlights and hunk indices.
pub fn compute_diff(left: &str, right: &str) -> ComputedDiff {
    let diff = TextDiff::from_lines(left, right);
    let mut rows: Vec<DiffRow> = Vec::new();
    let mut pending_del: Vec<(usize, String)> = Vec::new();
    let mut pending_ins: Vec<(usize, String)> = Vec::new();
    let mut added_lines = 0usize;
    let mut removed_lines = 0usize;

    let mut left_no = 1usize;
    let mut right_no = 1usize;

    for change in diff.iter_all_changes() {
        let line = strip_line_nl(change.value());
        match change.tag() {
            ChangeTag::Equal => {
                flush_pending(&mut pending_del, &mut pending_ins, &mut rows);
                rows.push(DiffRow {
                    kind: DiffRowKind::Equal,
                    left_line: Some(left_no),
                    right_line: Some(right_no),
                    left_segments: vec![InlineSegment {
                        text: line.clone(),
                        emphasized: false,
                    }],
                    right_segments: vec![InlineSegment {
                        text: line,
                        emphasized: false,
                    }],
                });
                left_no += 1;
                right_no += 1;
            }
            ChangeTag::Delete => {
                pending_del.push((left_no, line));
                removed_lines += 1;
                left_no += 1;
            }
            ChangeTag::Insert => {
                pending_ins.push((right_no, line));
                added_lines += 1;
                right_no += 1;
            }
        }
    }
    flush_pending(&mut pending_del, &mut pending_ins, &mut rows);

    let mut hunk_indices = Vec::new();
    let mut in_hunk = false;
    for (idx, row) in rows.iter().enumerate() {
        let is_change = row.kind != DiffRowKind::Equal;
        if is_change && !in_hunk {
            hunk_indices.push(idx);
            in_hunk = true;
        } else if !is_change {
            in_hunk = false;
        }
    }

    ComputedDiff {
        rows,
        hunk_indices,
        added_lines,
        removed_lines,
    }
}

/// Lightweight line-change counters for dashboard status scanning.
pub fn count_diff_lines(left: &str, right: &str) -> (usize, usize) {
    if left == right {
        return (0, 0);
    }
    let diff = TextDiff::from_lines(left, right);
    let mut added = 0usize;
    let mut removed = 0usize;
    for change in diff.iter_all_changes() {
        match change.tag() {
            ChangeTag::Insert => added += 1,
            ChangeTag::Delete => removed += 1,
            ChangeTag::Equal => {}
        }
    }
    (added, removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairs_modifications_with_inline_highlights_and_tracks_hunks() {
        let left = "line 1\nold value here\nline 3\nline 4\n";
        let right = "line 1\nnew value here\nline 3\nline 4\nextra line\n";
        let res = compute_diff(left, right);
        assert_eq!(res.added_lines, 2);
        assert_eq!(res.removed_lines, 1);
        assert_eq!(res.hunk_indices, vec![1, 4]);
        assert_eq!(res.rows[1].kind, DiffRowKind::Modify);
        assert!(res.rows[1].left_segments.iter().any(|s| s.emphasized && s.text == "old"));
        assert!(res.rows[1].right_segments.iter().any(|s| s.emphasized && s.text == "new"));
        assert_eq!(res.rows[4].kind, DiffRowKind::Insert);
    }
}
