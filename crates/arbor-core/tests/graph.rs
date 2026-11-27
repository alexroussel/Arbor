//! Commit graph loading and layout against real repositories.

mod common;

use std::collections::HashMap;

use arbor_core::graph::{Graph, LayoutOptions, NodeKind, RefKind};
use common::{git, Fixture};

/// main: A - B ------- M - D
///            \       /
/// feature:    C1 - C2
fn branchy() -> (Fixture, HashMap<&'static str, String>) {
    let f = Fixture::new();
    let mut ids = HashMap::new();
    ids.insert("A", f.commit("a.txt", "a", "A"));
    ids.insert("B", f.commit("b.txt", "b", "B"));
    f.git(&["switch", "-q", "-c", "feature"]);
    ids.insert("C1", f.commit("c.txt", "1", "C1"));
    ids.insert("C2", f.commit("c.txt", "2", "C2"));
    f.git(&["switch", "-q", "main"]);
    f.git(&["merge", "-q", "--no-ff", "-m", "M", "feature"]);
    ids.insert("M", f.head());
    ids.insert("D", f.commit("d.txt", "d", "D"));
    f.git(&["tag", "-a", "v1", "-m", "release", ids["B"].as_str()]);
    (f, ids)
}

#[test]
fn loads_history_in_date_order_with_refs() {
    let (f, ids) = branchy();
    let g = Graph::load(f.path(), &LayoutOptions::default()).unwrap();
    assert_eq!(g.len(), 6);
    let rows = g.rows(0, 100).unwrap();
    let summaries: Vec<_> = rows.iter().map(|r| r.summary.as_str()).collect();
    assert_eq!(summaries, ["D", "M", "C2", "C1", "B", "A"]);
    assert_eq!(rows[0].sha, ids["D"]);
    assert_eq!(rows[0].author_name, "Fixture Bot");
    assert_eq!(g.head_row, Some(0));
    assert_eq!(g.head_branch.as_deref(), Some("main"));

    // Every child precedes its parents.
    for (i, r) in rows.iter().enumerate() {
        assert!(r.parents.iter().all(|&p| p as usize > i));
    }
    assert_eq!(rows[1].kind, NodeKind::Merge);
    assert_eq!(rows[1].parents.len(), 2);

    let main = g.refs.iter().find(|r| r.short == "main").unwrap();
    assert!(main.is_head);
    assert_eq!(main.kind, RefKind::Local);
    assert_eq!(main.row, 0);
    let feature = g.refs.iter().find(|r| r.short == "feature").unwrap();
    assert_eq!(feature.row, 2);
    let tag = g.refs.iter().find(|r| r.kind == RefKind::Tag).unwrap();
    assert_eq!(tag.short, "v1");
    assert_eq!(tag.row, 4, "annotated tag is peeled to its commit");
}

#[test]
fn first_parent_of_head_is_straight_in_lane_zero() {
    let (f, _) = branchy();
    let g = Graph::load(f.path(), &LayoutOptions::default()).unwrap();
    let rows = g.rows(0, 100).unwrap();
    for name in ["D", "M", "B", "A"] {
        let r = rows.iter().find(|r| r.summary == name).unwrap();
        assert_eq!(r.lane, 0, "{name}");
        assert_eq!(r.color, 0, "{name}");
    }
    for name in ["C1", "C2"] {
        let r = rows.iter().find(|r| r.summary == name).unwrap();
        assert_eq!(r.lane, 1, "{name}");
    }
    assert_eq!(g.max_lanes, 2);
}

#[test]
fn pinning_a_branch_moves_it_to_lane_zero() {
    let (f, _) = branchy();
    let g = Graph::load(
        f.path(),
        &LayoutOptions {
            pinned: Some("refs/heads/feature".into()),
            ..Default::default()
        },
    )
    .unwrap();
    let rows = g.rows(0, 100).unwrap();
    let c2 = rows.iter().find(|r| r.summary == "C2").unwrap();
    assert_eq!(c2.lane, 0);
    let d = rows.iter().find(|r| r.summary == "D").unwrap();
    assert_ne!(d.lane, 0);
}

