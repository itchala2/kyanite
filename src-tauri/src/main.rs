// Prevents an extra console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // The same program, started by itself to listen: see speech.rs.
    let mut args = std::env::args_os().skip(1);
    if args.next().is_some_and(|flag| flag == kyanite_core_lib::speech::FLAG) {
        let done = kyanite_core_lib::speech::listen(args.next().unwrap_or_default().as_ref());
        std::process::exit(if done.is_ok() { 0 } else { 1 });
    }
    kyanite_core_lib::run()
}
