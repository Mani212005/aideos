//! File Description: Behavioural tests of the Three stage rasterizer (`aideos.render/2` and `/13`, the stage3d node) through the public `Renderer`, on short synthetic non-character scenes: a toon triangle takes the ramp band's colour at the pixel the camera puts it, back faces are culled by the material's side, the nearer triangle wins whatever the draw order, a shared edge leaves no gap (top-left rule on a sample that sits exactly on it), an ink outline extrudes along vertex normals on back faces, polygonOffset separates coplanar triangles deterministically, parent-child node hierarchies animate through per-frame position/quaternion/scale channels, stage3d follows animated camera pan and zoom, the stage composes between the SVG planes and under the node's opacity, multi-object animated scenes are byte-identical on a repeat render, in any frame order and across threads, and the opt-in lit look (`/13`) is refused by name on this CPU stage and at load when its backdrop lies outside the camera's depth range.
//! Inputs and outputs: synthetic stage3d IR documents and mesh files in scratch packages -> asserted pixels and byte equality.
//! Used by: `cargo test --manifest-path native/Cargo.toml`.

mod common;

use std::sync::Arc;

use aideos_render::{Format, RenderError, Renderer, StageBackend};
use serde_json::{json, Value};

use common::pixel;

/// The film background, #0B0D10.
const BACKGROUND: [u8; 4] = [0x0B, 0x0D, 0x10, 0xFF];

/// One synthetic part: positions (x, y, z per vertex), normals, optional uvs and indices.
struct Part {
    id: &'static str,
    positions: Vec<[f32; 3]>,
    normals: Vec<[f32; 3]>,
    uvs: Option<Vec<[f32; 2]>>,
    indices: Vec<u32>,
}

/// Encodes parts as the AIDMESH format 1 file.
fn mesh_bytes(parts: &[Part]) -> Vec<u8> {
    let mut out = b"AIDMESH\x01".to_vec();
    out.extend((parts.len() as u32).to_le_bytes());
    for p in parts {
        out.extend((p.positions.len() as u32).to_le_bytes());
        out.extend((p.indices.len() as u32).to_le_bytes());
        out.extend(u32::from(p.uvs.is_some()).to_le_bytes());
    }
    for p in parts {
        for v in &p.positions {
            v.iter().for_each(|f| out.extend(f.to_le_bytes()));
        }
        for v in &p.normals {
            v.iter().for_each(|f| out.extend(f.to_le_bytes()));
        }
        if let Some(uvs) = &p.uvs {
            for v in uvs {
                v.iter().for_each(|f| out.extend(f.to_le_bytes()));
            }
        }
        p.indices.iter().for_each(|i| out.extend(i.to_le_bytes()));
    }
    out
}

/// A scene description: parts, drawables, optional custom graph/channels/camera and stage extras.
struct Scene {
    parts: Vec<Part>,
    drawables: Vec<Value>,
    /// Custom stage graph nodes; when empty, one `root` plus one child node per drawable are created.
    nodes: Vec<Value>,
    channels: Vec<Value>,
    /// Extra stage-level IR nodes placed after the stage3d node (a foreground plane).
    after: Vec<Value>,
    before: Vec<Value>,
    opacity: Option<f64>,
    camera: (f64, f64, f64),
    camera_override: Option<Value>,
    frames: u32,
    assets: Vec<Value>,
    /// The `/13` lit look of the stage node, when set.
    lit: Option<Value>,
}

impl Scene {
    /// An empty scene: no parts, camera at the scene centre with zoom 1.
    fn new() -> Scene {
        Scene {
            parts: Vec::new(),
            drawables: Vec::new(),
            nodes: Vec::new(),
            channels: Vec::new(),
            after: Vec::new(),
            before: Vec::new(),
            opacity: None,
            camera: (960.0, 960.0, 1.0),
            camera_override: None,
            frames: 3,
            assets: Vec::new(),
            lit: None,
        }
    }

