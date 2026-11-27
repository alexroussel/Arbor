//! Commit graph: history walk (gix) and lane layout.
//!
//! The whole history is walked once and laid out in memory; the frontend then pulls rows
//! by range. Ordering is git's `--date-order` (children always before parents, otherwise
//! newest first). Layout rules:
//!
//! - lane 0 is reserved for the first-parent chain of the pinned branch (HEAD by default);
//! - a commit's first parent continues in the same lane, so first-parent history is straight;
//! - freed lanes are reused (leftmost free lane first);
//! - each lane keeps the color it was given when it was opened.

use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap, HashSet};
use std::path::Path;
use std::time::Instant;

use gix::ObjectId;
use serde::Serialize;

use crate::{Error, Result};

/// Number of lane colors in the palette (`packages/ui/src/lanes.ts`).
pub const PALETTE_SIZE: u16 = 12;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum NodeKind {
    Commit,
    Merge,
    Stash,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum RefKind {
    Local,
    Remote,
    Tag,
    Stash,
}

/// A line segment in the band between a row and the next one: `(from_lane, to_lane, color)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Edge(pub u16, pub u16, pub u16);

#[derive(Debug, Clone)]
pub struct Node {
    pub id: ObjectId,
    /// Row indices of the parents that are part of the graph.
    pub parents: Vec<u32>,
    pub time: i64,
    pub lane: u16,
    pub color: u16,
    pub kind: NodeKind,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct GraphRef {
    /// Full name, e.g. `refs/heads/main`.
    pub name: String,
    /// Display name, e.g. `main`, `origin/main`, `v1.0`, `stash@{0}`.
    pub short: String,
    pub kind: RefKind,
    pub row: u32,
    /// Checked-out branch (or detached HEAD target for the `HEAD` pseudo-ref).
    pub is_head: bool,
    /// Remote name for remote branches.
    pub remote: Option<String>,
    /// Stash message for stash entries.
    pub message: Option<String>,
    /// Left out of the graph (hidden, or not soloed): `row` is meaningless.
    pub hidden: bool,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct GraphRow {
    pub sha: String,
    pub lane: u16,
    pub color: u16,
    pub kind: NodeKind,
    pub parents: Vec<u32>,
    /// Segments drawn between this row and the next.
    pub edges: Vec<Edge>,
    pub summary: String,
    pub author_name: String,
    pub author_email: String,
    /// Author time, seconds since the Unix epoch.
    pub author_time: i64,
}

#[derive(Debug, Clone, Default)]
pub struct LayoutOptions {
    /// Full ref name whose first-parent chain gets lane 0 (defaults to HEAD).
    pub pinned: Option<String>,
    /// Full ref names left out of the graph (their history too, unless reachable otherwise).
    /// An entry ending with `/` covers a namespace (`refs/remotes/`, `refs/tags/`), and
    /// `refs/stash` hides every stash.
    pub hidden: Vec<String>,
    /// When not empty, only these branches (plus the checked-out one) are walked.
    pub solo: Vec<String>,
}

impl LayoutOptions {
    /// Whether the ref `name` is drawn. The checked-out branch always is.
    fn shows(&self, name: &str, head_branch: Option<&str>) -> bool {
        if head_branch == Some(name) {
            return true;
        }
        // An entry ending with `/` hides a whole namespace, e.g. `refs/tags/`.
        if self
            .hidden
            .iter()
            .any(|h| h == name || (h.ends_with('/') && name.starts_with(h.as_str())))
        {
            return false;
        }
        if self.solo.is_empty() {
            return true;
        }
        let is_branch = name.starts_with("refs/heads/") || name.starts_with("refs/remotes/");
        // Tags stay labelled when their commit is visible, but never pull in history.
        !is_branch || self.solo.iter().any(|s| s == name)
    }

    /// Whether the history behind the ref `name` is walked.
    fn walks(&self, name: &str, head_branch: Option<&str>) -> bool {
        self.shows(name, head_branch)
            && (self.solo.is_empty()
                || head_branch == Some(name)
                || self.solo.iter().any(|s| s == name))
    }
}

/// Fully laid out history of a repository.
pub struct Graph {
    repo: gix::ThreadSafeRepository,
    pub nodes: Vec<Node>,
    pub refs: Vec<GraphRef>,
    pub head_row: Option<u32>,
    pub head_branch: Option<String>,
    pub max_lanes: u16,
    /// Edges of row `i` are `edges[edge_start[i]..edge_start[i + 1]]`.
    edges: Vec<Edge>,
    edge_start: Vec<u32>,
    index: HashMap<ObjectId, u32>,
    pub elapsed_ms: u64,
    /// Lower-cased commit metadata, built on the first search.
    search_index: std::sync::OnceLock<Vec<SearchEntry>>,
}

/// Searchable metadata of one row (lower-cased).
#[derive(Debug, Clone)]
pub struct SearchEntry {
    pub sha: String,
    pub message: String,
    pub name: String,
    pub email: String,
    /// Author time, seconds since the Unix epoch.
    pub time: i64,
}

impl std::fmt::Debug for Graph {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Graph")
            .field("rows", &self.nodes.len())
            .field("refs", &self.refs.len())
            .field("max_lanes", &self.max_lanes)
            .finish()
    }
}

fn walk_error(e: impl std::fmt::Display) -> Error {
    Error::Storage(format!("history walk failed: {e}"))
}

struct RawCommit {
    id: ObjectId,
    parents: Vec<ObjectId>,
    time: i64,
    kind: NodeKind,
}

/// Heap entry for the date-order topological sort: newest first, then discovery order.
#[derive(PartialEq, Eq)]
struct Ready {
    time: i64,
    seq: std::cmp::Reverse<u32>,
    idx: u32,
}

impl Ord for Ready {
    fn cmp(&self, other: &Self) -> Ordering {
        self.time
            .cmp(&other.time)
            .then_with(|| self.seq.cmp(&other.seq))
    }
}

impl PartialOrd for Ready {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Graph {
    /// Walks every branch, remote branch, tag, HEAD and stash of the repository at `path`.
    pub fn load(path: &Path, opts: &LayoutOptions) -> Result<Self> {
        let started = Instant::now();
        let mut repo = gix::open(path).map_err(|_| Error::NotARepository(path.to_path_buf()))?;
        repo.object_cache_size_if_unset(64 * 1024 * 1024);

        // --- refs -------------------------------------------------------------------------
        let head_branch = repo
            .head_name()
            .ok()
            .flatten()
            .map(|n| n.as_bstr().to_string());
        let head_id = repo.head_id().ok().map(|id| id.detach());
        let mut tips: Vec<(String, ObjectId)> = Vec::new();
        let platform = repo.references().map_err(walk_error)?;
        for reference in platform.all().map_err(walk_error)? {
            let Ok(mut reference) = reference else {
                continue;
            };
            let name = reference.name().as_bstr().to_string();
            let wanted = name.starts_with("refs/heads/")
                || (name.starts_with("refs/remotes/") && !name.ends_with("/HEAD"))
                || name.starts_with("refs/tags/");
            if !wanted {
                continue;
            }
            let Ok(id) = reference.peel_to_id() else {
                continue;
            };
            let id = id.detach();
            // Tags may point at trees or blobs; keep commits only.
            let is_commit = repo
                .find_header(id)
                .map(|h| h.kind() == gix::object::Kind::Commit)
                .unwrap_or(false);
            if is_commit {
                tips.push((name, id));
            }
        }

        // --- stashes (newest first) -------------------------------------------------------
        let stashes_shown = opts.shows("refs/stash", None);
        let mut stashes: Vec<(ObjectId, String)> = Vec::new();
        if let Ok(Some(stash_ref)) = repo.try_find_reference("refs/stash") {
            let mut log = stash_ref.log_iter();
            if let Ok(Some(lines)) = log.rev() {
                for line in lines.flatten() {
                    stashes.push((line.new_oid, line.message.to_string()));
                }
            }
        }

        // --- history walk -----------------------------------------------------------------
        let mut walk_tips: Vec<ObjectId> = tips
            .iter()
            .filter(|(name, _)| opts.walks(name, head_branch.as_deref()))
            .map(|(_, id)| *id)
            .collect();
        walk_tips.extend(head_id);
        walk_tips.sort();
        walk_tips.dedup();

        let mut raw: Vec<RawCommit> = Vec::new();
        if !walk_tips.is_empty() {
            let walk = repo
                .rev_walk(walk_tips)
                .sorting(gix::revision::walk::Sorting::ByCommitTime(
                    gix::traverse::commit::simple::CommitTimeOrder::NewestFirst,
                ))
                .all()
                .map_err(walk_error)?;
            for info in walk {
                let info = info.map_err(walk_error)?;
                raw.push(RawCommit {
                    id: info.id,
                    parents: info.parent_ids.iter().copied().collect(),
                    time: info.commit_time.unwrap_or(0),
                    kind: NodeKind::Commit,
                });
            }
        }
        let known: HashSet<ObjectId> = raw.iter().map(|c| c.id).collect();
        for (id, _) in stashes.iter().filter(|_| stashes_shown) {
            if known.contains(id) {
                continue;
            }
            let Ok(commit) = repo.find_commit(*id) else {
                continue;
            };
            // Only the base commit is shown; index/untracked helper commits stay hidden.
            let Some(base) = commit.parent_ids().next().map(|p| p.detach()) else {
                continue;
            };
            if !known.contains(&base) {
                continue;
            }
            let time = commit.time().map(|t| t.seconds).unwrap_or(0);
            raw.push(RawCommit {
                id: *id,
                parents: vec![base],
                time,
                kind: NodeKind::Stash,
            });
        }

        let walked_ms = started.elapsed().as_millis() as u64;
        let order = date_order(&raw);

        // --- pinned first-parent chain ----------------------------------------------------
        let pinned_tip = match &opts.pinned {
            Some(name) => tips.iter().find(|(n, _)| n == name).map(|(_, id)| *id),
            None => head_id,
        };
        let by_id: HashMap<ObjectId, usize> =
            raw.iter().enumerate().map(|(i, c)| (c.id, i)).collect();
        let mut chain: HashSet<ObjectId> = HashSet::new();
        let mut cursor = pinned_tip;
        while let Some(id) = cursor {
            if !chain.insert(id) {
                break;
            }
            cursor = by_id
                .get(&id)
                .and_then(|&i| raw[i].parents.first().copied());
        }

        // --- layout -----------------------------------------------------------------------
        let mut index: HashMap<ObjectId, u32> = HashMap::with_capacity(order.len());
        for (row, &i) in order.iter().enumerate() {
            index.insert(raw[i].id, row as u32);
        }
        let mut nodes: Vec<Node> = order
            .iter()
            .map(|&i| {
                let c = &raw[i];
                let kind = if c.kind == NodeKind::Stash {
                    NodeKind::Stash
                } else if c.parents.len() > 1 {
                    NodeKind::Merge
                } else {
                    NodeKind::Commit
                };
                Node {
                    id: c.id,
                    parents: c
                        .parents
                        .iter()
                        .filter_map(|p| index.get(p).copied())
                        .collect(),
                    time: c.time,
                    lane: 0,
                    color: 0,
                    kind,
                }
            })
            .collect();
        let in_chain: Vec<bool> = nodes.iter().map(|n| chain.contains(&n.id)).collect();
        let (edges, edge_start, max_lanes) = layout(&mut nodes, &in_chain);

        // --- ref labels -------------------------------------------------------------------
        let mut refs: Vec<GraphRef> = Vec::new();
        for (name, id) in &tips {
            let shown = opts.shows(name, head_branch.as_deref());
            let row = match index.get(id) {
                Some(&row) if shown => row,
                // Hidden branches stay listed (so the user can show them again); other
                // refs whose commit is not drawn have nothing to point at.
                _ if !shown => 0,
                _ => continue,
            };
            let (kind, short, remote) = if let Some(s) = name.strip_prefix("refs/heads/") {
                (RefKind::Local, s.to_string(), None)
            } else if let Some(s) = name.strip_prefix("refs/remotes/") {
                let remote = s.split('/').next().map(str::to_string);
                (RefKind::Remote, s.to_string(), remote)
            } else {
                let s = name.strip_prefix("refs/tags/").unwrap_or(name);
                (RefKind::Tag, s.to_string(), None)
            };
            refs.push(GraphRef {
                is_head: head_branch.as_deref() == Some(name.as_str()),
                name: name.clone(),
                short,
                kind,
                row,
                remote,
                message: None,
                hidden: !shown,
            });
        }
        for (n, (id, message)) in stashes.iter().enumerate() {
            // Hidden stashes stay listed (row unused); visible ones need their node.
            let row = match index.get(id) {
                Some(&row) if stashes_shown => row,
                _ if !stashes_shown => 0,
                _ => continue,
            };
            refs.push(GraphRef {
                name: format!("refs/stash@{{{n}}}"),
                short: format!("stash@{{{n}}}"),
                kind: RefKind::Stash,
                row,
                is_head: false,
                remote: None,
                message: Some(message.clone()),
                hidden: !stashes_shown,
            });
        }
        refs.sort_by(|a, b| {
            a.row
                .cmp(&b.row)
                .then_with(|| ref_rank(a).cmp(&ref_rank(b)))
        });

        let head_row = head_id.and_then(|id| index.get(&id).copied());
        let elapsed_ms = started.elapsed().as_millis() as u64;
        tracing::info!(
            rows = nodes.len(),
            refs = refs.len(),
            max_lanes,
            walked_ms,
            elapsed_ms,
            "graph loaded"
        );
        Ok(Self {
            repo: repo.into_sync(),
            nodes,
            refs,
            head_row,
            head_branch: head_branch.map(|b| b.trim_start_matches("refs/heads/").to_string()),
            max_lanes,
            edges,
            edge_start,
            index,
            elapsed_ms,
            search_index: std::sync::OnceLock::new(),
        })
    }

    /// Metadata of every row for searching; decoded once, then cached.
    pub fn search_index(&self) -> Result<&[SearchEntry]> {
        if let Some(index) = self.search_index.get() {
            return Ok(index);
        }
        let repo = self.repo.to_thread_local();
        let mut entries = Vec::with_capacity(self.nodes.len());
        for node in &self.nodes {
            let commit = repo.find_commit(node.id).map_err(walk_error)?;
            let (name, email, time) = match commit.author() {
                Ok(sig) => (
                    sig.name.to_string().to_lowercase(),
                    sig.email.to_string().to_lowercase(),
                    sig.time().map(|t| t.seconds).unwrap_or(node.time),
                ),
                Err(_) => (String::new(), String::new(), node.time),
            };
            entries.push(SearchEntry {
                sha: node.id.to_string(),
                message: commit.message_raw_sloppy().to_string().to_lowercase(),
                name,
                email,
                time,
            });
        }
        let _ = self.search_index.set(entries);
        Ok(self.search_index.get().expect("just set"))
    }

    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    pub fn row_of(&self, id: &ObjectId) -> Option<u32> {
        self.index.get(id).copied()
    }

    pub fn edges(&self, row: usize) -> &[Edge] {
        let start = self.edge_start[row] as usize;
        let end = self.edge_start[row + 1] as usize;
        &self.edges[start..end]
    }

    /// Rows `start..start + count` with their commit metadata.
    pub fn rows(&self, start: usize, count: usize) -> Result<Vec<GraphRow>> {
        let repo = self.repo.to_thread_local();
        let end = (start + count).min(self.nodes.len());
        let mut out = Vec::with_capacity(end.saturating_sub(start));
        for row in start..end {
            let node = &self.nodes[row];
            let commit = repo.find_commit(node.id).map_err(walk_error)?;
            let (author_name, author_email, author_time) = match commit.author() {
                Ok(sig) => (
                    sig.name.to_string(),
                    sig.email.to_string(),
                    sig.time().map(|t| t.seconds).unwrap_or(node.time),
                ),
                Err(_) => (String::new(), String::new(), node.time),
            };
            // A stash shows its stash-list message (which a rename changes), not the
            // message of the commit git created for it.
            let stash_message = (node.kind == NodeKind::Stash)
                .then(|| {
                    self.refs
                        .iter()
                        .find(|r| r.kind == RefKind::Stash && r.row as usize == row)
                        .and_then(|r| r.message.clone())
                })
                .flatten();
            let summary = stash_message.unwrap_or_else(|| {
                commit
                    .message_raw_sloppy()
                    .to_string()
                    .lines()
                    .find(|l| !l.trim().is_empty())
                    .unwrap_or("")
                    .trim()
                    .to_string()
            });
            out.push(GraphRow {
                sha: node.id.to_string(),
                lane: node.lane,
                color: node.color,
                kind: node.kind,
                parents: node.parents.clone(),
                edges: self.edges(row).to_vec(),
                summary,
                author_name,
                author_email,
                author_time,
            });
        }
        Ok(out)
    }
}

/// Histories at least this long get a commit-graph file written in the background.
pub const COMMIT_GRAPH_THRESHOLD: usize = 5_000;

/// Writes git's commit-graph cache (`git commit-graph write --reachable`) when the repository
/// has none, unless `core.commitGraph` is `false`. The file is the same cache `git gc` and
/// `git maintenance` maintain; it makes history walks about 3× faster. Returns whether a
/// file was written. See ADR-012.
pub fn ensure_commit_graph(git: &crate::git_exec::Git, repo: &Path) -> Result<bool> {
    let disabled = git
        .command(["config", "--bool", "--get", "core.commitGraph"])
        .cwd(repo)
        .run()
        .map(|o| o.stdout.trim() == "false")
        .unwrap_or(false);
    if disabled {
        return Ok(false);
    }
    let objects = git
        .command(["rev-parse", "--git-path", "objects/info"])
        .cwd(repo)
        .run()?
        .stdout;
    let info = repo.join(objects.trim());
    if info.join("commit-graph").exists() || info.join("commit-graphs").exists() {
        return Ok(false);
    }
    git.command(["commit-graph", "write", "--reachable"])
        .cwd(repo)
        .run()?;
    Ok(true)
}

fn ref_rank(r: &GraphRef) -> u8 {
    match (r.is_head, r.kind) {
        (true, _) => 0,
        (_, RefKind::Local) => 1,
        (_, RefKind::Remote) => 2,
        (_, RefKind::Tag) => 3,
        (_, RefKind::Stash) => 4,
    }
}

/// Kahn's algorithm with a newest-first priority queue (git's `--date-order`).
fn date_order(raw: &[RawCommit]) -> Vec<usize> {
    let pos: HashMap<ObjectId, usize> = raw.iter().enumerate().map(|(i, c)| (c.id, i)).collect();
    let mut children = vec![0u32; raw.len()];
    for c in raw {
        for p in &c.parents {
            if let Some(&pi) = pos.get(p) {
                children[pi] += 1;
            }
        }
    }
    let mut heap = BinaryHeap::new();
    for (i, c) in raw.iter().enumerate() {
        if children[i] == 0 {
            heap.push(Ready {
                time: c.time,
                seq: std::cmp::Reverse(i as u32),
                idx: i as u32,
            });
        }
    }
    let mut order = Vec::with_capacity(raw.len());
    while let Some(Ready { idx, .. }) = heap.pop() {
        let i = idx as usize;
        order.push(i);
        for p in &raw[i].parents {
            if let Some(&pi) = pos.get(p) {
                children[pi] -= 1;
                if children[pi] == 0 {
                    heap.push(Ready {
                        time: raw[pi].time,
                        seq: std::cmp::Reverse(pi as u32),
                        idx: pi as u32,
                    });
                }
            }
        }
    }
    order
}

#[derive(Clone, Copy)]
struct Lane {
    /// Row of the commit this lane is waiting for.
    target: u32,
    color: u16,
}

/// Assigns lanes and colors in place and returns the edges per row.
fn layout(nodes: &mut [Node], in_chain: &[bool]) -> (Vec<Edge>, Vec<u32>, u16) {
    let reserve_zero = in_chain.iter().any(|&c| c);
    let mut lanes: Vec<Option<Lane>> = Vec::new();
    let mut edges: Vec<Edge> = Vec::with_capacity(nodes.len() * 2);
    let mut edge_start: Vec<u32> = Vec::with_capacity(nodes.len() + 1);
    let mut next_color: u16 = 1;
    let mut max_lanes: u16 = 1;
    // Edges of the previous band whose end lane must be patched once this row's lane is known.
    let mut pending: Vec<usize> = Vec::new();

    let free_lane = |lanes: &mut Vec<Option<Lane>>, chain: bool| -> usize {
        if chain {
            if lanes.is_empty() {
                lanes.push(None);
            }
            return 0;
        }
        let first = usize::from(reserve_zero);
        if lanes.len() < first {
            lanes.resize(first, None);
        }
        match lanes.iter().skip(first).position(Option::is_none) {
            Some(p) => p + first,
            None => {
                lanes.push(None);
                lanes.len() - 1
            }
        }
    };

    for row in 0..nodes.len() {
        let r = row as u32;
        let chain = in_chain[row];
        let expecting: Vec<usize> = lanes
            .iter()
            .enumerate()
            .filter(|(_, l)| l.is_some_and(|l| l.target == r))
            .map(|(k, _)| k)
            .collect();

        let (lane, color) = if chain {
            // Lane 0 may hold a line waiting for an older commit (a merge above the pinned
            // branch reaching deep into it): move that line aside, patching the band above.
            if let Some(occupant) = lanes.first().copied().flatten() {
                if occupant.target != r {
                    let k = {
                        let first = 1;
                        match lanes.iter().skip(first).position(Option::is_none) {
                            Some(p) => p + first,
                            None => {
                                lanes.push(None);
                                lanes.len() - 1
                            }
                        }
                    };
                    lanes[k] = Some(occupant);
                    lanes[0] = None;
                    if let Some(&band) = edge_start.last() {
                        for e in &mut edges[band as usize..] {
                            if e.1 == 0 && e.2 == occupant.color {
                                e.1 = k as u16;
                            }
                        }
                    }
                }
            }
            (free_lane(&mut lanes, true), 0)
        } else if let Some(&k) = expecting.first() {
            (k, lanes[k].map(|l| l.color).unwrap_or(0))
        } else {
            let k = free_lane(&mut lanes, false);
            let c = next_color;
            next_color = next_color % (PALETTE_SIZE - 1) + 1;
            (k, c)
        };
        for &k in &expecting {
            lanes[k] = None;
        }
        // Lines from the previous band that ended on this commit now curve into its lane.
        for &e in &pending {
            edges[e].1 = lane as u16;
        }
        pending.clear();
        nodes[row].lane = lane as u16;
        nodes[row].color = color;

        // Open lanes for parents.
        let parents = nodes[row].parents.clone();
        let mut sources: Vec<(usize, usize)> = Vec::new(); // (lane, from_lane) opened at this row
        let mut merge_into: Vec<(usize, u16)> = Vec::new(); // merge edges into existing lanes
        for (pi, &p) in parents.iter().enumerate() {
            if pi == 0 {
                lanes[lane] = Some(Lane { target: p, color });
                sources.push((lane, lane));
                continue;
            }
            if let Some(k) = lanes.iter().position(|l| l.is_some_and(|l| l.target == p)) {
                merge_into.push((k, lanes[k].map(|l| l.color).unwrap_or(color)));
                continue;
            }
            let zero = in_chain[p as usize] && lanes.first().copied().flatten().is_none();
            let k = free_lane(&mut lanes, zero);
            let c = if zero {
                0
            } else {
                let c = next_color;
                next_color = next_color % (PALETTE_SIZE - 1) + 1;
                c
            };
            lanes[k] = Some(Lane {
                target: p,
                color: c,
            });
            sources.push((k, lane));
        }
        while lanes.last().is_some_and(Option::is_none) {
            lanes.pop();
        }
        max_lanes = max_lanes.max(lanes.len() as u16).max(lane as u16 + 1);

        // Band below this row.
        edge_start.push(edges.len() as u32);
        let next = r + 1;
        for (k, l) in lanes.iter().enumerate() {
            let Some(l) = l else { continue };
            let from = sources
                .iter()
                .find(|(lk, _)| *lk == k)
                .map(|(_, f)| *f)
                .unwrap_or(k);
            if l.target == next {
                pending.push(edges.len());
            }
            edges.push(Edge(from as u16, k as u16, l.color));
        }
        for (k, c) in merge_into {
            if lanes[k].is_some_and(|l| l.target == next) {
                pending.push(edges.len());
            }
            edges.push(Edge(lane as u16, k as u16, c));
        }
    }
    edge_start.push(edges.len() as u32);
    (edges, edge_start, max_lanes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(parents: Vec<u32>) -> Node {
        Node {
            id: ObjectId::null(gix::hash::Kind::Sha1),
            parents,
            time: 0,
            lane: 0,
            color: 0,
            kind: NodeKind::Commit,
        }
    }

    #[test]
    fn linear_history_stays_in_lane_zero() {
        let mut nodes = vec![node(vec![1]), node(vec![2]), node(vec![])];
        let (edges, start, max) = layout(&mut nodes, &[true, true, true]);
        assert!(nodes.iter().all(|n| n.lane == 0 && n.color == 0));
        assert_eq!(max, 1);
        assert_eq!(
            &edges[start[0] as usize..start[1] as usize],
            &[Edge(0, 0, 0)]
        );
        assert_eq!(start[2], start[3], "root has no edge below");
    }

    #[test]
    fn merge_opens_side_lane_and_frees_it() {
        // 0: merge(1, 2)   1: main   2: feature   3: base
        let mut nodes = vec![node(vec![1, 2]), node(vec![3]), node(vec![3]), node(vec![])];
        let (edges, start, max) = layout(&mut nodes, &[true, true, false, true]);
        assert_eq!(nodes[0].lane, 0);
        assert_eq!(nodes[1].lane, 0);
        assert_eq!(nodes[2].lane, 1);
        assert_eq!(nodes[3].lane, 0);
        assert_eq!(max, 2);
        // Fork from the merge commit into lane 1.
        assert!(edges[start[0] as usize..start[1] as usize].contains(&Edge(0, 1, nodes[2].color)));
        // Feature lane joins back into lane 0 above the base.
        assert!(edges[start[2] as usize..start[3] as usize].contains(&Edge(1, 0, nodes[2].color)));
    }

    #[test]
    fn freed_lanes_are_reused() {
        // Two unrelated side branches, one after the other, both fit in lane 1.
        // 0: m2(1, 2) 1: m1(3, 4)... built so that the first side lane closes before the second opens.
        let mut nodes = vec![
            node(vec![1, 2]), // 0 merge A
            node(vec![3]),    // 1 main
            node(vec![3]),    // 2 side A
            node(vec![4, 5]), // 3 merge B
            node(vec![6]),    // 4 main
            node(vec![6]),    // 5 side B
            node(vec![]),     // 6 root
        ];
        let chain = [true, true, false, true, true, false, true];
        let (_, _, max) = layout(&mut nodes, &chain);
        assert_eq!(nodes[2].lane, 1);
        assert_eq!(nodes[5].lane, 1);
        assert_eq!(max, 2);
    }

    #[test]
    fn date_order_puts_children_first() {
        let id = |b: u8| ObjectId::from_bytes_or_panic(&[b; 20]);
        // Child has an older timestamp than its parent (clock skew).
        let raw = vec![
            RawCommit {
                id: id(1),
                parents: vec![id(2)],
                time: 10,
                kind: NodeKind::Commit,
            },
            RawCommit {
                id: id(2),
                parents: vec![],
                time: 50,
                kind: NodeKind::Commit,
            },
            RawCommit {
                id: id(3),
                parents: vec![id(2)],
                time: 30,
                kind: NodeKind::Commit,
            },
        ];
        let order = date_order(&raw);
        assert_eq!(order, vec![2, 0, 1]);
    }
}
