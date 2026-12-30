//! File Description: Kinetic caption evaluation, ported from src/dl/captionPhrases.ts and src/dl/KineticSubtitles.tsx: splits the spoken words into phrases of at most seven words (breaking on punctuation, pauses and, for a fixed-width card, the two-row limit), fixes each phrase's placement at its first word, and at a frame resolves the visible phrase, its fade, and each word's role and spring scale. Text width comes from a caller-supplied measure function, so this module stays free of Skia.
//! Inputs and outputs: caption words, placement spans, fps, frame width and a word measure -> phrases; phrases and a frame -> `CaptionFrame`.
//! Used by: crate::raster::captions (layout and drawing) and tests/evaluator.rs.

use aideos_render_ir::types::{CaptionSpan, CaptionWord};

use super::spring::spring;
use super::Format;

/// Width of a widescreen caption card with no owner-chosen width, as a fraction of the frame (captionPlacement.ts).
pub const DEFAULT_CARD_WIDTH: f64 = 0.86;
/// Width of a 9:16 reel caption card inside the platform safe zone (`REEL_CAPTION_SAFE_ZONE.width` in fullScreenHeroLayout.ts).
pub const REEL_SAFE_CARD_WIDTH: f64 = 0.78;
/// Horizontal margin of one word span (6 px each side), the minimum gap kept between adjacent words.
pub const WORD_MARGIN_X: f64 = 12.0;
/// Horizontal padding inside the caption card on each side (`CAPTION_PAD_X`).
pub const CARD_PAD_X: f64 = 28.0;
/// The card's horizontal padding and border, subtracted from its width to get the text width.
pub const CARD_INNER_INSET: f64 = 2.0 * CARD_PAD_X + 2.0;
/// Peak scale of the active spoken word when its spring starts (frame 0 of the word).
pub const ACTIVE_WORD_SCALE: f64 = 1.12;

/// Half the extra width a word gains on each side when scaled to `ACTIVE_WORD_SCALE` about its centre.
pub fn active_word_expand(word_width: f64) -> f64 {
    word_width * (ACTIVE_WORD_SCALE - 1.0) / 2.0
}

/// Horizontal margin reserved outside the first or last word of a row: half the normal word gap,
/// plus any peak active expansion beyond the card's horizontal padding (`CARD_PAD_X`).
pub fn row_edge_margin(word_width: f64) -> f64 {
    WORD_MARGIN_X / 2.0 + (active_word_expand(word_width) - CARD_PAD_X).max(0.0)
}

/// Static gap between two adjacent words on the same row so whichever word is active at peak scale
/// (at most one word in a phrase is active at any frame), the painted gap stays at least `WORD_MARGIN_X`.
pub fn word_gap(left_width: f64, right_width: f64) -> f64 {
    WORD_MARGIN_X + active_word_expand(left_width).max(active_word_expand(right_width))
}

/// The widest unscaled single word that still fits inside `inner_width` with its outer margins
/// (including any peak active expansion beyond `CARD_PAD_X`).
pub fn max_word_width(inner_width: f64) -> f64 {
    let base = inner_width - WORD_MARGIN_X;
    let scaled = (inner_width + 2.0 * CARD_PAD_X - WORD_MARGIN_X) / ACTIVE_WORD_SCALE;
    base.min(scaled).max(0.0)
}

/// Total content width of one caption row of unscaled word widths, reserving active-word expansion.
pub fn row_width(widths: &[f64]) -> f64 {
    let Some((&first, rest)) = widths.split_first() else {
        return 0.0;
    };
    let mut total = row_edge_margin(first) + first;
    let mut prev = first;
    for &w in rest {
        total += word_gap(prev, w) + w;
        prev = w;
    }
    total + row_edge_margin(prev)
}

/// Indices that start a new row when words of unscaled widths `widths` are laid greedily into `inner` pixels:
/// a row breaks before the word that would overflow `inner`, unless the row is still empty.
pub fn greedy_row_breaks(widths: &[f64], inner: f64) -> Vec<usize> {
    let mut breaks = Vec::new();
    let mut row_start = 0;
    for i in 1..widths.len() {
        if row_width(&widths[row_start..=i]) > inner {
            breaks.push(i);
            row_start = i;
        }
    }
    breaks
}

