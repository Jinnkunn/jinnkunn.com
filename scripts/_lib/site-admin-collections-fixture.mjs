import { SITE_COMPONENT_DEFINITIONS } from "../../packages/content-core/src/component-registry.ts";
import { parseCollectionDraft } from "../../app/site-admin/site-admin-collection-draft.ts";
import { publicationSnapshot, publicationReview } from "../../lib/shared/publication-snapshot.mjs";
import { describePublicationChange } from "../../lib/shared/publication-review-details.ts";
import { contentInventory } from "../../lib/shared/content-inventory.ts";
import { publicationValidation } from "../../lib/shared/publication-validation.ts";
import { publicationCandidate, publicationScopeOptions } from "../../lib/shared/publication-scope.ts";
import matter from "gray-matter";

const INITIAL_SOURCES = {
  news: '---\ntitle: News\n---\n\n<NewsEntry entryId="news-one" date="2026-10-01">\n\nInitial news body.\n\n</NewsEntry>\n',
  teaching: '---\ntitle: Teaching\n---\n<TeachingEntry entryId="teaching-one" term="2026/27 Fall Term" period="Sep 2026 - Dec 2026" role="Instructor" courseCode="CSCI1000" courseName="Fixture course" />\n',
  works: '---\ntitle: Works\n---\n<WorksEntry entryId="recent-one" category="recent" role="Intern" affiliation="QA Labs" period="Nov 2025 - Now">\nRecent body.\n</WorksEntry>\n<WorksEntry entryId="past-one" category="passed" role="Analyst" affiliation="QA Labs" period="Jan 2024 - Dec 2024">\nPast body.\n</WorksEntry>\n',
  publications: `---\ntitle: Publications\n---\n<PublicationsEntry data='${JSON.stringify({ entryId: "pub-one", title: "Fixture paper", year: "2026", labels: ["conference"], authorsRich: [{ name: "Chen, Jinkun", isSelf: true, url: "https://example.test/author" }] })}' />\n`,
};
export const COURSE_PAGE = {
  slug: "teaching/demo1234/2027-fall", href: "/pages/teaching/demo1234/2027-fall", title: "Fixture course page", version: "fixture",
  course: { code: "DEMO 1234", term: "Fall 2027", school: "Example University" },
};
// The lookup finds this one paper. It answers every other identifier with a timeout.
export const LOOKUP_PAPER = {
  source: "arXiv", title: "Looked-up paper", authors: ["Lovelace, Ada", "Chen, Jinkun"], year: "2026",
  venue: "arXiv preprint", venueType: "Preprint", url: "", doiUrl: "", arxivUrl: "https://arxiv.org/abs/2612.00001",
  abstract: "Looked-up abstract with $x^2$.\n\nSecond paragraph.",
};
const FILES = ["Fixture slides.pdf", "Fixture photo.png"].map((filename) => ({
  key: `uploads/${filename}`, url: `https://files.example.test/${encodeURIComponent(filename)}`, filename, size: 2048,
  contentType: filename.endsWith(".pdf") ? "application/pdf" : "image/png", version: "fixture", uploadedAt: "2026-10-26T12:00:00Z",
  usageVerified: true, references: [],
}));
const POST_SLUG = "mobile-fixture";
const POST_PATH = `posts/${POST_SLUG}.mdx`;