    /// The IR document: custom graph or one root node at the origin with one child node per drawable.
    fn ir(&self) -> Value {
        let nodes = if self.nodes.is_empty() {
            let mut list = vec![
                json!({"id": "root", "position": [0, 0, 0], "quaternion": [0, 0, 0, 1], "scale": 1}),
            ];
            for d in &self.drawables {
                list.push(json!({"id": d["node"], "parent": "root", "position": [0, 0, 0], "quaternion": [0, 0, 0, 1], "scale": 1}));
            }
            list
        } else {
            self.nodes.clone()
        };
        let parts: Vec<Value> = self
            .parts
            .iter()
            .map(|p| json!({"id": p.id, "vertices": p.positions.len(), "indices": p.indices.len(), "uv": p.uvs.is_some()}))
            .collect();
        let mut assets = vec![
            json!({"kind": "mesh", "id": "stage-mesh", "path": "meshes/stage.mesh", "parts": parts}),
        ];
        assets.extend(self.assets.clone());
        let mut stage3d = json!({
            "kind": "stage3d", "id": "stage", "mesh": "stage-mesh", "treatment": "cel-v1",
            "projection": {"cameraZ": 2000, "near": 0.1, "far": 10000},
            "lighting": {"directional": {"position": [3, 6, 5], "target": [0, 0, 0], "color": [1, 1, 1], "intensity": 2},
                         "ambient": {"color": [1, 1, 1], "intensity": 0.9424777960769379}},
            "ramp": [90, 175, 255],
            "output": {"dpr": 1, "antialias": true, "colorSpace": "srgb", "toneMapping": "none", "exposure": 1},
            "sampleFrames": self.frames,
            "nodes": nodes, "channels": self.channels, "drawables": self.drawables,
        });
        if let Some(o) = self.opacity {
            stage3d["opacity"] = json!(o);
        }
        if let Some(lit) = &self.lit {
            stage3d["lit"] = lit.clone();
        }
        let mut stage = self.before.clone();
        stage.push(stage3d);
        stage.extend(self.after.clone());
        let camera = self.camera_override.clone().unwrap_or_else(|| {
            json!({
                "centerX": [{"frame": 0, "value": self.camera.0}],
                "centerY": [{"frame": 0, "value": self.camera.1}],
                "zoom": [{"frame": 0, "value": self.camera.2}],
                "rotation": [{"frame": 0, "value": 0}],
            })
        });
        let mut doc = json!({
            "schema": "aideos.render/2",
            "film": {"id": "stage3d-test", "fps": 30, "durationFrames": 6},
            "scene": {"width": 1920, "height": 1920},
            "formats": {"long": {"width": 320, "height": 180}},
            "background": "#0B0D10",
            "assets": assets,
            "camera": camera,
            "stage": stage,
            "overlay": [],
            "audio": [],
        });
        // A lit stage is a `/13` document, which carries the underlay list.
        if self.lit.is_some() {
            doc["schema"] = json!("aideos.render/13");
            doc["underlay"] = json!([]);
        }
        doc
    }

    /// Writes the package (IR, mesh file) into a scratch directory and returns the IR path and package directory.
    fn write(&self, name: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let dir = common::scratch_dir(name);
        std::fs::create_dir_all(dir.join("meshes")).expect("create meshes");
        std::fs::write(dir.join("meshes/stage.mesh"), mesh_bytes(&self.parts))
            .expect("write the mesh");
        let ir = dir.join("render.json");
        std::fs::write(&ir, serde_json::to_vec(&self.ir()).expect("serialize"))
            .expect("write the IR");
        (ir, dir)
    }

    /// Opens a renderer over the scene.
    fn renderer(&self, name: &str) -> Renderer {
        let (ir, dir) = self.write(name);
        Renderer::open(ir, Some(&dir)).expect("the synthetic stage loads")
    }
}

/// A toon drawable of a part at the root, white diffuse.
fn toon(id: &str, part: &str, side: &str) -> Value {
    json!({"id": id, "node": id, "part": part, "material": {"kind": "toon", "color": [1, 1, 1], "side": side}})
}

/// A triangle facing the camera (counter-clockwise seen from +z) with the given corners in world units at depth z.
fn triangle(id: &'static str, corners: [[f32; 2]; 3], z: f32, normal: [f32; 3]) -> Part {
    Part {
        id,
        positions: corners.iter().map(|c| [c[0], c[1], z]).collect(),
        normals: vec![normal; 3],
        uvs: None,
        indices: vec![0, 1, 2],
    }
}