/// The card a placement span asks for: its width in pixels, whether that width is fixed, and the width text may use.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CardWidth {
    pub width: f64,
    pub fixed: bool,
    pub inner_width: f64,
}

/// Resolves a span's card width in a frame of the given width and format (`resolveCaptionCardWidth`).
pub fn card_width(span: &CaptionSpan, frame_width: f64, format: Format) -> CardWidth {
    let default_ratio = match format {
        Format::Long => DEFAULT_CARD_WIDTH,
        Format::Reel => REEL_SAFE_CARD_WIDTH,
    };
    let width = span.w.unwrap_or(default_ratio) * frame_width;
    let fixed = span.w.is_some();
    CardWidth {
        width,
        fixed,
        inner_width: (if fixed { width } else { width * 0.92 }) - CARD_INNER_INSET,
    }
}

/// The placement span in force at a frame: the last one starting at or before it, else the first.
pub fn span_at(spans: &[CaptionSpan], frame: u32) -> usize {
    spans
        .iter()
        .rposition(|s| s.from_frame.0 <= frame)
        .unwrap_or(0)
}

/// How one word fits a row: its clamped unscaled width, and a maximum width when it has to wrap inside the row.
fn fit_word(text: &str, inner: f64, measure: &dyn Fn(&str) -> f64) -> (f64, Option<f64>) {
    let max_w = max_word_width(inner);
    let measured = measure(text);
    if measured <= max_w {
        (measured, None)
    } else {
        (max_w, Some(max_w))
    }
}

/// Word indices (within `words`) that start a new row when the words are laid greedily into `inner` pixels.
pub fn word_rows(words: &[CaptionWord], inner: f64, measure: &dyn Fn(&str) -> f64) -> Vec<usize> {
    let widths: Vec<f64> = words
        .iter()
        .map(|word| fit_word(&word.text, inner, measure).0)
        .collect();
    greedy_row_breaks(&widths, inner)
}

/// Indices that start a new row when items of these sizes are laid greedily into `inner` pixels: a row breaks before the
/// item that would overflow it, unless the row is still empty.
pub fn greedy_breaks(sizes: impl IntoIterator<Item = f64>, inner: f64) -> Vec<usize> {
    let mut breaks = Vec::new();
    let mut used = 0.0;
    for (i, size) in sizes.into_iter().enumerate() {
        if used > 0.0 && used + size > inner {
            breaks.push(i);
            used = 0.0;
        }
        used += size;
    }
    breaks
}

/// One displayed phrase of the captions.
#[derive(Debug, Clone, PartialEq)]
pub struct Phrase {
    /// Index of the phrase's first and last word in the caption node's words.
    pub start_index: usize,
    pub end_index: usize,
    /// First and last frame the phrase is shown (inclusive).
    pub start_frame: u32,
    pub end_frame: u32,
    /// The placement span fixed at the phrase's first word.
    pub span_index: usize,
    /// Word indices relative to the phrase that start a second row; only for a fixed-width card.
    pub line_breaks: Vec<usize>,
}

