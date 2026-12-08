// Two commands: `activate`, a window brought forward (its scene, on the
// iPad), and `set_title`, a window named (its scene's title, on the iPad). Otherwise the Swift side does its work as it loads, the Rust
// side as the system asks for a scene.
const COMMANDS: &[&str] = &["activate", "set_title"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .ios_path("ios")
        .build();
}