/// A closed 3D cube centered at the origin with half-size `h` and smooth outward corner normals (for ink extrusion).
fn cube(id: &'static str, h: f32) -> Part {
    let s = 1.0_f32 / 3.0_f32.sqrt();
    let corners = [
        [-h, -h, h],
        [h, -h, h],
        [h, h, h],
        [-h, h, h],
        [-h, -h, -h],
        [h, -h, -h],
        [h, h, -h],
        [-h, h, -h],
    ];
    let normals = [
        [-s, -s, s],
        [s, -s, s],
        [s, s, s],
        [-s, s, s],
        [-s, -s, -s],
        [s, -s, -s],
        [s, s, -s],
        [-s, s, -s],
    ];
    let indices = vec![
        0, 1, 2, 0, 2, 3, // +z front
        5, 4, 7, 5, 7, 6, // -z back
        4, 0, 3, 4, 3, 7, // -x left
        1, 5, 6, 1, 6, 2, // +x right
        3, 2, 6, 3, 6, 7, // +y top
        4, 5, 1, 4, 1, 0, // -y bottom
    ];
    Part {
        id,
        positions: corners.to_vec(),
        normals: normals.to_vec(),
        uvs: None,
        indices,
    }
}

/// The 320 x 180 frame's pixel for a world point: the scene is covered at 1/6, so world (x, y) lands at (160 + x / 6, 90 - y / 6).
fn at(frame: &aideos_render::RenderedFrame, wx: f32, wy: f32) -> [u8; 4] {
    pixel(
        frame,
        (160.0 + wx / 6.0).floor() as u32,
        (90.0 - wy / 6.0).floor() as u32,
    )
}

/// A big triangle around the origin: 600 units is 100 px.
const BIG: [[f32; 2]; 3] = [[-600.0, -600.0], [600.0, -600.0], [0.0, 600.0]];

/// A toon triangle takes the ramp band's colour at the pixel the camera puts it and leaves the rest of the frame alone.
#[test]
fn a_toon_triangle_lands_where_the_camera_puts_it_with_its_band_colour() {
    // Hand computed: normal +z against the light (3, 6, 5) / 7.8102 gives n.l = 0.640, ramp coordinate 0.82, band 2 (255).
    // Lambert: (1 * 2 + 0.3 pi) / pi = 0.9366 linear, sRGB 0.9717, 247.8 -> 248.
    let mut scene = Scene::new();
    scene.parts.push(triangle("t", BIG, 0.0, [0.0, 0.0, 1.0]));
    scene.drawables.push(toon("t", "t", "front"));
    let frame = scene
        .renderer("band-lit")
        .render_frame(Format::Long, 0)
        .expect("renders");
    assert_eq!(at(&frame, 0.0, -300.0), [248, 248, 248, 255]);
    assert_eq!(pixel(&frame, 5, 5), BACKGROUND);
    assert_eq!(pixel(&frame, 300, 100), BACKGROUND, "right of the triangle");
    // A normal pointing away from the light falls in band 0: (90/255 * 2 + 0.3 pi) / pi = 0.5247 linear, sRGB 0.7514, 191.6 -> 192.
    let mut dark = Scene::new();
    dark.parts.push(triangle("t", BIG, 0.0, [-0.3, -0.6, -0.5]));
    dark.drawables.push(toon("t", "t", "double"));
    let frame = dark
        .renderer("band-dark")
        .render_frame(Format::Long, 0)
        .expect("renders");
    assert_eq!(at(&frame, 0.0, -300.0), [192, 192, 192, 255]);
}

/// A face away from the camera is drawn only when the material's side says so.
#[test]
fn sides_cull_back_faces() {
    // The same triangle with its winding reversed faces away from the camera.
    let corners = [BIG[0], BIG[2], BIG[1]];
    let draw = |side: &str, name: &str| {
        let mut scene = Scene::new();
        scene
            .parts
            .push(triangle("t", corners, 0.0, [0.0, 0.0, 1.0]));
        scene.drawables.push(toon("t", "t", side));
        scene
            .renderer(name)
            .render_frame(Format::Long, 0)
            .expect("renders")
    };
    assert_eq!(at(&draw("front", "cull-front"), 0.0, -300.0), BACKGROUND);
    assert_ne!(at(&draw("back", "cull-back"), 0.0, -300.0), BACKGROUND);
    assert_ne!(at(&draw("double", "cull-double"), 0.0, -300.0), BACKGROUND);
}

