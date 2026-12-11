// What GitHub knows about the open issues of the repository the focused pane is in, read
// with `gh` (its own login) in one GraphQL query per 100 issues, and the ways to group them.
// The only writes to GitHub are an issue's labels (setPriority, addLabel, removeLabel, and
// createLabel for a label the repository lacks) and its title and body (editIssue).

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

// The GitHub repository of a git root: `owner/name`, or null (with gh's error) when it is not on GitHub.
export async function repoOf(root, on) {
  const view = await exec("gh", ["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"], { cwd: root, on, timeout: TIMEOUT });
  return { repo: view.code === 0 ? view.stdout.trim() || null : null, error: view.code === 0 ? null : (view.stderr || view.stdout).trim() };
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

async function gh(args, root, on) {
  const r = await exec("gh", args, { cwd: root, on, timeout: TIMEOUT });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `gh exited ${r.code}`);
  return r.stdout;
}

// The priority labels the panel reads, with the look a repository gets when it lacks one.
export const PRIORITY_LABELS = [
  { name: "priority:P0", color: "b60205", description: "Urgent: breaks things or blocks other work" },
  { name: "priority:P1", color: "d93f0b", description: "High: next in the current line of work" },
  { name: "priority:P2", color: "fbca04", description: "Medium: when its turn comes" },
  { name: "priority:P3", color: "c2e0c6", description: "Low: when there is time, or still an idea" },
];

export const isPriority = name => /^priority:P[0-3]$/i.test(name);

// Every label of a repository: [{ name, color: "#rrggbb", description }].
export async function listLabels(repo, root, on) {
  const out = await gh(["api", "--paginate", `repos/${repo}/labels?per_page=100`, "--jq", ".[] | {name, color, description}"], root, on);
  return out.split("\n").filter(Boolean).map(line => JSON.parse(line)).map(l => ({ ...l, color: `#${l.color}` }));
}

// Colors a new label gets, picked by its name so the same name always gets the same one.
const NEW_COLORS = ["0e8a16", "1d76db", "5319e7", "b60205", "d93f0b", "fbca04", "006b75", "c5def5", "bfd4f2", "e99695"];

export async function createLabel(repo, { name, color, description = "" }, root, on) {
  color ??= NEW_COLORS[[...name].reduce((h, c) => (h * 31 + c.codePointAt(0)) >>> 0, 7) % NEW_COLORS.length];
  await gh(["api", "-X", "POST", `repos/${repo}/labels`, "-f", `name=${name}`, "-f", `color=${color}`, "-f", `description=${description}`], root, on);
  return { name, color: `#${color}`, description };
}

export async function addLabel(repo, number, name, root, on) {
  await gh(["api", "-X", "POST", `repos/${repo}/issues/${number}/labels`, "-f", `labels[]=${name}`], root, on);
}

export async function removeLabel(repo, number, name, root, on) {
  await gh(["api", "-X", "DELETE", `repos/${repo}/issues/${number}/labels/${encodeURIComponent(name)}`], root, on);
}

// Make `priority` (0-3, or null for none) the issue's only priority label. The labels are read
// from GitHub first, so a label someone added since the panel last read the issue is kept.
export async function setPriority(repo, number, priority, root, on) {
  const now = JSON.parse(await gh(["api", `repos/${repo}/issues/${number}/labels?per_page=100`, "--jq", "[.[].name]"], root, on));
  const want = priority === null ? null : PRIORITY_LABELS[priority];
  if (want && !now.includes(want.name)) {
    const has = await exec("gh", ["api", `repos/${repo}/labels/${encodeURIComponent(want.name)}`], { cwd: root, on, timeout: TIMEOUT });
    if (has.code !== 0) await createLabel(repo, want, root, on);
    await addLabel(repo, number, want.name, root, on);
  }
  for (const name of now.filter(x => isPriority(x) && x !== want?.name)) await removeLabel(repo, number, name, root, on);
}

const sameText = (a, b) => (a ?? "").replace(/\r\n/g, "\n").trim() === (b ?? "").replace(/\r\n/g, "\n").trim();

// Change an issue's title and body. `base` is what they were when editing started: if GitHub
// has something else now, someone changed it meanwhile and nothing is written.
export async function editIssue(repo, number, { title, body }, base, root, on) {
  const now = JSON.parse(await gh(["api", `repos/${repo}/issues/${number}`, "--jq", "{title, body}"], root, on));
  if (!sameText(now.title, base.title) || !sameText(now.body, base.body)) {
    throw new Error("This issue was changed on GitHub after you started editing. Copy your text, cancel, refresh, and edit again.");
  }
  await gh(["api", "-X", "PATCH", `repos/${repo}/issues/${number}`, "-f", `title=${title}`, "-f", `body=${body}`], root, on);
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
