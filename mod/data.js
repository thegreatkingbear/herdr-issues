// What GitHub knows about the open issues of the repository the focused pane is in, read
// with `gh` (its own login) in one GraphQL query per 100 issues, and the ways to group them.
// Nothing here changes anything on GitHub.

import { exec } from "herdr";

const TIMEOUT = 30000;
const PAGES = 5;

const QUERY = `query($owner:String!,$name:String!,$cursor:String){repository(owner:$owner,name:$name){
issues(first:100,after:$cursor,states:OPEN,orderBy:{field:UPDATED_AT,direction:DESC}){
pageInfo{hasNextPage endCursor}
nodes{number title url body createdAt updatedAt
comments{totalCount}
assignees(first:5){nodes{login}}
labels(first:30){nodes{name color}}
blockedBy(first:30){nodes{number state title}}
blocking(first:30){nodes{number state title}}
parent{number title state}
subIssuesSummary{total completed}
}}}}`;

// The repository of a folder: `owner/name`, or null when it is not on GitHub.
export async function repoOf(cwd, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
  if (top.code !== 0) return { root: null, repo: null };
  const root = top.stdout.trim();
  const view = await exec("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], { cwd: root, on, timeout: TIMEOUT });
  return { root, repo: view.code === 0 ? view.stdout.trim() || null : null, error: view.code === 0 ? null : (view.stderr || view.stdout).trim() };
}

export async function fetchIssues(repo, root, on) {
  const [owner, name] = repo.split("/");
  const all = [];
  let cursor = null;
  for (let page = 0; page < PAGES; page++) {
    const args = ["api", "graphql", "-f", `query=${QUERY}`, "-F", `owner=${owner}`, "-F", `name=${name}`];
    if (cursor) args.push("-F", `cursor=${cursor}`);
    const r = await exec("gh", args, { cwd: root, on, timeout: TIMEOUT });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `gh exited ${r.code}`);
    const issues = JSON.parse(r.stdout)?.data?.repository?.issues;
    if (!issues) throw new Error("GitHub returned no issues");
    all.push(...issues.nodes.map(normalize));
    if (!issues.pageInfo.hasNextPage) break;
    cursor = issues.pageInfo.endCursor;
  }
  return all;
}

function normalize(n) {
  const labels = n.labels.nodes.map(l => ({ name: l.name, color: `#${l.color}` }));
  const names = labels.map(l => l.name);
  const p = names.map(x => /^priority:P([0-3])$/i.exec(x)).find(Boolean);
  return {
    number: n.number,
    title: n.title,
    url: n.url,
    body: (n.body ?? "").trim(),
    created: Date.parse(n.createdAt),
    updated: Date.parse(n.updatedAt),
    comments: n.comments.totalCount,
    assignees: n.assignees.nodes.map(a => a.login),
    labels,
    names,
    priority: p ? Number(p[1]) : null,
    areas: names.filter(x => x.startsWith("area:")),
    types: names.filter(x => TYPE_ORDER.includes(x)),
    blockedBy: n.blockedBy.nodes.filter(d => d.state === "OPEN"),
    blockedByDone: n.blockedBy.nodes.filter(d => d.state !== "OPEN").length,
    blocking: n.blocking.nodes.filter(d => d.state === "OPEN"),
    parent: n.parent,
    sub: n.subIssuesSummary?.total ? n.subIssuesSummary : null,
  };
}

// The order the type labels are shown in (the repository's own type labels, AGENTS.md D629).
export const TYPE_ORDER = ["bug", "test-failure", "verification", "balance", "performance", "feature", "tech-debt", "idea", "inbox"];

// Release work and things that are broken go first, then what holds up the most other work.
function weight(i) {
  return (i.priority ?? 4) * 100
    - (i.names.includes("release") ? 20 : 0)
    - (i.names.includes("bug") || i.names.includes("test-failure") ? 10 : 0)
    - Math.min(9, i.blocking.length * 3);
}

export function sorted(list) {
  return [...list].sort((a, b) => weight(a) - weight(b) || b.updated - a.updated);
}

export const VIEWS = [
  { id: "priority", label: "Priority" },
  { id: "flow", label: "Flow" },
  { id: "area", label: "Area" },
  { id: "type", label: "Type" },
];

// Groups for a view: [{ id, title, hint?, issues }], empty groups left out.
export function grouped(view, issues) {
  const by = (keys, pick, title, rest) => {
    const groups = keys.map(k => ({ id: k, title: title(k), issues: [] }));
    const other = { id: "_none", title: rest, issues: [] };
    for (const i of issues) {
      const ks = pick(i);
      if (!ks.length) other.issues.push(i);
      for (const k of ks) {
        let g = groups.find(x => x.id === k);
        if (!g) groups.push(g = { id: k, title: title(k), issues: [] });
        g.issues.push(i);
      }
    }
    return [...groups, other].filter(g => g.issues.length).map(g => ({ ...g, issues: sorted(g.issues) }));
  };
  if (view === "priority") {
    return by(["P0", "P1", "P2", "P3"], i => i.priority === null ? [] : [`P${i.priority}`],
      k => ({ P0: "P0 · Urgent", P1: "P1 · High", P2: "P2 · Medium", P3: "P3 · Low" })[k], "No priority");
  }
  if (view === "area") {
    const areas = [...new Set(issues.flatMap(i => i.areas))].sort();
    return by(areas, i => i.areas, k => k.slice(5), "No area");
  }
  if (view === "type") {
    return by(TYPE_ORDER, i => i.types, k => k, "No type");
  }
  // flow: what can start now, what waits on a decision, what waits on other issues.
  const blocked = issues.filter(i => i.blockedBy.length);
  const deciding = issues.filter(i => !i.blockedBy.length && i.names.includes("needs-decision"));
  const ready = issues.filter(i => !i.blockedBy.length && !i.names.includes("needs-decision"));
  return [
    { id: "ready", title: "Ready to start", issues: sorted(ready) },
    { id: "decide", title: "Needs decision", issues: sorted(deciding) },
    { id: "blocked", title: "Waiting on other issues", issues: sorted(blocked) },
  ].filter(g => g.issues.length);
}

export function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return `${Math.floor(s / (86400 * 30))}mo ago`;
}
