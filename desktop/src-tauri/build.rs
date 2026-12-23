fn main() {
    // whisper.cpp's Metal code checks the macOS version at run time; that helper lives in clang's own
    // runtime library, which Rust doesn't link by itself
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        if let Ok(out) = std::process::Command::new("xcrun").args(["clang", "--print-resource-dir"]).output() {
            println!("cargo:rustc-link-search={}/lib/darwin", String::from_utf8_lossy(&out.stdout).trim());
            println!("cargo:rustc-link-lib=static=clang_rt.osx");
        }
    }
    tauri_build::build()
}