/// The nearer of two overlapping triangles wins whichever is drawn first, and the farther one still shows where it is not covered.
#[test]
fn the_nearer_triangle_wins_in_any_draw_order() {
    let make = |near_first: bool, name: &str| {
        let mut scene = Scene::new();
        scene
            .parts
            .push(triangle("near", BIG, 100.0, [0.0, 0.0, 1.0]));
        scene.parts.push(triangle(
            "far",
            [[-600.0, -600.0], [900.0, -600.0], [150.0, 700.0]],
            -100.0,
            [-0.3, -0.6, -0.5],
        ));
        let mut near = toon("near", "near", "double");
        near["material"]["color"] = json!([1.0, 0.0, 0.0]);
        let far = toon("far", "far", "double");
        scene.drawables = if near_first {
            vec![near, far]
        } else {
            vec![far, near]
        };
        scene
            .renderer(name)
            .render_frame(Format::Long, 0)
            .expect("renders")
    };
    let (a, b) = (make(true, "order-a"), make(false, "order-b"));
    assert_eq!(a.rgba, b.rgba, "draw order changed the picture");
    // Inside the nearer triangle the red one shows; to the right of it only the farther, grey one does.
    assert!(at(&a, 0.0, -300.0)[0] > 200 && at(&a, 0.0, -300.0)[1] < 20);
    assert_eq!(
        at(&a, 600.0, -300.0)[0],
        at(&a, 600.0, -300.0)[2],
        "the farther triangle is grey"
    );
    assert_ne!(at(&a, 600.0, -300.0), BACKGROUND);
}

/// Two triangles sharing an edge that passes exactly through a sample point leave no gap: the top-left rule gives that sample to one of them.
#[test]
fn a_shared_edge_through_a_sample_leaves_no_gap() {
    // The shared vertical edge sits at x = 110.375 px: sample 0 of pixel column 110 (6/16 across) is exactly on it.
    let edge_x = (110.375 - 160.0) * 6.0;
    let mut scene = Scene::new();
    scene.parts.push(triangle(
        "left",
        [[-600.0, -300.0], [edge_x, -300.0], [edge_x, 300.0]],
        0.0,
        [0.0, 0.0, 1.0],
    ));
    scene.parts.push(triangle(
        "right",
        [[edge_x, -300.0], [300.0, -300.0], [edge_x, 300.0]],
        0.0,
        [0.0, 0.0, 1.0],
    ));
    scene.drawables.push(toon("left", "left", "front"));
    scene.drawables.push(toon("right", "right", "front"));
    let frame = scene
        .renderer("seam")
        .render_frame(Format::Long, 0)
        .expect("renders");
    for y in 45..135 {
        let p = pixel(&frame, 110, y);
        assert_eq!(p, pixel(&frame, 111, y), "a seam shows at row {y}: {p:?}");
        assert_eq!(p[3], 255);
    }
}

/// An inverted-hull ink outline extrudes along vertex normals on back faces, framing a front-lit 3D mesh cleanly.
#[test]
fn an_ink_outline_extrudes_along_normals_on_back_faces() {
    let mut scene = Scene::new();
    scene.parts.push(cube("box", 180.0));
    scene.drawables.push(toon("box", "box", "front"));
    // Extrude by 60 world units along corner normals (1/sqrt(3) -> +34.64 units on x and y, ~5.8 px outside the cube edge).
    scene.drawables.push(json!({
        "id": "box-ink", "node": "box-ink", "part": "box",
        "material": {"kind": "ink", "color": [1.0, 0.0, 0.0], "width": 60.0, "side": "back"}
    }));
    let frame = scene
        .renderer("ink-outline")
        .render_frame(Format::Long, 0)
        .expect("renders");
    // Inside the cube, the front toon face sits nearer than the extruded back hull.
    assert_eq!(at(&frame, 0.0, 0.0), [248, 248, 248, 255]);
    // Just outside the cube edge (180 < 198 < 214.6), the extruded back-face ink hull frames the silhouette.
    assert_eq!(
        at(&frame, 198.0, 0.0),
        [255, 0, 0, 255],
        "right outline border"
    );
    assert_eq!(
        at(&frame, -198.0, 0.0),
        [255, 0, 0, 255],
        "left outline border"
    );
    assert_eq!(
        at(&frame, 0.0, 198.0),
        [255, 0, 0, 255],
        "top outline border"
    );
    // Far outside the extruded hull, the background is untouched.
    assert_eq!(at(&frame, 300.0, 0.0), BACKGROUND);
}

