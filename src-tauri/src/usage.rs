//! How much memory the loaded model takes, as Windows sees it. That is the same for every make of graphics card.

use serde_json::{json, Value};
use std::{path::Path, sync::Mutex, time::Duration};

#[cfg(windows)]
mod counters {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::{
            Performance::*,
            ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
            Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
        },
    };

    /// Adds up one of Windows' counters over everything it is kept for.
    pub fn sum(path: &str) -> Option<u64> {
        let path: Vec<u16> = path.encode_utf16().chain([0]).collect();
        // SAFETY: the query is closed on every way out, and the second call is given a buffer
        // as large as the first one asked for, aligned for the items at its start.
        unsafe {
            let (mut query, mut counter) = (std::mem::zeroed(), std::mem::zeroed());
            if PdhOpenQueryW(std::ptr::null(), 0, &mut query) != 0 {
                return None;
            }
            let found = (|| {
                if PdhAddEnglishCounterW(query, path.as_ptr(), 0, &mut counter) != 0 || PdhCollectQueryData(query) != 0 {
                    return None;
                }
                let (mut size, mut count) = (0, 0);
                if PdhGetFormattedCounterArrayW(counter, PDH_FMT_LARGE, &mut size, &mut count, std::ptr::null_mut()) != PDH_MORE_DATA {
                    return None;
                }
                let mut room = vec![0u64; (size as usize).div_ceil(8)];
                let items = room.as_mut_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>();
                if PdhGetFormattedCounterArrayW(counter, PDH_FMT_LARGE, &mut size, &mut count, items) != 0 {
                    return None;
                }
                Some((0..count as usize).map(|n| (*items.add(n)).FmtValue.Anonymous.largeValue.max(0) as u64).sum())
            })();
            PdhCloseQuery(query);
            found
        }
    }

    pub fn ram(pid: u32) -> Option<u64> {
        // SAFETY: the handle is checked and closed, and the struct says how big it is.
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return None;
            }
            let mut about: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
            about.cb = size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
            let done = K32GetProcessMemoryInfo(process, &mut about, about.cb);
            CloseHandle(process);
            (done != 0).then_some(about.WorkingSetSize as u64)
        }
    }
}

/// `CUDA0: NVIDIA GeForce RTX 2080 Ti (11263 MiB, 10123 MiB free)` → its name and size.
fn card(line: &str) -> Option<(String, u64)> {
    let (_, rest) = line.trim().split_once(": ")?;
    let (name, sizes) = rest.rsplit_once(" (")?;
    let total: u64 = sizes.split_once(" MiB")?.0.parse().ok()?;
    Some((name.to_owned(), total * 1024 * 1024))
}

/// The graphics cards the engine can use. Asked once for each engine: it takes a moment.
async fn cards(engine: &Path) -> Vec<(String, u64)> {
    static KNOWN: Mutex<Option<(std::path::PathBuf, Vec<(String, u64)>)>> = Mutex::new(None);
    if let Some((_, cards)) = KNOWN.lock().unwrap().as_ref().filter(|(of, _)| of == engine) {
        return cards.clone();
    }
    let mut command = tokio::process::Command::new(engine);
    command.arg("--list-devices").stdin(std::process::Stdio::null()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // no console window
    let Ok(Ok(said)) = tokio::time::timeout(Duration::from_secs(10), command.output()).await else { return vec![] };
    let cards: Vec<_> = [said.stdout, said.stderr].iter().flat_map(|out| String::from_utf8_lossy(out).lines().filter_map(card).collect::<Vec<_>>()).collect();
    *KNOWN.lock().unwrap() = Some((engine.into(), cards.clone()));
    cards
}

/// What the engine with this process id takes, and what there is.
pub async fn look(pid: Option<u32>, engine: Option<&Path>) -> Value {
    let cards = match engine {
        Some(engine) => cards(engine).await,
        None => vec![],
    };
    #[cfg(windows)]
    let (own, lent, all, ram) = tokio::task::spawn_blocking(move || {
        let of = |what: &str| pid.and_then(|pid| counters::sum(&format!(r"\GPU Process Memory(pid_{pid}_*)\{what}")));
        (of("Dedicated Usage"), of("Shared Usage"), counters::sum(r"\GPU Adapter Memory(*)\Dedicated Usage"), pid.and_then(counters::ram))
    })
    .await
    .unwrap_or_default();
    #[cfg(not(windows))]
    let (own, lent, all, ram): (Option<u64>, Option<u64>, Option<u64>, Option<u64>) = {
        let _ = pid;
        (None, None, None, None)
    };
    json!({
        "cards": cards.iter().map(|(name, _)| name).collect::<Vec<_>>(),
        "total": cards.iter().map(|(_, size)| size).sum::<u64>(),
        // The card's own memory: what this model takes of it, and everything together.
        "card": own,
        "all": all,
        // Ordinary memory the card has had to borrow, which is far slower.
        "lent": lent,
        "ram": ram,
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_card_is_read_from_what_the_engine_lists() {
        assert_eq!(super::card("  CUDA0: NVIDIA GeForce RTX 2080 Ti (11263 MiB, 10123 MiB free)"), Some(("NVIDIA GeForce RTX 2080 Ti".into(), 11263 << 20)));
        assert_eq!(super::card("Available devices:"), None);
    }
}