#[test]
fn hidden_and_soloed_branches() {
    let (f, _) = branchy();
    // side: A - S, never merged.
    f.git(&["switch", "-q", "-c", "side", "HEAD~3"]);
    f.commit("s.txt", "s", "S");
    f.git(&["switch", "-q", "main"]);
    let summaries = |opts: &LayoutOptions| -> Vec<String> {
        let g = Graph::load(f.path(), opts).unwrap();
        g.rows(0, 100)
            .unwrap()
            .into_iter()
            .map(|r| r.summary)
            .collect()
    };
    assert!(summaries(&LayoutOptions::default()).contains(&"S".to_string()));

    // Hiding `side` drops its own history but keeps it listed as hidden.
    let hide = LayoutOptions {
        hidden: vec!["refs/heads/side".into()],
        ..Default::default()
    };
    assert!(!summaries(&hide).contains(&"S".to_string()));
    let g = Graph::load(f.path(), &hide).unwrap();
    let side = g.refs.iter().find(|r| r.short == "side").unwrap();
    assert!(side.hidden);
    assert!(!g.refs.iter().find(|r| r.short == "main").unwrap().hidden);

    // The checked-out branch can never be hidden.
    let hide_head = LayoutOptions {
        hidden: vec!["refs/heads/main".into()],
        ..Default::default()
    };
    assert_eq!(summaries(&hide_head).first().map(String::as_str), Some("S"));
    let g = Graph::load(f.path(), &hide_head).unwrap();
    assert!(!g.refs.iter().find(|r| r.short == "main").unwrap().hidden);

    // Solo `side`: its history plus the checked-out branch; `feature` is hidden but its
    // commits stay since main merged them. The tag keeps its label.
    let solo = LayoutOptions {
        solo: vec!["refs/heads/side".into()],
        ..Default::default()
    };
    let rows = summaries(&solo);
    assert!(rows.contains(&"S".to_string()) && rows.contains(&"D".to_string()));
    let g = Graph::load(f.path(), &solo).unwrap();
    assert!(g.refs.iter().find(|r| r.short == "feature").unwrap().hidden);
    assert!(!g.refs.iter().find(|r| r.short == "side").unwrap().hidden);
    assert!(!g.refs.iter().find(|r| r.short == "v1").unwrap().hidden);

    // Namespaces: every tag, and every stash, at once.
    f.write("a.txt", "wip");
    f.git(&["stash", "push", "-q"]);
    let all = LayoutOptions {
        hidden: vec!["refs/tags/".into(), "refs/stash".into()],
        ..Default::default()
    };
    let g = Graph::load(f.path(), &all).unwrap();
    assert!(g.refs.iter().find(|r| r.short == "v1").unwrap().hidden);
    let stash = g.refs.iter().find(|r| r.kind == RefKind::Stash).unwrap();
    assert!(stash.hidden);
    let rows = g.rows(0, 100).unwrap();
    assert!(rows.iter().all(|r| r.kind != NodeKind::Stash));
    assert!(!g.refs.iter().find(|r| r.short == "side").unwrap().hidden);
}

#[test]
fn stashes_appear_as_nodes_on_their_base() {
    let f = Fixture::new();
    f.commit("a.txt", "a", "A");
    let base = f.commit("a.txt", "b", "B");
    f.write("a.txt", "wip");
    f.git(&["stash", "push", "-q", "-m", "half done"]);
    let g = Graph::load(f.path(), &LayoutOptions::default()).unwrap();
    assert_eq!(g.len(), 3, "stash node only, no index commit");
    let rows = g.rows(0, 10).unwrap();
    let stash = rows.iter().find(|r| r.kind == NodeKind::Stash).unwrap();
    let base_row = rows.iter().position(|r| r.sha == base).unwrap();
    assert_eq!(stash.parents, vec![base_row as u32]);
    let label = g.refs.iter().find(|r| r.kind == RefKind::Stash).unwrap();
    assert_eq!(label.short, "stash@{0}");
    assert!(label.message.as_deref().unwrap().contains("half done"));

    // The row shows the stash-list message, so a rename shows up in the graph too.
    let sha = f.git(&["rev-parse", "stash@{0}"]).trim().to_string();
    arbor_core::branch::stash_rename(&git(), f.path(), 0, "renamed").unwrap();
    let g = Graph::load(f.path(), &LayoutOptions::default()).unwrap();
    let rows = g.rows(0, 10).unwrap();
    let stash = rows.iter().find(|r| r.sha == sha).unwrap();
    assert_eq!(stash.summary, "On main: renamed");
}

