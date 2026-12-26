//! File Description: The load path of the Render IR: JSON parse, version gate, the JSON Schema check of that version, typed deserialization and the cross-reference rules, with one error type that names exactly why a document was refused.
//! Inputs and outputs: a path or JSON text -> `RenderIr` or `LoadError`.
//! Used by: crate::load_from_path and crate::load_from_str, the native renderer crates.

use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde_json::Value;

use crate::types::RenderIr;
use crate::{
    semantic, SUPPORTED, VERSION, VERSION_10, VERSION_11, VERSION_12, VERSION_13, VERSION_2,
    VERSION_3, VERSION_4, VERSION_5, VERSION_7, VERSION_8, VERSION_9, VERSION_EFFECTS,
};

/// The committed `/1` JSON Schema, embedded so a built binary needs no file next to it.
const SCHEMA_JSON: &str = include_str!("../schema/aideos.render.1.schema.json");
/// The committed `/2` JSON Schema.
const SCHEMA_V2_JSON: &str = include_str!("../schema/aideos.render.2.schema.json");
/// The committed `/3` JSON Schema.
const SCHEMA_V3_JSON: &str = include_str!("../schema/aideos.render.3.schema.json");
/// The committed /4 JSON Schema.
const SCHEMA_V4_JSON: &str = include_str!("../schema/aideos.render.4.schema.json");
/// The committed `/5` JSON Schema.
const SCHEMA_V5_JSON: &str = include_str!("../schema/aideos.render.5.schema.json");

/// The committed native effects JSON Schema.
const SCHEMA_EFFECTS_JSON: &str = include_str!("../schema/aideos.render.6.schema.json");
/// The committed `/7` JSON Schema.
const SCHEMA_V7_JSON: &str = include_str!("../schema/aideos.render.7.schema.json");
/// The committed `/8` JSON Schema.
const SCHEMA_V8_JSON: &str = include_str!("../schema/aideos.render.8.schema.json");
/// The committed `/9` JSON Schema.
const SCHEMA_V9_JSON: &str = include_str!("../schema/aideos.render.9.schema.json");
/// The committed `/10` JSON Schema.
const SCHEMA_V10_JSON: &str = include_str!("../schema/aideos.render.10.schema.json");
/// The committed `/11` JSON Schema.
const SCHEMA_V11_JSON: &str = include_str!("../schema/aideos.render.11.schema.json");
/// The committed `/12` JSON Schema.
const SCHEMA_V12_JSON: &str = include_str!("../schema/aideos.render.12.schema.json");
/// The committed `/13` JSON Schema.
const SCHEMA_V13_JSON: &str = include_str!("../schema/aideos.render.13.schema.json");

/// One problem in a document: a stable machine code, a JSON Pointer to the offending value and a sentence.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Issue {
    pub code: String,
    pub path: String,
    pub message: String,
}

/// Why a document was refused.
#[derive(Debug)]
pub enum LoadError {
    /// The file could not be read.
    Io {
        path: PathBuf,
        source: std::io::Error,
    },
    /// The text is not JSON.
    NotJson(String),
    /// The `schema` field names a version this crate does not read.
    UnsupportedVersion {
        found: String,
        supported: &'static str,
    },
    /// The document is JSON of a supported version but breaks the schema or a cross-reference rule.
    Invalid(Vec<Issue>),
}

impl fmt::Display for LoadError {
    /// Writes a one-line description, followed by the issues for an invalid document.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            LoadError::Io { path, source } => write!(f, "cannot read {}: {source}", path.display()),
            LoadError::NotJson(m) => write!(f, "not JSON: {m}"),
            LoadError::UnsupportedVersion { found, supported } => write!(
                f,
                "unsupported Render IR version {found:?}, this build reads {supported}"
            ),
            LoadError::Invalid(issues) => {
                write!(f, "invalid Render IR ({} issues)", issues.len())?;
                for i in issues {
                    write!(f, "\n  {} at {:?}: {}", i.code, i.path, i.message)?;
                }
                Ok(())
            }
        }
    }
}

impl std::error::Error for LoadError {
    /// The underlying I/O error, when there is one.
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            LoadError::Io { source, .. } => Some(source),
            _ => None,
        }
    }
}

/// Builds the issue list for a single structural failure.
fn schema_issue(path: String, message: String) -> LoadError {
    LoadError::Invalid(vec![Issue {
        code: "schema".into(),
        path,
        message,
    }])
}

/// Compiles one embedded JSON Schema.
fn compile(text: &str) -> jsonschema::Validator {
    let schema: Value = serde_json::from_str(text).expect("the embedded Render IR schema is JSON");
    jsonschema::validator_for(&schema)
        .expect("the embedded Render IR schema is a valid JSON Schema")
}

