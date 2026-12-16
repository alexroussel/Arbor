//! Opens a repository the way the app does and checks it against the performance budgets
//! (ADR-045): time to open, and peak heap memory of the backend.
//!
//! cargo run --release -p arbor-core --example perf_budget -- target/fixtures/commits-100k \
//!     --runs 3 --max-open-ms 1500 --max-heap-mb 150
//!
//! The open time is the best of `--runs` opens (the first warms the OS file cache, the
//! others smooth out a noisy machine). Exits with status 1 when a budget is exceeded;
//! without budgets it only reports.

use std::alloc::{GlobalAlloc, Layout, System};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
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
    let usage = "usage: perf_budget <repo> [--runs N] [--max-open-ms N] [--max-heap-mb N]";
    let repo = args.next().expect(usage);
    let (mut max_open_ms, mut max_heap_mb, mut runs) = (None::<f64>, None::<f64>, 1.0);
    while let Some(flag) = args.next() {
        let value = args.next().and_then(|v| v.parse().ok()).expect(usage);
        match flag.as_str() {
            "--max-open-ms" => max_open_ms = Some(value),
            "--max-heap-mb" => max_heap_mb = Some(value),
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

    let mut over = Vec::new();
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
