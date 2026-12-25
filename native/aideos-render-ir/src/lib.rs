//! File Description: Loader and validator for the Render IR (`aideos.render/1`, its superset `aideos.render/2` and its supersets through `aideos.render/13`): parses a JSON document, refuses an unknown version, checks it against that version's committed JSON Schema, deserializes it into typed structs and runs the cross-reference rules; also decodes the `/2` binary mesh file. The TypeScript twins are backend/renderIr/validate.ts and backend/renderIr/mesh.ts.
//! Inputs and outputs: a JSON file or string -> a `RenderIr`, or a `LoadError` (not JSON, unsupported version, invalid document with every issue, or an I/O error); mesh file bytes and their declared asset -> mesh parts or a `MeshError`.
//! Used by: the native renderer crates and native/aideos-render-ir/tests/*.rs.

mod load;
pub mod mesh;
mod semantic;
pub mod types;

pub use load::{load_from_path, load_from_str, Issue, LoadError, SCHEMA_JSON, SCHEMA_V2_JSON, SCHEMA_V3_JSON, SCHEMA_V4_JSON, SCHEMA_V5_JSON, SCHEMA_EFFECTS_JSON, SCHEMA_V7_JSON, SCHEMA_V8_JSON, SCHEMA_V9_JSON, SCHEMA_V10_JSON, SCHEMA_V11_JSON, SCHEMA_V12_JSON, SCHEMA_V13_JSON};
pub use semantic::is_safe_relative_path;
pub use types::RenderIr;

/// The first document version: SVG scene films.
pub const VERSION: &str = "aideos.render/1";
/// The second version, a strict superset of the first: adds the stage3d node and the mesh asset.
pub const VERSION_2: &str = "aideos.render/2";
/// The third version, a strict superset of the second: adds the image stage node (a pinned picture).
pub const VERSION_3: &str = "aideos.render/3";
/// The fourth version adds optional glyph tracks and 2D shutter sampling.
pub const VERSION_4: &str = "aideos.render/4";
/// The fifth version, a strict superset of the fourth: adds colour tracks and the dash offset element track on svg nodes.
pub const VERSION_5: &str = "aideos.render/5";
/// Native transition and particle effects version.
pub const VERSION_EFFECTS: &str = "aideos.render/6";
/// The seventh version, a strict superset of the sixth: adds the `underlay`, frame-space nodes drawn under the stage.
pub const VERSION_7: &str = "aideos.render/7";
/// The eighth version, a strict superset of the seventh: the overlay may also hold svg nodes (a device drawn in a card).
pub const VERSION_8: &str = "aideos.render/8";
/// The ninth version, a strict superset of the eighth: footage (the pinned video asset and the video node, drawn in frame space) and the text shadow.
pub const VERSION_9: &str = "aideos.render/9";
/// The tenth version, a strict superset of the ninth: the optional 3D projection of a stage svg node (the node-graph camera angles).
pub const VERSION_10: &str = "aideos.render/10";
/// The eleventh version, a strict superset of the tenth: the overlay may also hold image nodes, drawn in frame space (the editor's image overlay clips).
pub const VERSION_11: &str = "aideos.render/11";
/// The twelfth version, a strict superset of the eleventh: the optional clip box of a group (a footage hero clipped to its inset or anchored panel).
pub const VERSION_12: &str = "aideos.render/12";
/// The thirteenth version, a strict superset of the twelfth: the optional lit look of the Three stage (soft cast shadows of its directional light and a tone map).
pub const VERSION_13: &str = "aideos.render/13";
/// Every version this crate reads.
pub const VERSIONS: [&str; 13] = [VERSION, VERSION_2, VERSION_3, VERSION_4, VERSION_5, VERSION_EFFECTS, VERSION_7, VERSION_8, VERSION_9, VERSION_10, VERSION_11, VERSION_12, VERSION_13];
/// The versions this crate reads, as the `supported` text of an unsupported-version refusal.
pub const SUPPORTED: &str = "aideos.render/1, aideos.render/2, aideos.render/3, aideos.render/4, aideos.render/5, aideos.render/6, aideos.render/7, aideos.render/8, aideos.render/9, aideos.render/10, aideos.render/11, aideos.render/12, aideos.render/13";
