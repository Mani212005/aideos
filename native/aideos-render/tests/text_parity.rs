//! File Description: Behavioural tests of the 2D text parity with Chrome: a caption word that springs out past its box is not clipped to the card's content box (the cut-off full stop), a caption phrase that wraps gets a card as wide as its widest row plus the fixed padding (the owner's caption-hug feedback on V10, replacing the earlier capped width), and text is drawn without hinting so a 45 px Geist capital is 32 px tall as it is in Chrome (hinting snaps it to 33).
//! Inputs and outputs: the fixture IR with its caption words, highlight colour and title text replaced -> rendered frames and the pixels measured in them.
//! Used by: `cargo test --manifest-path native/Cargo.toml`; added at the captain's request for the 2D text parity follow-up (aideos-native-2d-text-parity).

mod common;

use aideos_render::{Format, RenderedFrame, Renderer};
use aideos_render_ir::types::{CaptionWord, Node, RenderIr};
use common::pixel;

/// Replaces the fixture captions' words (text, first frame, last frame) and highlight colour.
fn with_caption_words(words: &[(&str, u32, u32)], highlight: &str) -> RenderIr {
    let mut ir = common::tiny_scene();
    for node in &mut ir.overlay {
        if let Node::Captions(captions) = node {
            let template = captions.words[0].clone();
            captions.words = words
                .iter()
                .map(|(text, from, to)| {
                    let mut w: CaptionWord = template.clone();
                    w.text = (*text).into();
                    w.start_frame.0 = *from;
                    w.end_frame.0 = *to;
                    w
                })
                .collect();
            captions.highlight_color = highlight.into();
        }
    }
    ir
}

/// Renders one frame of an IR in the fixture package.
fn render(ir: RenderIr, format: Format, frame: u32) -> RenderedFrame {
    Renderer::new(ir, &common::package_dir())
        .expect("the IR loads")
        .render_frame(format, frame)
        .expect("the frame renders")
}

/// The first and last x in row `y` whose red channel is at least 20: the card's white 12% border (red 22 to 28) against the dark frame and the card.
fn card_edges(frame: &RenderedFrame, y: u32) -> (u32, u32) {
    let lit = |x: u32| pixel(frame, x, y)[0] >= 20;
    let left = (0..frame.width)
        .find(|x| lit(*x))
        .expect("a card edge on the left");
    let right = (0..frame.width)
        .rev()
        .find(|x| lit(*x))
        .expect("a card edge on the right");
    (left, right)
}

/// A caption word that springs out of its box keeps its last glyph: nothing is clipped to the card's content box.
#[test]
fn a_sprung_caption_word_is_not_clipped_to_the_content_box() {
    // The last word is the active one at its first frame, where the spring scale is 1.12 about the word's centre, so its
    // full stop reaches past the 6 px word margin and the 28 px padding stays free for it. Red ink only comes from it.
    let frame = render(
        with_caption_words(&[("an", 0, 29), ("acknowledgment.", 30, 40)], "#FF0000"),
        Format::Reel,
        30,
    );
    let mid = (0.78 * 1920.0) as u32 + 50;
    let (_, card_right) = card_edges(&frame, mid);
    let content_right = card_right - 28;
    let ink_right = (mid - 40..mid + 40)
        .flat_map(|y| (0..frame.width).map(move |x| (x, y)))
        .filter(|(x, y)| {
            let p = pixel(&frame, *x, *y);
            p[0] >= 200 && p[1] <= 60 && p[2] <= 60
        })
        .map(|(x, _)| x)
        .max()
        .expect("the highlighted word is drawn");
    assert!(
        ink_right >= content_right + 2,
        "the last glyph ends at x={ink_right} but the content box ends at x={content_right}: it was clipped"
    );
}

/// A phrase that wraps onto two rows gets a card as wide as its widest balanced row plus the 29 px inset on each side (captain's V10 feedback: the box hugs the text).
#[test]
fn a_wrapped_caption_card_hugs_its_widest_row() {
    let words = [
        ("Authentication", 0, 8),
        ("acknowledgment", 9, 16),
        ("internationalization", 17, 24),
        ("receipts.", 25, 32),
    ];
    let frame = render(with_caption_words(&words, "#FF0000"), Format::Reel, 28);
    let mid = (0.78 * 1920.0) as u32 + 82;
    let (left, right) = card_edges(&frame, mid);
    let width = right - left + 1;
    // The widest balanced row of these four words is 617 px with its 12 px word margins and active-word gap reservation;
    // with the 58 px of padding and border the card is 675 px, well under the 775.0 px cap (0.92 of the 0.78 reel safe-zone width) it used to keep.
    assert!(
        (674..=676).contains(&width),
        "the wrapped card is {width} px wide, expected its widest row plus padding (675)"
    );
}