/// The compiled JSON Schema validator of one version, built once.
fn validator(version: &str) -> &'static jsonschema::Validator {
    static V1: OnceLock<jsonschema::Validator> = OnceLock::new();
    static V2: OnceLock<jsonschema::Validator> = OnceLock::new();
    static V3: OnceLock<jsonschema::Validator> = OnceLock::new();
    static V4: OnceLock<jsonschema::Validator> = OnceLock::new();
    static V5: OnceLock<jsonschema::Validator> = OnceLock::new();
    static EFFECTS: OnceLock<jsonschema::Validator> = OnceLock::new();
    static V7: OnceLock<jsonschema::Validator> = OnceLock::new();
    static V8: OnceLock<jsonschema::Validator> = OnceLock::new();
    static V9: OnceLock<jsonschema::Validator> = OnceLock::new();
    static V10: OnceLock<jsonschema::Validator> = OnceLock::new();
    static V11: OnceLock<jsonschema::Validator> = OnceLock::new();
    static V12: OnceLock<jsonschema::Validator> = OnceLock::new();
    static V13: OnceLock<jsonschema::Validator> = OnceLock::new();
    if version == VERSION {
        V1.get_or_init(|| compile(SCHEMA_JSON))
    } else if version == VERSION_2 {
        V2.get_or_init(|| compile(SCHEMA_V2_JSON))
    } else if version == VERSION_3 {
        V3.get_or_init(|| compile(SCHEMA_V3_JSON))
    } else if version == VERSION_4 {
        V4.get_or_init(|| compile(SCHEMA_V4_JSON))
    } else if version == VERSION_5 {
        V5.get_or_init(|| compile(SCHEMA_V5_JSON))
    } else if version == VERSION_7 {
        V7.get_or_init(|| compile(SCHEMA_V7_JSON))
    } else if version == VERSION_8 {
        V8.get_or_init(|| compile(SCHEMA_V8_JSON))
    } else if version == VERSION_9 {
        V9.get_or_init(|| compile(SCHEMA_V9_JSON))
    } else if version == VERSION_10 {
        V10.get_or_init(|| compile(SCHEMA_V10_JSON))
    } else if version == VERSION_11 {
        V11.get_or_init(|| compile(SCHEMA_V11_JSON))
    } else if version == VERSION_12 {
        V12.get_or_init(|| compile(SCHEMA_V12_JSON))
    } else if version == VERSION_13 {
        V13.get_or_init(|| compile(SCHEMA_V13_JSON))
    } else {
        EFFECTS.get_or_init(|| compile(SCHEMA_EFFECTS_JSON))
    }
}

/// Finds the character fields older documents carried on a stage3d node, before the schema check, so such a file is refused with a sentence that says why.
fn removed_character_issues(doc: &Value) -> Vec<Issue> {
    let mut issues = Vec::new();
    for layer in ["underlay", "stage", "overlay"] {
        visit_removed(doc.get(layer), &format!("/{layer}"), &mut issues);
    }
    issues
}

/// Walks one node list and its groups in document order, adding an issue for every removed character field.
fn visit_removed(nodes: Option<&Value>, path: &str, issues: &mut Vec<Issue>) {
    for (i, node) in nodes
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
    {
        let p = format!("{path}/{i}");
        if node.get("kind").and_then(Value::as_str) == Some("stage3d") {
            for (j, d) in node
                .get("drawables")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .enumerate()
            {
                if d.pointer("/material/kind").and_then(Value::as_str) == Some("face") {
                    issues.push(removed_issue(
                        format!("{p}/drawables/{j}/material/kind"),
                        "face materials",
                    ));
                }
                if d.pointer("/dots/material/kind").and_then(Value::as_str) == Some("faceLuma") {
                    issues.push(removed_issue(
                        format!("{p}/drawables/{j}/dots/material/kind"),
                        "faceLuma materials",
                    ));
                }
            }
            for field in ["faceTextures", "facePrograms"] {
                if node.get(field).is_some() {
                    issues.push(removed_issue(format!("{p}/{field}"), field));
                }
            }
        }
        visit_removed(node.get("children"), &format!("{p}/children"), issues);
    }
}

/// The issue for one removed character field, worded as the TypeScript twin words it.
fn removed_issue(path: String, what: &str) -> Issue {
    Issue {
        code: "characters_removed".into(),
        path,
        message: format!(
            "characters were removed from aideos; stage3d {what} are no longer supported"
        ),
    }
}

/// Reads and loads a Render IR file.
pub fn load_from_path(path: impl AsRef<Path>) -> Result<RenderIr, LoadError> {
    let path = path.as_ref();
    let text = std::fs::read_to_string(path).map_err(|source| LoadError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    load_from_str(&text)
}

/// Loads a Render IR from JSON text: version first, then the removed character fields, then the schema, then the typed rules.
pub fn load_from_str(text: &str) -> Result<RenderIr, LoadError> {
    let value: Value = serde_json::from_str(text).map_err(|e| LoadError::NotJson(e.to_string()))?;
    let found = match value.get("schema").and_then(Value::as_str) {
        Some(found) if value.is_object() => found,
        _ => {
            return Err(schema_issue(
                String::new(),
                "a Render IR is an object with a string `schema` field".into(),
            ))
        }
    };
    if found != VERSION
        && found != VERSION_2
        && found != VERSION_3
        && found != VERSION_4
        && found != VERSION_5
        && found != VERSION_EFFECTS
        && found != VERSION_7
        && found != VERSION_8
        && found != VERSION_9
        && found != VERSION_10
        && found != VERSION_11
        && found != VERSION_12
        && found != VERSION_13
    {
        return Err(LoadError::UnsupportedVersion {
            found: found.to_string(),
            supported: SUPPORTED,
        });
    }
    let removed = removed_character_issues(&value);
    if !removed.is_empty() {
        return Err(LoadError::Invalid(removed));
    }
    // Each version is checked against its own shape, so an older document cannot carry a later version's addition.
    let structural: Vec<Issue> = validator(found)
        .iter_errors(&value)
        .map(|e| Issue {
            code: "schema".into(),
            path: e.instance_path().to_string(),
            message: e.to_string(),
        })
        .collect();
    if !structural.is_empty() {
        return Err(LoadError::Invalid(structural));
    }
    let ir: RenderIr =
        serde_json::from_value(value).map_err(|e| schema_issue(String::new(), e.to_string()))?;
    let issues = semantic::check(&ir);
    if issues.is_empty() {
        Ok(ir)
    } else {
        Err(LoadError::Invalid(issues))
    }
}