/// Polygon offset biases coplanar triangles so the negatively biased surface wins in either draw order.
#[test]
fn polygon_offset_separates_coplanar_triangles_at_the_same_depth() {
    let render = |biased_first: bool, name: &str| {
        let mut scene = Scene::new();
        scene.parts.push(triangle("tri", BIG, 0.0, [0.0, 0.0, 1.0]));
        let biased = json!({
            "id": "red", "node": "red", "part": "tri",
            "material": {"kind": "basic", "color": [1.0, 0.0, 0.0], "side": "front", "polygonOffset": {"factor": -2.0, "units": -200.0}}
        });
        let plain = json!({
            "id": "blue", "node": "blue", "part": "tri",
            "material": {"kind": "basic", "color": [0.0, 0.0, 1.0], "side": "front"}
        });
        scene.drawables = if biased_first {
            vec![biased, plain]
        } else {
            vec![plain, biased]
        };
        scene
            .renderer(name)
            .render_frame(Format::Long, 0)
            .expect("renders")
    };
    let a = render(true, "poly-offset-a");
    let b = render(false, "poly-offset-b");
    assert_eq!(
        a.rgba, b.rgba,
        "polygon offset must resolve coplanar depth regardless of draw order"
    );
    assert_eq!(
        at(&a, 0.0, -300.0),
        [255, 0, 0, 255],
        "the negatively offset red triangle wins"
    );
}

/// Parent-child node hierarchies compose per-frame position, quaternion and scale channels and hold the last sample.
#[test]
fn animated_hierarchy_channels_move_child_drawables_frame_by_frame() {
    let mut scene = Scene::new();
    // An asymmetric triangle extending along +x to +180 so translation, scale and 90-degree rotation are distinct.
    scene.parts.push(triangle(
        "pointer",
        [[-60.0, -60.0], [180.0, 0.0], [-60.0, 60.0]],
        0.0,
        [0.0, 0.0, 1.0],
    ));
    scene.nodes = vec![
        json!({"id": "arm", "position": [-300, 0, 0], "quaternion": [0, 0, 0, 1], "scale": 1}),
        json!({"id": "tip", "parent": "arm", "position": [0, 0, 0], "quaternion": [0, 0, 0, 1], "scale": 1}),
    ];
    let s = std::f64::consts::FRAC_1_SQRT_2;
    scene.channels = vec![
        json!({"node": "arm", "position": [-300, 0, 0, 0, 0, 0, 300, 0, 0], "scale": [1.0, 1.5, 1.0]}),
        json!({"node": "tip", "quaternion": [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, s, s]}),
    ];
    scene.drawables.push(json!({"id": "pointer", "node": "tip", "part": "pointer", "material": {"kind": "toon", "color": [1, 1, 1], "side": "double"}}));
    let renderer = scene.renderer("hierarchy-channels");

    let f0 = renderer.render_frame(Format::Long, 0).unwrap();
    assert_ne!(
        at(&f0, -240.0, -20.0),
        BACKGROUND,
        "frame 0: arm at x = -300"
    );
    assert_eq!(at(&f0, 210.0, 0.0), BACKGROUND);

    let f1 = renderer.render_frame(Format::Long, 1).unwrap();
    // At scale 1.5 the +180 tip reaches x = 270; at scale 1 it would stop at 180.
    assert_ne!(
        at(&f1, 210.0, 0.0),
        BACKGROUND,
        "frame 1: scaled child reaches x = 210"
    );
    assert_eq!(at(&f1, -240.0, -20.0), BACKGROUND);

    let f2 = renderer.render_frame(Format::Long, 2).unwrap();
    // At frame 2 the parent sits at x = 300 and the child rotates +90 deg CCW so +x points to +y.
    assert_ne!(
        at(&f2, 300.0, 120.0),
        BACKGROUND,
        "frame 2: rotated tip reaches +y"
    );
    assert_eq!(
        at(&f2, 420.0, 0.0),
        BACKGROUND,
        "frame 2: unrotated +x tip is now empty"
    );

    // Frames past sampleFrames hold the last sample identically.
    let f5 = renderer.render_frame(Format::Long, 5).unwrap();
    assert_eq!(f5.rgba, f2.rgba, "frame 5 holds the last sample");
}