/// Text is drawn unhinted: a 45 px Geist capital H is 32 rows tall (cap height 0.71 em), not the 33 that slight hinting snaps it to.
#[test]
fn text_is_drawn_without_hinting() {
    let mut ir = common::tiny_scene();
    for node in &mut ir.overlay {
        let Node::Group(group) = node else { continue };
        for child in &mut group.children {
            if let Node::Text(text) = child {
                text.text = "H".into();
                text.placement
                    .long
                    .as_mut()
                    .expect("a long placement")
                    .font_size = 45.0;
            }
        }
    }
    let frame = render(ir, Format::Long, 30);
    // The first lit column of the title's left stem.
    let rows = |x: u32| {
        (0..frame.height)
            .filter(|y| pixel(&frame, x, *y)[0] >= 128 && *y > 150 && *y < 330)
            .count()
    };
    let stem_x = (160..260)
        .find(|x| rows(*x) > 20)
        .expect("the H stem is drawn");
    assert_eq!(
        rows(stem_x + 2),
        32,
        "the capital H stem is {} rows tall",
        rows(stem_x + 2)
    );
}

/// Builds an IR with custom caption words, font size, fit_words, optional fixed card width, and colours.
fn caption_case_ir(
    words: &[(&str, u32, u32)],
    font_size: f64,
    fit_words: bool,
    fixed_w: Option<f64>,
    color: &str,
    highlight: &str,
) -> RenderIr {
    let mut ir = with_caption_words(words, highlight);
    for node in &mut ir.overlay {
        if let Node::Captions(captions) = node {
            captions.fit_words = fit_words;
            captions.color = color.into();
            if let Some(p) = captions.placement.long.as_mut() {
                p.font_size = font_size;
                for span in &mut p.spans {
                    span.w = fixed_w;
                }
            }
            if let Some(p) = captions.placement.reel.as_mut() {
                p.font_size = font_size;
                for span in &mut p.spans {
                    span.w = fixed_w;
                }
            }
        }
    }
    ir
}

/// Measures the horizontal pixel gap between the active (red) word's glyphs and its left/right (green) neighbour glyphs on the same row.
fn active_neighbour_pixel_gaps(
    frame: &RenderedFrame,
    row_top: u32,
    row_bottom: u32,
    active_box: (f32, f32, f32, f32),
    left_box: Option<(f32, f32, f32, f32)>,
    right_box: Option<(f32, f32, f32, f32)>,
) -> (Option<i32>, Option<i32>) {
    let y0 = row_top.saturating_sub(10);
    let y1 = (row_bottom + 10).min(frame.height);
    let is_red = |x: u32, y: u32| {
        let p = pixel(frame, x, y);
        p[0] >= 180 && p[1] <= 70 && p[2] <= 70
    };
    let is_green = |x: u32, y: u32| {
        let p = pixel(frame, x, y);
        p[1] >= 70 && p[0] <= 70 && p[2] <= 70
    };
    let red_cols: Vec<u32> = (0..frame.width)
        .filter(|&x| (y0..y1).any(|y| is_red(x, y)))
        .collect();
    let red_min = *red_cols.first().expect("active red glyphs drawn");
    let red_max = *red_cols.last().expect("active red glyphs drawn");

    let left_gap = left_box.map(|(lx0, _, lx1, _)| {
        let x0 = (lx0 as u32).saturating_sub(8);
        let x1 = ((lx1 as u32) + 8).min(frame.width);
        let g_max = (x0..x1)
            .filter(|&x| (y0..y1).any(|y| is_green(x, y)))
            .max()
            .expect("left neighbour green glyphs drawn");
        red_min as i32 - g_max as i32 - 1
    });
    let right_gap = right_box.map(|(rx0, _, rx1, _)| {
        let x0 = (rx0 as u32).saturating_sub(8);
        let x1 = ((rx1 as u32) + 8).min(frame.width);
        let g_min = (x0..x1)
            .filter(|&x| (y0..y1).any(|y| is_green(x, y)))
            .min()
            .expect("right neighbour green glyphs drawn");
        g_min as i32 - red_max as i32 - 1
    });
    let _ = active_box;
    (left_gap, right_gap)
}

