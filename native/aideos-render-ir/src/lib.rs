//! File Description: Loader and validator for the Render IR (`aideos.render/1` through `aideos.render/15`): parses a JSON document, refuses an unknown version, checks it against that version's committed JSON Schema, deserializes it into typed structs and runs the cross-reference rules; also decodes the `/2` binary mesh file. The TypeScript twins are backend/renderIr/validate.ts and backend/renderIr/mesh.ts.
//! Inputs and outputs: a JSON file or string -> a `RenderIr`, or a `LoadError` (not JSON, unsupported version, invalid document with every issue, or an I/O error); mesh file bytes and their declared asset -> mesh parts or a `MeshError`.
//! Used by: the native renderer crates and native/aideos-render-ir/tests/*.rs.

mod load;
pub mod mesh;
mod semantic;
pub mod types;

pub use load::{load_from_path, load_from_str, Issue, LoadError};
pub use semantic::is_safe_relative_path;
pub use types::RenderIr;

// Each release supplies its public constant, exact wire name and embedded schema together.
// The error message is also a string literal, so callers still get the same static string.
macro_rules! render_versions {
    ($($name:ident = $number:literal),+ $(,)?) => {
        $(
            #[doc = concat!("Render document version ", $number, ".")]
            pub const $name: &str = concat!("aideos.render/", $number);
        )+
        const SCHEMAS: &[(&str, &str)] = &[
            $(($name, include_str!(concat!("../schema/aideos.render.", $number, ".schema.json")))),+
        ];
        /// All accepted wire names, in release order.
        pub const SUPPORTED: &str = render_versions!(@names $($number),+);
    };
    (@names $first:literal $(, $rest:literal)*) => {
        concat!("aideos.render/", $first $(, ", aideos.render/", $rest)*)
    };
}

render_versions! {
    VERSION = 1,         // SVG scenes
    VERSION_2 = 2,       // Three stage and mesh assets
    VERSION_3 = 3,       // Pinned pictures
    VERSION_4 = 4,       // Glyph tracks and shutter sampling
    VERSION_5 = 5,       // SVG colour tracks and dash offsets
    VERSION_EFFECTS = 6, // Transitions and particles
    VERSION_7 = 7,       // Underlay
    VERSION_8 = 8,       // Overlay SVGs
    VERSION_9 = 9,       // Footage and text shadows
    VERSION_10 = 10,     // SVG projection
    VERSION_11 = 11,     // Overlay images
    VERSION_12 = 12,     // Group clips
    VERSION_13 = 13,     // Lit Three stage
    VERSION_14 = 14,     // Per-cut camera movements
    VERSION_15 = 15,     // Narrowed writer schema
}