/// Splits caption words into phrases exactly as `buildCaptionPhrases` does.
/// A phrase's end is trimmed to the next phrase's start when fitting words or when either card has an owner-chosen width.
pub fn build_phrases(
    words: &[CaptionWord],
    spans: &[CaptionSpan],
    fps: u32,
    frame_width: f64,
    format: Format,
    fit_words: bool,
    measure: &dyn Fn(&str) -> f64,
) -> Vec<Phrase> {
    let fps_f = f64::from(fps);
    let mut phrases: Vec<Phrase> = Vec::new();
    let mut start = 0;
    while start < words.len() {
        let span_index = span_at(spans, words[start].start_frame.0);
        let card = card_width(&spans[span_index], frame_width, format);
        let enforce_two_lines = fit_words || card.fixed || format == Format::Reel;
        let inner = card.inner_width;
        let mut end = start;
        while end + 1 < words.len() && end - start < 6 {
            let word = &words[end];
            let next = &words[end + 1];
            if (fit_words || card.fixed)
                && (fit_word(&word.text, inner, measure).1.is_some()
                    || fit_word(&next.text, inner, measure).1.is_some())
            {
                break;
            }
            let ends_clause = word.text.ends_with(['.', ',', '!', '?', ';', ':']);
            let pause = f64::from(next.start_frame.0) - f64::from(word.end_frame.0) > fps_f * 0.4;
            if ends_clause || pause {
                break;
            }
            // More than one row break would need a third row.
            if enforce_two_lines && word_rows(&words[start..end + 2], inner, measure).len() > 1 {
                break;
            }
            end += 1;
        }
        let chunk = &words[start..=end];
        phrases.push(Phrase {
            start_index: start,
            end_index: end,
            start_frame: chunk[0].start_frame.0,
            end_frame: chunk[chunk.len() - 1].end_frame.0 + (fps_f * 0.25).round() as u32,
            span_index,
            line_breaks: if card.fixed {
                word_rows(chunk, inner, measure)
            } else {
                Vec::new()
            },
        });
        start = end + 1;
    }
    for i in 0..phrases.len().saturating_sub(1) {
        let owner_chosen = spans[phrases[i].span_index].w.is_some()
            || spans[phrases[i + 1].span_index].w.is_some();
        if fit_words || owner_chosen {
            let next_start = phrases[i + 1].start_frame.saturating_sub(1);
            phrases[i].end_frame = phrases[i].end_frame.min(next_start);
        }
    }
    phrases
}

/// How a word is drawn at a frame.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WordRole {
    /// Being spoken: the highlight colour, a glow, and the spring settle.
    Active,
    /// Already spoken: the primary colour.
    Past,
    /// Not yet spoken: dimmed.
    Future,
}

/// One word of the visible phrase at a frame.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WordFrame {
    pub index: usize,
    pub role: WordRole,
    /// 1.12 when the word becomes active, springing back to 1.
    pub scale: f64,
}

/// The captions at one frame: which phrase shows, how faded it is and how each of its words is drawn.
#[derive(Debug, Clone, PartialEq)]
pub struct CaptionFrame {
    pub phrase_index: usize,
    pub opacity: f64,
    pub words: Vec<WordFrame>,
}

/// Linear ramp of `frame` from `a` to `b`, clamped to [0, 1].
fn ramp(frame: f64, a: f64, b: f64) -> f64 {
    if b <= a {
        return if frame >= b { 1.0 } else { 0.0 };
    }
    ((frame - a) / (b - a)).clamp(0.0, 1.0)
}

/// Resolves the visible phrase and its words at a frame, or None between phrases.
pub fn caption_frame(
    words: &[CaptionWord],
    phrases: &[Phrase],
    fps: u32,
    frame: u32,
) -> Option<CaptionFrame> {
    let phrase_index = phrases
        .iter()
        .position(|p| frame >= p.start_frame && frame <= p.end_frame)?;
    let phrase = &phrases[phrase_index];
    let mut active = words
        .iter()
        .position(|w| frame >= w.start_frame.0 && frame <= w.end_frame.0);
    if active.is_none() {
        // Between words inside the phrase, the word spoken last stays highlighted.
        active = (phrase.start_index..=phrase.end_index)
            .rev()
            .find(|&i| frame >= words[i].start_frame.0);
    }
    let fps_f = f64::from(fps);
    let fade = 0.133 * fps_f;
    let f = f64::from(frame);
    let (start, end) = (f64::from(phrase.start_frame), f64::from(phrase.end_frame));
    let opacity = ramp(f, start, start + fade) * (1.0 - ramp(f, end - fade, end));
    let words_out = (phrase.start_index..=phrase.end_index)
        .map(|index| {
            let role = match active {
                Some(a) if a == index => WordRole::Active,
                Some(a) if index < a => WordRole::Past,
                _ => WordRole::Future,
            };
            let scale = if role == WordRole::Active {
                let s = spring(
                    f64::from(frame.saturating_sub(words[index].start_frame.0)),
                    fps_f,
                    14.0,
                    260.0,
                );
                ACTIVE_WORD_SCALE + (1.0 - ACTIVE_WORD_SCALE) * s
            } else {
                1.0
            };
            WordFrame { index, role, scale }
        })
        .collect();
    Some(CaptionFrame {
        phrase_index,
        opacity,
        words: words_out,
    })
}