// This transport never forwards admin requests. Saves and releases live only in memory.
export function createCollectionsFixture({ includePost = false, pages = [] } = {}) {
  const saved = new Map(Object.entries(INITIAL_SOURCES));
  if (includePost) saved.set(POST_PATH, '---\ntitle: Mobile fixture post\ndate: "2026-10-01"\ndraft: false\n---\n\nInitial mobile post body.\n\nSecond paragraph.\n');
  const published = new Map(saved);
  const versions = new Map([...saved.keys()].map((name) => [name, 1]));
  const failures = new Map();
  const beforeRead = new Map();
  const writes = [];
  const unexpected = [];
  const jobs = [];
  let releaseSnapshot = null;
  let runnerOnline = true;
  let calendarSync;
  const snapshot = (from) => publicationSnapshot(Object.fromEntries([...from].map(([name, body]) => [name === POST_PATH ? name : `components/${name}.mdx`, body])));
  const entries = (name) => parseCollectionDraft(name, saved.get(name)).value.items;
  const summaries = () => Object.fromEntries(SITE_COMPONENT_DEFINITIONS.map((def) => [def.name, {
    count: entries(def.name).length, entryLabel: def.entryLabel, rows: [], source: saved.get(def.name),
  }]));
  const pending = () => [...saved].some(([name, source]) => published.get(name) !== source);
  const activeJob = () => jobs.find((job) => ["running", "queued"].includes(job.status)) || null;
  const summary = () => ({
    generatedAt: new Date().toISOString(),
    site: { name: "Isolated Collections QA", environment: "staging", runtime: "fixture" },
    now: { text: "", context: "", location: "", updatedAt: "", historyCount: 0 },
    calendar: { eventCount: 0, generatedAt: "", rangeStartsAt: "", rangeEndsAt: "", sync: calendarSync },
    content: { posts: includePost ? 1 : 0, pages: 0 },
    source: { storeKind: "d1", branch: "main", codeSha: "fixture", contentSha: "fixture", pendingDeploy: pending(), deployableVersionReady: true },
    release: {
      headline: activeJob() ? "Publishing" : pending() ? "Release needed" : "Up to date",
      detail: "Isolated test transport", runningJob: activeJob(), latestJob: jobs[0] || null,
      runners: runnerOnline ? [{ agentId: "fixture-runner", status: "idle", lastSeenAt: Date.now() }] : [],
      recommendedAction: { kind: activeJob() ? "watch-release" : pending() ? "smart-release" : "noop", label: "Publish", destructive: false },
    },
  });
  function changeRemotely(name, source) { saved.set(name, source); versions.set(name, versions.get(name) + 1); }
  function read(name) {
    const change = beforeRead.get(name);
    beforeRead.delete(name);
    if (change) changeRemotely(name, change(saved.get(name)));
    return name === POST_PATH ? postDetail() : detail(name);
  }
  function detail(name) {
    const definition = SITE_COMPONENT_DEFINITIONS.find((def) => def.name === name);
    return { name, title: definition.label, href: definition.primaryRoute, definition,
      source: saved.get(name), version: `fixture-${versions.get(name)}`, summary: summaries()[name] };
  }
  function postDetail() {
    const source = saved.get(POST_PATH);
    const { data, content } = matter(source);
    return { slug: POST_SLUG, title: data.title, href: `/blog/${POST_SLUG}`, dateIso: data.date, draft: data.draft,
      source, body: content.trim(), frontmatter: data, frontmatterKeys: Object.keys(data), version: `fixture-${versions.get(POST_PATH)}` };
  }
  function completeRelease(status = "succeeded", failurePhase) {
    const job = activeJob();
    if (!job) throw new Error("No fixture release is active");
    Object.assign(job, { status, finishedAt: Date.now(), error: status === "failed" ? "Fixture publish failed" : "" });
    if (status === "succeeded") {
      for (const [path, source] of Object.entries(releaseSnapshot.sources)) published.set(path === POST_PATH ? path : path.slice(11, -4), source);
      job.result = { verifiedPublicationSha: releaseSnapshot.sha };
    } else if (failurePhase) job.result = { failurePhase };
  }
  async function handle(route) {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    const json = (data, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
    if (req.method() === "GET") {
      if (path === "/api/site-admin/publication-review") {
        const draft = snapshot(saved), baseline = snapshot(published), scope = url.searchParams.get("scope") || "all";
        let current;
        try { current = publicationCandidate(draft, baseline, scope); }
        catch (error) { return json({ error: error.message }, 409); }
        const review = publicationReview(current, baseline);
        return json({ ...review, scope, availableScopes: publicationScopeOptions(draft, baseline), pendingChangeCount: publicationReview(draft, baseline).changes.length,
          validation: publicationValidation(current.sources), inventory: contentInventory(current.sources, Object.fromEntries(Object.keys(current.sources).map((path) => [path, Date.now()]))), changes: review.changes.map((change) => ({ ...change, details: describePublicationChange(change, current, baseline) })) });
      }
      if (path === "/api/site-admin/mobile/summary") return json({ summary: summary() });
      if (path === "/api/site-admin/status") return json({ source: { storeKind: "db", pendingDeploy: null } });
      if (path === "/api/site-admin/home") return json({ data: { title: "Home", bodyMdx: "Fixture home" }, sourceVersion: { fileSha: "fixture" } });
      if (path === "/api/site-admin/now") return json({ data: { current: { text: "", context: "", location: "", updatedAt: "" }, updates: [] }, sourceVersion: { fileSha: "fixture" } });
      if (path === "/api/site-admin/posts") return json({ count: includePost ? 1 : 0, posts: includePost ? [postDetail()] : [] });
      if (includePost && path === `/api/site-admin/posts/${POST_SLUG}`) return json(read(POST_PATH));
      if (path === "/api/site-admin/pages") return json({ count: pages.length, pages });
      if (path === "/api/site-admin/pages/tree") return json({ slugs: [], sourceVersion: { fileSha: "fixture" } });
      if (path === "/api/site-admin/routes") return json({ protectedRoutes: [], sourceVersion: { protectedRoutesSha: "fixture" } });
      if (path === "/api/site-admin/assets") return json({ assets: FILES });
      if (path === "/api/site-admin/versions") return json({ path: url.searchParams.get("path"), sourceVersion: { fileSha: "fixture" }, sessions: [], hasOlder: false });
      if (path === "/api/site-admin/components") return json({ components: SITE_COMPONENT_DEFINITIONS, summaries: summaries(), usage: {} });
      const name = path.match(/^\/api\/site-admin\/components\/([^/]+)$/)?.[1];
      if (saved.has(name)) return json(read(name));
      if (path === "/api/site-admin/release-jobs") return json({ jobs, runners: { agents: summary().release.runners, queuedCount: jobs.filter((job) => job.status === "queued").length, runningCount: jobs.filter((job) => job.status === "running").length } });
    }
    if (req.method() === "PATCH") {
      if (includePost && path === `/api/site-admin/posts/${POST_SLUG}`) {
        const body = req.postDataJSON();
        writes.push({ name: POST_PATH, ...body });
        if (failures.has(POST_PATH)) return json({ error: "Fixture save unavailable" }, failures.get(POST_PATH));
        if (body.version !== postDetail().version) return json({ error: "Fixture version conflict" }, 409);
        saved.set(POST_PATH, body.source); versions.set(POST_PATH, versions.get(POST_PATH) + 1);
        return json({ ok: true, version: postDetail().version });
      }
      const name = path.match(/^\/api\/site-admin\/components\/([^/]+)$/)?.[1];
      if (saved.has(name)) {
        const body = req.postDataJSON();
        writes.push({ name, ...body });
        if (failures.has(name)) return json({ error: failures.get(name) === 409 ? "Fixture changed elsewhere" : "Fixture save unavailable" }, failures.get(name));
        if (body.version !== detail(name).version) return json({ error: "Fixture version conflict" }, 409);
        saved.set(name, body.source); versions.set(name, versions.get(name) + 1);
        return json({ ok: true, version: detail(name).version });
      }
    }
    if (req.method() === "POST" && ["/api/site-admin/release-jobs", "/api/site-admin/release-jobs/smart"].includes(path)) {
      const review = req.postDataJSON()?.request || {};
      const baseline = snapshot(published);
      const reviewed = review.reviewSnapshotSha;
      if (review.reviewBaselineSha && review.reviewBaselineSha !== baseline.sha) return json({ error: "Live content changed after this review." }, 409);
      let current;
      try { current = publicationCandidate(snapshot(saved), baseline, review.reviewScope || "all"); }
      catch (error) { return json({ error: error.message }, 409); }
      const validation = publicationValidation(current.sources);
      if (validation.blockers.length) return json({ error: "Saved drafts need attention before publication.", code: "PUBLICATION_VALIDATION_FAILED", issues: validation.blockers }, 422);
      if (reviewed !== undefined && reviewed !== current.sha) return json({ error: "Saved content changed after this review. Review the latest changes before publishing." }, 409);
      releaseSnapshot = current;
      const now = Date.now();
      const job = { id: `fixture-job-${jobs.length + 1}`, target: "staging", status: runnerOnline ? "running" : "queued",
        action: "publish-content-staging", script: "publish:content:staging", phase: runnerOnline ? "verify" : "queued",
        createdAt: now, updatedAt: now, startedAt: runnerOnline ? now : null, finishedAt: null };
      jobs.unshift(job);
      return json({ job, wake: { configured: true, ok: runnerOnline, ...(runnerOnline ? {} : { error: "Fixture runner offline" }) } });
    }
    if (req.method() === "POST" && path === "/api/site-admin/publication-lookup") {
      return req.postDataJSON().id === "2612.00001" ? json({ ok: true, data: { paper: LOOKUP_PAPER } })
        : json({ ok: false, code: "PUBLICATION_LOOKUP_TIMEOUT", error: "Crossref did not answer in time." }, 504);
    }
    unexpected.push(`${req.method()} ${path}`);
    return json({ error: "Unconfigured fixture request; network forwarding is forbidden" }, 503);
  }
  return { handle, saved, published, writes, unexpected, jobs, failures, entries, completeRelease,
    setRunnerOnline(value) { runnerOnline = value; },
    setCalendarSync(value) { calendarSync = value; },
    changeRemotely,
    /** Another window that saves right before this text is read the next time. */
    changeBeforeNextRead(name, change) { beforeRead.set(name, change); } };
}