#[test]
fn empty_repository_has_no_rows() {
    let f = Fixture::new();
    let g = Graph::load(f.path(), &LayoutOptions::default()).unwrap();
    assert!(g.is_empty());
    assert_eq!(g.head_row, None);
}

#[test]
fn edges_connect_every_parent() {
    let (f, _) = branchy();
    let g = Graph::load(f.path(), &LayoutOptions::default()).unwrap();
    // Following edges band by band from each commit must reach each of its parents' lanes.
    for (i, node) in g.nodes.iter().enumerate() {
        for &p in &node.parents {
            let mut lanes = vec![node.lane];
            for band in i..p as usize {
                let next: Vec<u16> = g
                    .edges(band)
                    .iter()
                    .filter(|e| lanes.contains(&e.0))
                    .map(|e| e.1)
                    .collect();
                lanes = next;
            }
            assert!(
                lanes.contains(&g.nodes[p as usize].lane),
                "row {i} does not reach parent row {p}"
            );
        }
    }
}

/// Run with `cargo test --release -p arbor-core --test graph -- --ignored --nocapture`
/// after `pnpm fixtures commits-100k`.
#[test]
#[ignore = "needs the generated commits-100k fixture; run in release"]
fn large_fixture_loads_fast() {
    let path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/fixtures/commits-100k");
    let _ = tracing_subscriber::fmt().with_env_filter("info").try_init();
    let started = std::time::Instant::now();
    let g = Graph::load(&path, &LayoutOptions::default()).unwrap();
    let load = started.elapsed();
    let started = std::time::Instant::now();
    let first = g.rows(0, 2000).unwrap();
    let rows = started.elapsed();
    println!(
        "rows={} refs={} max_lanes={} load={load:?} first_2000_rows={rows:?}",
        g.len(),
        g.refs.len(),
        g.max_lanes
    );
    assert!(g.len() >= 100_000);
    assert_eq!(first.len(), 2000);
    let started = std::time::Instant::now();
    let q = arbor_core::search::parse("commit 99").unwrap();
    let found = arbor_core::search::search(&g, &common::git(), &path, &q).unwrap();
    let first_search = started.elapsed();
    let started = std::time::Instant::now();
    arbor_core::search::search(&g, &common::git(), &path, &q).unwrap();
    println!(
        "search hits={} first={first_search:?} cached={:?}",
        found.len(),
        started.elapsed()
    );
}

#[test]
fn searches_by_text_author_type_file_change_and_date() {
    use arbor_core::search::{parse, search};
    let (f, _) = branchy();
    let g = common::git();
    let graph = Graph::load(f.path(), &LayoutOptions::default()).unwrap();
    let find = |q: &str| -> Vec<String> {
        let rows = search(&graph, &g, f.path(), &parse(q).unwrap()).unwrap();
        let all = graph.rows(0, graph.len()).unwrap();
        rows.iter()
            .map(|&r| all[r as usize].summary.clone())
            .collect()
    };
    assert_eq!(find("c1"), ["C1"]);
    assert_eq!(find("message:c"), ["C2", "C1"]);
    assert_eq!(find("author:fixture type:merge"), ["M"]);
    assert_eq!(find("@me").len(), 6);
    assert_eq!(find("file:c.txt"), ["C2", "C1"]);
    assert_eq!(find("change:2"), ["C2"]);
    assert_eq!(find("before:2000-01-01"), Vec::<String>::new());
    assert_eq!(find("after:2000-01-01").len(), 6);
    let sha = graph.rows(0, 1).unwrap()[0].sha.clone();
    assert_eq!(find(&format!("sha:{}", &sha[..7])), ["D"]);
}

#[test]
fn writes_a_commit_graph_once_and_respects_the_config() {
    use arbor_core::graph::ensure_commit_graph;
    let (f, _) = branchy();
    let g = common::git();
    assert!(ensure_commit_graph(&g, f.path()).unwrap());
    assert!(f.path().join(".git/objects/info/commit-graph").exists());
    assert!(
        !ensure_commit_graph(&g, f.path()).unwrap(),
        "already present"
    );
    // The graph still loads identically with the cache in place.
    let graph = Graph::load(f.path(), &LayoutOptions::default()).unwrap();
    assert_eq!(graph.len(), 6);

    let (other, _) = branchy();
    other.git(&["config", "core.commitGraph", "false"]);
    assert!(!ensure_commit_graph(&g, other.path()).unwrap());
    assert!(!other.path().join(".git/objects/info/commit-graph").exists());
}