/// The active caption word never eats into its neighbours' gap or clips the card edge, and the line never jumps or rewraps while words change.
#[test]
fn active_caption_word_keeps_full_gap_to_neighbours_and_stays_still() {
    use aideos_render::eval::captions::WORD_MARGIN_X;

    type WordSpec<'a> = (&'a str, u32, u32);
    type RectBox = (f32, f32, f32, f32);
    type CardSnapshot = (f32, f32, f32, f32, Vec<(RectBox, String)>);
    struct PixelCase<'a> {
        name: &'a str,
        words: &'a [WordSpec<'a>],
        active_idx: usize,
        active_frame: u32,
        format: Format,
        font_size: f64,
        fit_words: bool,
    }

    let phrases: &[(&str, &[WordSpec<'_>])] = &[
        (
            "10 kilometres wrong",
            &[("10", 5, 14), ("kilometres", 15, 24), ("wrong", 25, 34)],
        ),
        ("out messages.", &[("out", 5, 14), ("messages.", 15, 24)]),
        (
            "internationalization helps everyone",
            &[
                ("internationalization", 5, 14),
                ("helps", 15, 24),
                ("everyone", 25, 34),
            ],
        ),
        (
            "Authentication acknowledgment internationalization receipts.",
            &[
                ("Authentication", 5, 12),
                ("acknowledgment", 13, 20),
                ("internationalization", 21, 28),
                ("receipts.", 29, 36),
            ],
        ),
    ];

    let configs: &[(&str, Format, f64, bool, Option<f64>)] = &[
        ("long-small", Format::Long, 36.0, true, None),
        ("long-usual", Format::Long, 45.0, false, None),
        ("long-large", Format::Long, 65.0, true, None),
        ("long-fixed", Format::Long, 45.0, false, Some(0.55)),
        ("long-large-fixed", Format::Long, 65.0, true, Some(0.60)),
        ("reel-small", Format::Reel, 36.0, true, None),
        ("reel-usual", Format::Reel, 45.0, false, None),
        ("reel-large", Format::Reel, 65.0, true, None),
        ("reel-fixed", Format::Reel, 45.0, false, Some(0.68)),
    ];

    let min_gap = WORD_MARGIN_X - 0.05;
    let peak_scale = 1.12_f64;

    for &(label, words) in phrases {
        for &(cfg_name, format, font_size, fit_words, fixed_w) in configs {
            let ir = caption_case_ir(words, font_size, fit_words, fixed_w, "#00FF00", "#FF0000");
            let renderer = Renderer::new(ir, &common::package_dir()).expect("IR loads");

            // Check every word at its peak spring frame (start_frame).
            let mut phrase_layouts: std::collections::BTreeMap<String, CardSnapshot> =
                std::collections::BTreeMap::new();

            for &(word_text, start_f, _) in words {
                let cards = renderer
                    .caption_cards(format, start_f)
                    .expect("cards compute");
                assert_eq!(
                    cards.len(),
                    1,
                    "{label}/{cfg_name} frame {start_f}: expected 1 card"
                );
                let card = &cards[0];

                // 1. Line must never jump or rewrap while active word moves through the phrase.
                let snapshot: CardSnapshot = (
                    card.left,
                    card.top,
                    card.right,
                    card.bottom,
                    card.words.clone(),
                );
                if let Some(prev) = phrase_layouts.get(&card.text) {
                    assert_eq!(
                        prev, &snapshot,
                        "{label}/{cfg_name}: card or word boxes jumped on frame {start_f} ({word_text})"
                    );
                } else {
                    phrase_layouts.insert(card.text.clone(), snapshot);
                }

                // 2. Geometry: every word scaled to peak 1.12x keeps >= WORD_MARGIN_X gap to same-row neighbours and stays inside the card.
                for i in 0..card.words.len() {
                    let ((l, t, r, _b), ref text) = card.words[i];
                    let w = f64::from(r - l);
                    let expand = w * (peak_scale - 1.0) / 2.0;
                    let scaled_l = f64::from(l) - expand;
                    let scaled_r = f64::from(r) + expand;
                    assert!(
                        scaled_l >= f64::from(card.left) + 2.0
                            && scaled_r <= f64::from(card.right) - 2.0,
                        "{label}/{cfg_name}: active {text:?} scaled [{scaled_l:.1}, {scaled_r:.1}] escapes card [{:.1}, {:.1}]",
                        card.left,
                        card.right,
                    );
                    if i > 0 {
                        let ((pl, pt, pr, _), ref prev_text) = card.words[i - 1];
                        if (pt - t).abs() < 1.0 {
                            let gap = scaled_l - f64::from(pr);
                            assert!(
                                gap >= min_gap,
                                "{label}/{cfg_name}: active {text:?} leaves only {gap:.2} px gap to left neighbour {prev_text:?} (need >= {WORD_MARGIN_X})"
                            );
                            let _ = pl;
                        }
                    }
                    if i + 1 < card.words.len() {
                        let ((nl, nt, _nr, _), ref next_text) = card.words[i + 1];
                        if (nt - t).abs() < 1.0 {
                            let gap = f64::from(nl) - scaled_r;
                            assert!(
                                gap >= min_gap,
                                "{label}/{cfg_name}: active {text:?} leaves only {gap:.2} px gap to right neighbour {next_text:?} (need >= {WORD_MARGIN_X})"
                            );
                        }
                    }
                }
            }
        }
    }

    // 3. Pixel-level verification on the exact reported phrases at peak spring frame.
    let pixel_cases = [
        PixelCase {
            name: "10-kilometres-wrong-long-usual",
            words: &[("10", 5, 14), ("kilometres", 15, 24), ("wrong", 25, 34)],
            active_idx: 1,
            active_frame: 15,
            format: Format::Long,
            font_size: 45.0,
            fit_words: false,
        },
        PixelCase {
            name: "10-kilometres-wrong-long-large",
            words: &[("10", 5, 14), ("kilometres", 15, 24), ("wrong", 25, 34)],
            active_idx: 1,
            active_frame: 15,
            format: Format::Long,
            font_size: 65.0,
            fit_words: true,
        },
        PixelCase {
            name: "out-messages-long-usual",
            words: &[("out", 5, 14), ("messages.", 15, 24)],
            active_idx: 1,
            active_frame: 15,
            format: Format::Long,
            font_size: 45.0,
            fit_words: false,
        },
        PixelCase {
            name: "10-kilometres-wrong-reel-usual",
            words: &[("10", 5, 14), ("kilometres", 15, 24), ("wrong", 25, 34)],
            active_idx: 1,
            active_frame: 15,
            format: Format::Reel,
            font_size: 45.0,
            fit_words: false,
        },
    ];

    for case in &pixel_cases {
        let ir = caption_case_ir(
            case.words,
            case.font_size,
            case.fit_words,
            None,
            "#00FF00",
            "#FF0000",
        );
        let renderer = Renderer::new(ir, &common::package_dir()).expect("IR loads");
        let cards = renderer
            .caption_cards(case.format, case.active_frame)
            .expect("cards");
        let card = &cards[0];
        let frame = renderer
            .render_frame(case.format, case.active_frame)
            .expect("frame renders");
        let active_box = card.words[case.active_idx].0;
        let left_box = (case.active_idx > 0
            && (card.words[case.active_idx - 1].0 .1 - active_box.1).abs() < 1.0)
            .then(|| card.words[case.active_idx - 1].0);
        let right_box = (case.active_idx + 1 < card.words.len()
            && (card.words[case.active_idx + 1].0 .1 - active_box.1).abs() < 1.0)
            .then(|| card.words[case.active_idx + 1].0);
        let (left_gap, right_gap) = active_neighbour_pixel_gaps(
            &frame,
            active_box.1 as u32,
            active_box.3 as u32,
            active_box,
            left_box,
            right_box,
        );
        if let Some(g) = left_gap {
            assert!(
                g >= 11,
                "{}: rendered left pixel gap is {g} px (expected >= 11 px)",
                case.name
            );
        }
        if let Some(g) = right_gap {
            assert!(
                g >= 11,
                "{}: rendered right pixel gap is {g} px (expected >= 11 px)",
                case.name
            );
        }
    }
}
