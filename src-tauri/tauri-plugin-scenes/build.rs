// One command: `activate`, a window brought forward (its scene, on the
// iPad). Otherwise the Swift side does its work as it loads, the Rust
// side as the system asks for a scene.
const COMMANDS: &[&str] = &["activate"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .ios_path("ios")
        .build();
}
