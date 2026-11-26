//! `cargo test -p arbor-tauri --test bindings` regenerates `apps/desktop/src/ipc/bindings.ts`.

#[test]
fn export_bindings() {
    arbor_tauri::export_bindings(&arbor_tauri::specta_builder());
}