/// The stage3d layer moves and scales with an animated camera pan and zoom.
#[test]
fn stage3d_follows_animated_camera_pan_and_zoom() {
    let mut scene = Scene::new();
    scene.parts.push(triangle(
        "marker",
        [[-180.0, -180.0], [180.0, -180.0], [0.0, 180.0]],
        0.0,
        [0.0, 0.0, 1.0],
    ));
    scene.drawables.push(toon("marker", "marker", "front"));
    scene.camera_override = Some(json!({
        "centerX": [
            {"frame": 0, "value": 960, "ease": "hold"},
            {"frame": 2, "value": 1260, "ease": "hold"},
            {"frame": 4, "value": 960}
        ],
        "centerY": [{"frame": 0, "value": 960}],
        "zoom": [
            {"frame": 0, "value": 1.0, "ease": "hold"},
            {"frame": 4, "value": 2.0}
        ],
        "rotation": [{"frame": 0, "value": 0}],
    }));
    let renderer = scene.renderer("camera-pan-zoom");

    let f0 = renderer.render_frame(Format::Long, 0).unwrap();
    assert_eq!(
        pixel(&f0, 160, 90),
        [248, 248, 248, 255],
        "frame 0: centered at (160, 90)"
    );
    assert_eq!(pixel(&f0, 110, 90), BACKGROUND);
    assert_eq!(
        pixel(&f0, 160, 50),
        BACKGROUND,
        "frame 0: above triangle at zoom 1"
    );

    // Frame 2: camera centerX = 1260 (+300 scene units = +50 px right) shifts the triangle left to x = 110.
    let f2 = renderer.render_frame(Format::Long, 2).unwrap();
    assert_eq!(
        pixel(&f2, 110, 90),
        [248, 248, 248, 255],
        "frame 2: panned left by 50 px"
    );
    assert_eq!(pixel(&f2, 160, 90), BACKGROUND);

    // Frame 4: zoom = 2.0 doubles screen extent, bringing y = 180 (now 60 px above center -> row 30) past row 50.
    let f4 = renderer.render_frame(Format::Long, 4).unwrap();
    assert_eq!(
        pixel(&f4, 160, 50),
        [248, 248, 248, 255],
        "frame 4: zoomed triangle covers row 50"
    );
}

