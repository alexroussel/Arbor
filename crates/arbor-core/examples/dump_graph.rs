//! Dumps a repository's laid-out graph as JSON for the frontend mock backend.
//!
//! cargo run -p arbor-core --example dump_graph -- target/fixtures/demo apps/desktop/src/ipc/fixtures/graph-demo.json

use arbor_core::graph::{Graph, LayoutOptions};

fn main() {
    let mut args = std::env::args().skip(1);
    let repo = args.next().expect("usage: dump_graph <repo> <out.json>");
    let out = args.next().expect("usage: dump_graph <repo> <out.json>");
    let graph = Graph::load(std::path::Path::new(&repo), &LayoutOptions::default()).unwrap();
    let rows = graph.rows(0, graph.len()).unwrap();
    let json = serde_json::json!({
        "maxLanes": graph.max_lanes,
        "headRow": graph.head_row,
        "headBranch": graph.head_branch,
        "refs": graph.refs,
        "rows": rows,
    });
    std::fs::write(&out, serde_json::to_string_pretty(&json).unwrap() + "\n").unwrap();
    println!("wrote {} rows to {out}", rows.len());
}
