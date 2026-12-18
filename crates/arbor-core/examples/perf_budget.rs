//! Opens a repository the way the app does and checks it against the performance budgets
//! (ADR-045): time to open, peak heap memory of the backend, and time from a file change to
//! fresh status (ADR-055).
//!
//! cargo run --release -p arbor-core --example perf_budget -- target/fixtures/commits-100k \
//!     --runs 3 --max-open-ms 1500 --max-heap-mb 150 --max-refresh-ms 200
//!
//! The open time is the best of `--runs` opens (the first warms the OS file cache, the
//! others smooth out a noisy machine). The refresh time is the median of `--runs` edits of
//! an untracked file, each from the write to the end of the status read the watcher's
//! notification triggers. Exits with status 1 when a budget is exceeded;
//! without budgets it only reports.

use std::alloc::{GlobalAlloc, Layout, System};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use arbor_core::git_exec::Git;
use arbor_core::graph::{Graph, LayoutOptions};

/// The system allocator, counting live and peak bytes. Deterministic across machines,
/// unlike the resident set size, and blind to memory-mapped pack files (the OS can drop
/// those pages at will).
struct Counting;

static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

fn grow(n: usize) {
    let live = LIVE.fetch_add(n, Ordering::Relaxed) + n;
    PEAK.fetch_max(live, Ordering::Relaxed);
}

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let p = System.alloc(layout);
        if !p.is_null() {
            grow(layout.size());
        }
        p
    }
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        let p = System.alloc_zeroed(layout);
        if !p.is_null() {
            grow(layout.size());
        }
        p
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout);
        LIVE.fetch_sub(layout.size(), Ordering::Relaxed);
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let p = System.realloc(ptr, layout, new_size);
        if !p.is_null() {
            if new_size > layout.size() {
                grow(new_size - layout.size());
            } else {
                LIVE.fetch_sub(layout.size() - new_size, Ordering::Relaxed);
            }
        }
        p
    }
}

#[global_allocator]
static ALLOC: Counting = Counting;

/// First page of rows the graph view asks for (`CHUNK` in `useGraph.ts`).
const FIRST_ROWS: usize = 500;

fn ms(d: Duration) -> f64 {
    d.as_secs_f64() * 1000.0
}

fn main() {
    let mut args = std::env::args().skip(1);
    let usage = "usage: perf_budget <repo> [--runs N] [--max-open-ms N] [--max-heap-mb N] [--max-refresh-ms N]";
    let repo = args.next().expect(usage);
    let (mut max_open_ms, mut max_heap_mb, mut max_refresh_ms, mut runs) =
        (None::<f64>, None::<f64>, None::<f64>, 1.0);
    while let Some(flag) = args.next() {
        let value = args.next().and_then(|v| v.parse().ok()).expect(usage);
        match flag.as_str() {
            "--max-open-ms" => max_open_ms = Some(value),
            "--max-heap-mb" => max_heap_mb = Some(value),
            "--max-refresh-ms" => max_refresh_ms = Some(value),
            "--runs" => runs = value,
            _ => panic!("{usage}"),
        }
    }
    let path = Path::new(&repo);
    let git = Git::default();

    let mut open = Duration::MAX;
    for run in 1..=(runs as u32).max(1) {
        // What opening a repository tab runs before the first frame: discover it, lay out
        // the whole history, send the first rows (serialized as over IPC), read the
        // working tree.
        let started = Instant::now();
        let info = arbor_core::repo::discover(path).expect("not a repository");
        let graph = Graph::load(&info.path, &LayoutOptions::default()).expect("graph");
        let layout = started.elapsed();
        let rows = graph.rows(0, FIRST_ROWS).expect("rows");
        let json = serde_json::to_string(&rows).expect("json");
        let status = arbor_core::status::status(&git, &info.path).expect("status");
        let took = started.elapsed();
        open = open.min(took);
        println!(
            "run={run} commits={} refs={} layout_ms={:.0} open_ms={:.0} first_rows_kb={} changed_files={}",
            graph.len(),
            graph.refs.len(),
            ms(layout),
            ms(took),
            json.len() / 1024,
            status.unstaged.len() + status.staged.len(),
        );
    }
    let heap_mb = PEAK.load(Ordering::Relaxed) as f64 / (1024.0 * 1024.0);
    println!("best_open_ms={:.0} peak_heap_mb={heap_mb:.1}", ms(open));

    let refresh = refresh_time(&git, path, (runs as usize).max(1));
    println!("median_refresh_ms={:.0}", ms(refresh));

    let mut over = Vec::new();
    if let Some(max) = max_refresh_ms.filter(|&max| ms(refresh) > max) {
        over.push(format!(
            "refresh took {:.0} ms, budget {max} ms",
            ms(refresh)
        ));
    }
    if let Some(max) = max_open_ms.filter(|&max| ms(open) > max) {
        over.push(format!("open took {:.0} ms, budget {max} ms", ms(open)));
    }
    if let Some(max) = max_heap_mb.filter(|&max| heap_mb > max) {
        over.push(format!("peak heap {heap_mb:.1} MB, budget {max} MB"));
    }
    if !over.is_empty() {
        eprintln!("over budget: {}", over.join("; "));
        std::process::exit(1);
    }
}

/// Median time from writing a file in the working tree to the end of the status read the
/// watcher's notification triggers, as an open repository tab refreshes.
fn refresh_time(git: &Git, repo: &Path, runs: usize) -> Duration {
    let (tx, rx) = mpsc::channel();
    let watcher = arbor_core::watch::RepoWatcher::start(git.clone(), repo, move |change| {
        let _ = tx.send(change);
    })
    .expect("watch");
    // Let the OS watcher settle, then drop anything already queued.
    std::thread::sleep(Duration::from_millis(500));
    while rx.recv_timeout(Duration::from_millis(500)).is_ok() {}

    let file = repo.join("arbor-perf-refresh.txt");
    let mut times = Vec::new();
    for run in 1..=runs {
        let started = Instant::now();
        std::fs::write(&file, format!("edit {run}\n")).expect("write");
        let change = rx
            .recv_timeout(Duration::from_secs(10))
            .expect("no notification");
        assert!(
            change.worktree,
            "the edit was not seen as a working tree change"
        );
        let notified = started.elapsed();
        let status = arbor_core::status::status(git, repo).expect("status");
        let took = started.elapsed();
        assert!(
            status
                .unstaged
                .iter()
                .any(|f| f.path.ends_with("arbor-perf-refresh.txt")),
            "the edit is missing from the status"
        );
        println!(
            "refresh run={run} notified_ms={:.0} refresh_ms={:.0}",
            ms(notified),
            ms(took)
        );
        times.push(took);
        // Let the next edit start from a quiet watcher.
        std::thread::sleep(Duration::from_millis(300));
        while rx.try_recv().is_ok() {}
    }
    drop(watcher);
    let _ = std::fs::remove_file(&file);
    times.sort();
    times[times.len() / 2]
}