/// A plane before the stage is drawn under it and one after the stage over it, as the document order says.
#[test]
fn the_stage_sits_between_the_planes_in_document_order() {
    let svg_node = |id: &str, asset: &str| json!({"kind": "svg", "id": id, "asset": asset, "x": 960, "y": 960, "scale": 1, "rotation": 0, "layer": 0, "tracks": [], "elementTracks": []});
    let mut scene = Scene::new();
    // Green fills the scene behind the stage; a blue square over the triangle's lower middle sits in front of it.
    scene.assets.push(
        json!({"kind": "svg", "id": "ground", "path": "visuals/ground.svg", "elementIds": []}),
    );
    scene
        .assets
        .push(json!({"kind": "svg", "id": "front", "path": "visuals/front.svg", "elementIds": []}));
    scene.before.push(svg_node("ground-plane", "ground"));
    scene.after.push(svg_node("front-plane", "front"));
    scene.parts.push(triangle("t", BIG, 0.0, [0.0, 0.0, 1.0]));
    scene.drawables.push(toon("t", "t", "front"));
    let (ir, dir) = scene.write("planes");
    std::fs::create_dir_all(dir.join("visuals")).unwrap();
    std::fs::write(dir.join("visuals/ground.svg"), r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="-960 -960 1920 1920"><rect x="-960" y="-960" width="1920" height="1920" fill="#00ff00"/></svg>"##).unwrap();
    std::fs::write(dir.join("visuals/front.svg"), r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="-960 -960 1920 1920"><rect x="-120" y="120" width="240" height="120" fill="#0000ff"/></svg>"##).unwrap();
    let frame = Renderer::open(ir, Some(&dir))
        .expect("opens")
        .render_frame(Format::Long, 0)
        .expect("renders");
    assert_eq!(
        pixel(&frame, 5, 5),
        [0, 255, 0, 255],
        "the ground plane is behind everything"
    );
    assert_eq!(
        at(&frame, 0.0, -400.0),
        [248, 248, 248, 255],
        "the triangle is over the ground"
    );
    assert_eq!(
        at(&frame, 0.0, -180.0),
        [0, 0, 255, 255],
        "the foreground plane is over the triangle"
    );
}

/// The node's opacity mixes the stage with what is under it.
#[test]
fn the_stage_honours_its_opacity() {
    let mut scene = Scene::new();
    scene.opacity = Some(0.5);
    scene.parts.push(triangle("t", BIG, 0.0, [0.0, 0.0, 1.0]));
    scene.drawables.push(toon("t", "t", "front"));
    let frame = scene
        .renderer("opacity")
        .render_frame(Format::Long, 0)
        .expect("renders");
    let p = at(&frame, 0.0, -300.0);
    // Half of 248 over the background (11, 13, 16): about (130, 131, 132), give or take Skia's rounding.
    for (got, want) in p.iter().zip([130, 131, 132, 255]) {
        assert!((i32::from(*got) - want).abs() <= 2, "{p:?}");
    }
}

/// Asserts that a scene's picture is the same bytes on a repeat render, after other frames and on four threads sharing one stage.
fn assert_deterministic(scene: &Scene, name: &str) {
    let (ir, dir) = scene.write(name);
    let serial = Renderer::open(&ir, Some(&dir)).expect("opens");
    let reference: Vec<Vec<u8>> = (0..6)
        .map(|f| serial.render_frame(Format::Long, f).unwrap().rgba)
        .collect();
    // Backwards, after other frames: the same.
    for f in (0..6).rev() {
        assert!(
            serial.render_frame(Format::Long, f).unwrap().rgba == reference[f as usize],
            "frame {f} changed on a re-render"
        );
    }
    // Four threads, each with its own renderer sharing the stage, each drawing every frame in a different order.
    let shared = serial.shared_assets();
    assert!(shared.stage3d.is_some());
    let reference = Arc::new(reference);
    let handles: Vec<_> = (0..4u32)
        .map(|t| {
            let (ir, dir, shared, reference) =
                (ir.clone(), dir.clone(), shared.clone(), reference.clone());
            std::thread::spawn(move || {
                let r = Renderer::open_shared(&ir, Some(&dir), shared).expect("opens");
                for k in 0..6u32 {
                    let f = (k * 5 + t) % 6;
                    assert!(
                        r.render_frame(Format::Long, f).unwrap().rgba == reference[f as usize],
                        "thread {t} frame {f} differs"
                    );
                }
            })
        })
        .collect();
    for h in handles {
        h.join().expect("a render thread panicked");
    }
}

/// Several animated 3D props with toon, ink outlines and polygonOffset render byte-identically in any order and on four threads.
#[test]
fn rendering_is_deterministic_in_any_order_and_on_any_number_of_threads() {
    let mut scene = Scene::new();
    scene.parts.push(cube("box", 180.0));
    scene.parts.push(triangle(
        "fin",
        [[-300.0, -500.0], [700.0, -100.0], [100.0, 500.0]],
        50.0,
        [-0.3, -0.6, -0.5],
    ));
    scene.nodes = vec![
        json!({"id": "box", "position": [-200, 0, 0], "quaternion": [0, 0, 0, 1], "scale": 1}),
        json!({"id": "box-ink", "parent": "box", "position": [0, 0, 0], "quaternion": [0, 0, 0, 1], "scale": 1}),
        json!({"id": "fin", "position": [100, 0, 0], "quaternion": [0, 0, 0, 1], "scale": 1}),
    ];
    scene.channels = vec![json!({"node": "box", "position": [-200, 0, 0, -100, 40, 0, 0, 80, 0]})];
    scene.drawables.push(toon("box", "box", "front"));
    scene.drawables.push(json!({"id": "box-ink", "node": "box-ink", "part": "box", "material": {"kind": "ink", "color": [0.02, 0.02, 0.04], "width": 30.0, "side": "back"}}));
    scene.drawables.push(json!({"id": "fin", "node": "fin", "part": "fin", "material": {"kind": "toon", "color": [0.8, 0.3, 0.2], "side": "double", "polygonOffset": {"factor": -2, "units": -2}}}));
    assert_deterministic(&scene, "determinism");
}

/// A stage whose mesh file is missing, or whose file does not match the IR, is refused with the asset named.
#[test]
fn a_stage_with_a_bad_mesh_file_names_the_asset() {
    let mut scene = Scene::new();
    scene.parts.push(triangle("t", BIG, 0.0, [0.0, 0.0, 1.0]));
    scene.drawables.push(toon("t", "t", "front"));
    let (ir, dir) = scene.write("bad-mesh");
    std::fs::remove_file(dir.join("meshes/stage.mesh")).unwrap();
    match Renderer::open(&ir, Some(&dir)) {
        Err(RenderError::Asset { id, .. }) => assert_eq!(id, "stage-mesh"),
        other => panic!("expected an asset error, got {:?}", other.map(|_| ())),
    }
    std::fs::write(dir.join("meshes/stage.mesh"), b"not a mesh").unwrap();
    match Renderer::open(&ir, Some(&dir)) {
        Err(RenderError::Asset { id, reason, .. }) => {
            assert_eq!(id, "stage-mesh");
            assert!(reason.contains("AIDMESH"), "{reason}");
        }
        other => panic!("expected an asset error, got {:?}", other.map(|_| ())),
    }
}

/// The lit look draws only on the Vulkan stage: the CPU stage refuses it by name at the backend check and at the frame, rather than drawing the cel look in its place.
#[test]
fn a_lit_stage_is_refused_by_name_on_the_cpu_stage() {
    let mut scene = Scene::new();
    scene.parts.push(triangle("t", BIG, 0.0, [0.0, 0.0, 1.0]));
    scene.drawables.push(toon("t", "t", "front"));
    scene.lit = Some(
        json!({"shadow": {"catcherZ": -40, "softness": 6, "strength": 0.5}, "toneMapping": "aces-filmic", "exposure": 1}),
    );
    let renderer = scene.renderer("lit-cpu");
    let names_vulkan = |err: RenderError| match err {
        RenderError::Stage3d(m) => assert!(
            m.contains("the lit look draws only on the Vulkan stage"),
            "{m}"
        ),
        other => panic!("expected a stage3d refusal, got {other}"),
    };
    names_vulkan(
        renderer
            .check_stage_backend(StageBackend::Cpu)
            .expect_err("the CPU stage is refused"),
    );
    names_vulkan(
        renderer
            .render_frame(Format::Long, 0)
            .expect_err("the CPU frame is refused"),
    );
    assert!(
        renderer.check_stage_backend(StageBackend::Lavapipe).is_ok(),
        "a Vulkan backend may draw it"
    );
}

/// A lit stage whose backdrop lies behind the camera's far plane would cast no visible shadow: it is refused when the stage loads.
#[test]
fn a_lit_backdrop_outside_the_depth_range_is_refused_at_load() {
    let mut scene = Scene::new();
    scene.parts.push(triangle("t", BIG, 0.0, [0.0, 0.0, 1.0]));
    scene.drawables.push(toon("t", "t", "front"));
    // The camera sits at z 2000 with its far plane 10000 away, so z -9000 is past it.
    scene.lit = Some(
        json!({"shadow": {"catcherZ": -9000, "softness": 6, "strength": 0.5}, "toneMapping": "aces-filmic", "exposure": 1}),
    );
    let (ir, dir) = scene.write("lit-far");
    match Renderer::open(&ir, Some(&dir)) {
        Err(RenderError::Stage3d(m)) => {
            assert!(m.contains("outside the camera's depth range"), "{m}")
        }
        other => panic!("expected a stage3d refusal, got {:?}", other.map(|_| ())),
    }
}
