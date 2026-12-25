"use client";

import Link from "next/link";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from "react";
import { EMPTY_CONTENT_FORM, formFromEditablePayload, sourceForEditedContent, frontmatterString, publishedDocumentHref, restoreDocumentForm, type EditableContentForm, type EditableKind } from "./site-admin-document-model";

import { SiteAdminStatusPanel } from "@/components/site-admin/status/panel";
import { SaveButton } from "@/components/site-admin/save-button";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Card } from "@/components/ui/card";
import { LoadingState } from "@/components/ui/loading-state";
import { StatusNotice } from "@/components/ui/status-notice";
import type { ProtectedAccessMode } from "@/lib/shared/access";
import type { PublicationReview } from "@/lib/shared/publication-snapshot";
import { pageAccessPath } from "@/lib/shared/route-utils";
import type {
  SiteAdminHomeData,
  SiteAdminNowData,
  SiteAdminNowUpdate,
} from "@jinnkunn/contracts/api";
import {
  SITE_COMPONENT_DEFINITIONS,
  isSiteComponentName,
  type SiteComponentName,
} from "@jinnkunn/content-core/components";
import { coursePageTitle, courseSlug, type Course } from "@jinnkunn/content-core/course";
import type { DeletedItem } from "@/lib/site-admin/deleted-items";
import type { SiteAdminMobileSummary } from "@/lib/site-admin/mobile-summary";
import { calendarSyncReport } from "@/lib/shared/calendar-sync-status";
import {
  contentListPlaceholder,
  contentSaveEffects,
  countLabel,
  describeReleaseJob,
  entryCountLabel,
  editorialStatus,
  liveSyncStatus,
  visibilityLabel,
} from "./site-admin-console-model";
import {
  pageBreadcrumb,
  pagePathLabel,
  type PageTreeNode,
} from "./site-admin-page-tree-model";
import {
  buildSiteAdminReleaseProgress,
  selectActiveReleaseJob,
  type SiteAdminReleaseJobLike,
} from "@/lib/site-admin/release-progress";
import {
  SiteAdminConflictDialog,
  type SiteAdminConflict,
} from "./site-admin-conflict-dialog";
import {
  componentConflictDetail,
  componentEntryDomId,
  type ComponentGrouping,
} from "./site-admin-structured-collection-model";
import { createCollectionActions } from "./site-admin-collection-actions";
import { SiteAdminCollectionGroupDialog, type CollectionGroupEdit, type CollectionGroupChange } from "./site-admin-collection-group-dialog";
import { useSiteAdminDraftPersistence } from "./use-site-admin-draft-persistence";
import { useSiteAdminSingletonDraft } from "./use-site-admin-singleton-draft";
import { useSiteAdminNavigationGuard, type SiteAdminNavigationActions } from "./use-site-admin-navigation-guard";
import { SiteAdminNavigationDialog } from "./site-admin-navigation-dialog";
import { SiteAdminActionDialog } from "./site-admin-action-dialog";
import { useSiteAdminNewDocument } from "./use-site-admin-new-document";
import { hasNewDocumentEdits, newDocumentSlug, sourceForNewContent, type NewDocumentKind } from "./site-admin-new-document";
import { CourseNameFields, SiteAdminCourseEditor } from "./site-admin-course-editor";
import { EMPTY_COURSE } from "./site-admin-course-model";
import { useSiteAdminDocumentSession, type EditableDetail } from "./use-site-admin-document-session";
import { SiteAdminCollectionEditors } from "./site-admin-collection-editors";
import { SiteAdminHomeEditor } from "./site-admin-home-editor";
import { SiteAdminNowEditor } from "./site-admin-now-editor";
import { useSiteAdminWorkspaceLocation } from "./use-site-admin-workspace-location";
import { useSiteAdminReleaseMonitor, type ReleaseJobsPayload } from "./use-site-admin-release-monitor";
import { clearLocalDraft, readLocalDraft, requiresRecoveryReview } from "./site-admin-draft-storage";
import {
  collectionHistory as createCollectionHistory,
  commitCollectionDraft,
  parseCollectionDraft,
} from "./site-admin-collection-draft";
import {
  SiteAdminMediaLibrary,
  type SiteAdminAsset,
} from "./site-admin-media-library";
import { SiteAdminMarkdownEditor } from "./site-admin-markdown-editor";
import { SiteAdminPagePreview } from "./site-admin-page-preview";
import { SiteAdminContentNav, type ContentNavGroup } from "./site-admin-content-nav";
import { CONTENT_TASK_FILTERS, contentMatchesTask, type ContentTaskFilter } from "./site-admin-content-tasks";
import { useSiteAdminContentLibrary } from "./use-site-admin-content-library";
import { useSiteAdminCollectionDraft } from "./use-site-admin-collection-draft";
import { useCollectionDrag } from "./use-collection-drag";
import { useSiteAdminPublicationReview } from "./use-site-admin-publication-review";
import { SiteAdminPublicationReviewDialog } from "./site-admin-publication-review-dialog";
import { documentFieldProblems, documentDraftProblems } from "@/lib/shared/document-fields";
import { todayInHalifax } from "@/lib/shared/presentation-time";
import { SiteAdminAnnouncementsPanel } from "./site-admin-announcements-panel";
import { SiteAdminCalendarSync } from "./site-admin-calendar-sync";
import { SiteAdminMessages } from "./site-admin-messages";
import { SiteAdminPublishingProgress } from "./site-admin-publishing-progress";
import { SiteAdminPublicationStatus, SiteAdminPublishButton, type PublicationAttempt } from "./site-admin-publication-status";
import { changedCollectionEntries, editorPublicationAction } from "./site-admin-editor-publication";
import { SiteAdminSettingsPanel } from "./site-admin-settings-panel";
import { SiteAdminVersionHistory } from "./site-admin-version-history";
import { SiteAdminDeletedItems } from "./site-admin-deleted-items";
import { readJson, SiteAdminRequestError, writeJson } from "./site-admin-http";
import { SiteAdminPageAccess } from "./site-admin-page-access";
import styles from "./site-admin-dashboard.module.css";

type SourceVersion = {
  fileSha: string;
};

type HomePayload = {
  data: SiteAdminHomeData;
  sourceVersion: SourceVersion;
};

type NowPayload = {
  data: SiteAdminNowData;
  sourceVersion: SourceVersion;
};

type SummaryPayload = {
  summary: SiteAdminMobileSummary;
};

type PageListItem = {
  slug: string;
  href: string;
  title: string;
  description?: string;
  updatedIso?: string;
  draft?: boolean;
  wordCount?: number;
  readingMinutes?: number;
  course?: Pick<Course, "code" | "term" | "school">;
  version: string;
};

type PostListItem = {
  slug: string;
  href: string;
  title: string;
  dateIso?: string;
  dateText?: string;
  description?: string;
  draft?: boolean;
  tags?: string[];
  wordCount?: number;
  readingMinutes?: number;
  version: string;
};

type ComponentDefinition = {
  name: SiteComponentName;
  label: string;
  description: string;
  primaryRoute?: string;
  entryLabel?: string;
  embedTag?: string;
};

type ComponentSummary = {
  count?: number;
  source?: string;
  entryLabel?: string;
  rows?: { title: string; detail?: string; href?: string }[];
};

type PagesPayload = {
  count: number;
  pages: PageListItem[];
};

type PageTreePayload = {
  slugs: string[];
  sourceVersion: SourceVersion;
};

type PostsPayload = {
  count: number;
  posts: PostListItem[];
};

type ComponentsPayload = {
  components: ComponentDefinition[];
  summaries: Record<string, ComponentSummary>;
  usage: Record<string, unknown[]>;
};


type EditableSummary = {
  id: string;
  title: string;
  href: string;
  meta: string;
  draft?: boolean;
  version?: string;
  pending?: boolean;
  issueCount?: number;
  modifiedAt?: string | null;
  pinned?: boolean;
  course?: { code: string };
};

type EditableDetailPayload = {
  raw?: boolean;
  slug?: string;
  name?: string;
  href?: string;
  title?: string;
  dateIso?: string;
  dateText?: string;
  description?: string | null;
  updatedIso?: string;
  draft?: boolean;
  version: string;
  source: string;
  body?: string;
  frontmatter?: Record<string, unknown>;
  frontmatterKeys?: string[];
  definition?: ComponentDefinition;
  summary?: ComponentSummary;
};



type CreatePayload = {
  slug: string;
  href?: string;
  title?: string;
  version: string;
};

type MutationPayload = {
  version?: string;
};

type HomePostPayload = {
  sourceVersion: SourceVersion;
};

type Area =
  | "content"
  | "media"
  | "release"
  | "settings"
  | "home"
  | "now"
  | "announcements";
type ContentMode = "browse" | "edit" | "create";

type ComponentReturnTarget = {
  kind: "posts" | "pages";
  id: string;
  title: string;
  fromIndex?: boolean;
};

const COMPONENT_DEFINITIONS =
  SITE_COMPONENT_DEFINITIONS as readonly ComponentDefinition[];


function dateInputFromIso(value: string | undefined): string {
  if (!value) return todayInHalifax();
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return todayInHalifax();
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Halifax",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const read = (type: string) => parts.find((part) => part.type === type)?.value || "";
  return `${read("year")}-${read("month")}-${read("day")}`;
}

const BACKUP_STATE_LABELS = {
  "not-set-up": "Not set up",
  ok: "Current",
  failed: "Failed",
  overdue: "Overdue",
};

function formatWhen(value: string | number | undefined) {
  if (!value) return "Not available";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "America/Halifax",
  }).format(date);
}

const CHANGE_KIND_LABELS: Record<string, string> = { added: "New", deleted: "Removed", moved: "Moved" };

function formatTime(value: string) {
  return new Intl.DateTimeFormat("en", { timeStyle: "short", timeZone: "America/Halifax" }).format(new Date(value));
}

function shortSha(value: string | undefined) {
  return String(value || "").slice(0, 7) || "n/a";
}

function isUnauthorizedMessage(value: string) {
  return /\b(401|unauthorized)\b/i.test(value);
}






function componentDefinitionsFromPayload(
  payload: ComponentsPayload | null,
): readonly ComponentDefinition[] {
  return payload?.components?.length ? payload.components : COMPONENT_DEFINITIONS;
}

function componentSummaryFor(
  componentsPayload: ComponentsPayload | null,
  name: SiteComponentName,
): ComponentSummary | undefined {
  return componentsPayload?.summaries?.[name];
}

function findManagedComponentInBody(
  body: string,
  definitions: readonly ComponentDefinition[],
): ComponentDefinition | null {
  const source = String(body || "");
  return (
    definitions.find((definition) => {
      if (!definition.embedTag) return false;
      return new RegExp(`<${definition.embedTag}\\b`).test(source);
    }) ?? null
  );
}

function findManagedComponentForPage(
  page: PageListItem,
  definitions: readonly ComponentDefinition[],
): ComponentDefinition | null {
  return (
    definitions.find((definition) => {
      const route = definition.primaryRoute || `/${definition.name}`;
      return page.href === route || page.slug === definition.name;
    }) ?? null
  );
}

function encodePathSegments(value: string) {
  return value
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

function endpointFor(kind: EditableKind, id: string) {
  if (kind === "pages") return `/api/site-admin/pages/${encodePathSegments(id)}`;
  if (kind === "posts") return `/api/site-admin/posts/${encodeURIComponent(id)}`;
  return `/api/site-admin/components/${encodeURIComponent(id)}`;
}

function versionPathFor(kind: EditableKind, id: string): string {
  if (kind === "posts") return `content/posts/${id}.mdx`;
  if (kind === "pages") return `content/pages/${id}.mdx`;
  return `content/components/${id}.mdx`;
}

function titleForKind(kind: EditableKind | NewDocumentKind) {
  if (kind === "pages") return "Pages";
  if (kind === "courses") return "Courses";
  if (kind === "posts") return "Posts";
  return "Collections";
}

const KIND_NOUNS: Record<EditableKind | NewDocumentKind, string> = { posts: "post", pages: "page", components: "collection", courses: "course" };


function readScopedPublicationReview(scope: string, signal: AbortSignal) {
  return readJson<PublicationReview>(`/api/site-admin/publication-review?${new URLSearchParams({ scope })}`, { signal });
}

type ContentPublishAction =
  | "publish-content-staging"
  | "publish-content-production";

function contentPublishActionForBrowser(): ContentPublishAction | null {
  if (typeof window === "undefined") return null;
  const hostname = window.location.hostname.toLowerCase();
  if (hostname === "staging.jinkunchen.com") return "publish-content-staging";
  if (hostname === "jinkunchen.com" || hostname === "www.jinkunchen.com") {
    return "publish-content-production";
  }
  return null;
}

function toEditableDetail(
  kind: EditableKind,
  id: string,
  payload: EditableDetailPayload,
): EditableDetail {
  const title = payload.definition?.label || payload.title || id;
  const href =
    payload.href ||
    payload.definition?.primaryRoute ||
    (kind === "posts" ? `/blog/${id}` : kind === "pages" ? `/${id}` : "");
  // The bar above a collection counts its entries.
  const meta = kind === "components" ? "" : payload.dateText || (payload.updatedIso ? formatWhen(payload.updatedIso) : "");
  return {
    kind,
    id,
    raw: payload.raw,
    title,
    href: pageAccessPath(href),
    meta,
    version: payload.version,
    source: payload.source,
  };
}

/** A page without text, such as one that is made from other content, gets no count. */
function wordsLabel(count: number | undefined) {
  return count ? `${count} ${count === 1 ? "word" : "words"}` : "";
}

function contentItems(input: {
  kind: EditableKind;
  pages: PagesPayload | null;
  posts: PostsPayload | null;
  components: ComponentsPayload | null;
}): EditableSummary[] {
  if (input.kind === "pages") {
    const definitions = componentDefinitionsFromPayload(input.components);
    return (input.pages?.pages || []).map((item) => ({
      id: item.slug,
      // Every term of a course has the same title.
      title: item.course ? coursePageTitle(item.course, item.title || item.slug) : item.title || item.slug,
      course: item.course,
      href: pageAccessPath(item.href),
      meta: (() => {
        const managed = findManagedComponentForPage(item, definitions);
        if (managed) {
          return entryCountLabel(componentSummaryFor(input.components, managed.name)?.count);
        }
        return item.updatedIso ? formatWhen(item.updatedIso) : wordsLabel(item.wordCount);
      })(),
      draft: item.draft,
      version: item.version,
    }));
  }
  if (input.kind === "posts") {
    return (input.posts?.posts || []).map((item) => ({
      id: item.slug,
      title: item.title || item.slug,
      href: item.href,
      meta: item.dateText || item.dateIso || wordsLabel(item.wordCount),
      draft: item.draft,
      version: item.version,
    }));
  }
  return componentDefinitionsFromPayload(input.components).map((item) => {
    const summary = componentSummaryFor(input.components, item.name);
    return {
      id: item.name,
      title: item.label || item.name,
      href: item.primaryRoute || "",
      meta: entryCountLabel(summary?.count),
      version: "",
    };
  });
}

function isDeleteSupported(kind: EditableKind) {
  return kind === "pages" || kind === "posts";
}

export function SiteAdminWebConsole({ actor }: { actor: string }) {
  const [area, setArea] = useState<Area>("content");
  const [summary, setSummary] = useState<SiteAdminMobileSummary | null>(null);
  const [summaryError, setSummaryError] = useState("");
  const [home, setHome] = useState<HomePayload | null>(null);
  const [homeTitle, setHomeTitle] = useState("");
  const [homeBody, setHomeBody] = useState("");
  const [homeBaseline, setHomeBaseline] = useState("");
  const [now, setNow] = useState<NowPayload | null>(null);
  const [nowText, setNowText] = useState("");
  const [nowContext, setNowContext] = useState("");
  const [nowLocation, setNowLocation] = useState("");
  const [nowDate, setNowDate] = useState(todayInHalifax());
  const [nowBaseline, setNowBaseline] = useState("");
  const [editingHistoryId, setEditingHistoryId] = useState("");
  const [historyText, setHistoryText] = useState("");
  const [historyDate, setHistoryDate] = useState(todayInHalifax());
  const [pages, setPages] = useState<PagesPayload | null>(null);
  const [pageTreeOrder, setPageTreeOrder] = useState<string[]>([]);
  const [posts, setPosts] = useState<PostsPayload | null>(null);
  const [components, setComponents] = useState<ComponentsPayload | null>(null);
  const [, setKind] = useState<EditableKind>("posts");
  const [contentMode, setContentMode] = useState<ContentMode>("browse");
  const [componentSearch, setComponentSearch] = useState("");
  const [componentGrouping, setComponentGrouping] =
    useState<ComponentGrouping>("auto");
  const [componentExpandedIds, setComponentExpandedIds] = useState<string[]>([]);
  const [groupEdit, setGroupEdit] = useState<CollectionGroupEdit | null>(null);
  const [deletedItemsOpen, setDeletedItemsOpen] = useState(false);
  const removedCourseRef = useRef<{ id: string | undefined; course: Course } | null>(null);
  const teachingDefaultsRef = useRef(new Map<string, { role: string; period: string }>());
  const [componentReturnTarget, setComponentReturnTarget] =
    useState<ComponentReturnTarget | null>(null);
  const {
    selected, setSelected, sourceDraft, setSourceDraft, contentForm, setContentForm,
    contentFormBaseline, setContentFormBaseline, slugDraft, setSlugDraft,
    localAutosaveAt, setLocalAutosaveAt, recoveredDocumentNeedsReview, setRecoveredDocumentNeedsReview,
    contentSavedAt, setContentSavedAt, localDraftSnapshot, setLocalDraftSnapshot,
    selectionGateRef, selectionLoadingRef, selectedSourceDraftRef,
    updateContentField,
  } = useSiteAdminDocumentSession();
  const composer = useSiteAdminNewDocument(actor);
  const { kind: createKind, slug: createSlug, title: createTitle, description: createDescription, date: createDate, body: createBody, visible: createVisible } = composer.form;
  // The school of the last course is most likely the school of the next one.
  const createCourse = composer.form.course ?? { code: "", term: "", school: pages?.pages.findLast((page) => page.course?.school)?.course?.school ?? "" };
  const resolvedCreateSlug = newDocumentSlug(composer.form);
  const creatingRef = useRef(false);
  // True while a new course is being opened. The editor then shows its schedule.
  const opensAtScheduleRef = useRef(false);
  const localDocumentSource = useRef<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  // Separate from `saving`: only mutations that replace the document under the
  // editor (delete, rename, conflict resolve, version restore) may lock it.
  const [blockingMutation, setBlockingMutation] = useState(false);
  const [releaseSaving, setReleaseSaving] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [assetPickerTarget, setAssetPickerTarget] = useState<"cover" | "ogImage" | null>(null);
  const [conflict, setConflict] = useState<(SiteAdminConflict & {
    remote: EditableDetail;
    remotePayload: EditableDetailPayload;
  }) | null>(null);
  const [notice, setNotice] = useState("");
  const [warning, setWarning] = useState("");
  const [error, setError] = useState("");
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [pendingPublishCount, setPendingPublishCount] = useState(0);
  const [collectionPreviewOpen, setCollectionPreviewOpen] = useState(false);
  const [documentFocusRequest, setDocumentFocusRequest] = useState(0);
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);
  const [mediaRefresh, setMediaRefresh] = useState(0);
  const [publishRequest, setPublishRequest] = useState<{ document: string; entryId?: string } | null>(null);
  const savingContentRef = useRef(false);
  const savedContentRevisionRef = useRef(0);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [announcementDirty, setAnnouncementDirty] = useState(false);
  const [announcementSaving, setAnnouncementSaving] = useState(false);
  const settingsNavigationRef = useRef<SiteAdminNavigationActions | null>(null);
  const announcementNavigationRef = useRef<SiteAdminNavigationActions | null>(null);
  const navigationSaveRef = useRef<() => Promise<boolean>>(async () => false);
  const discardEditorDraftsRef = useRef<() => void>(() => {});
  const discardActiveDraftsRef = useRef<() => void>(() => {});
  const [singletonConflict, setSingletonConflict] = useState<(SiteAdminConflict & { kind: "home" | "now"; version: string }) | null>(null);
  const [releaseJobs, setReleaseJobs] = useState<SiteAdminReleaseJobLike[] | null>(
    null,
  );
  const [releaseJobsError, setReleaseJobsError] = useState("");
  const [publicationAttempt, setPublicationAttempt] = useState<PublicationAttempt | null>(null);
  const shellRef = useRef<HTMLElement>(null);
  const chromeRef = useRef<HTMLElement>(null);
  const collectionViewsRef = useRef(new Map<string, { search: string; grouping: ComponentGrouping; scroll?: number; expanded: string[] }>());
  const documentViewsRef = useRef(new Map<string, { search: string; scroll: number; task?: ContentTaskFilter }>());
  const saveSelectedContentRef = useRef<
    (options?: { quiet?: boolean }) => Promise<boolean | void>
  >(async () => {});
  const saveHomeRef = useRef<() => Promise<void>>(async () => {});
  const saveNowRef = useRef<() => Promise<void>>(async () => {});

  const { publicationReview, publicationReviewError, setPublicationReviewError, publicationReviewLoading, publishReviewOpen, setPublishReviewOpen, refreshPublicationReview } = useSiteAdminPublicationReview({
    read: (signal) => readJson<PublicationReview>("/api/site-admin/publication-review", { signal }),
    onCountChange: setPendingPublishCount,
  });
  const [publicationChoice, setPublicationChoice] = useState({ scope: "all", note: "" });
  function openPublicationReview(scope = "all", note = "") {
    setPublicationChoice({ scope, note });
    setPublishReviewOpen(true);
  }
  const rawPageItems = useMemo(() => contentItems({ kind: "pages", pages, posts, components }), [components, pages, posts]);
  const rawPostItems = useMemo(() => contentItems({ kind: "posts", pages, posts, components }), [components, pages, posts]);
  const collectionSources = useMemo(() => componentDefinitionsFromPayload(components).map(({ name, label }) =>
    ({ name, label, source: componentSummaryFor(components, name)?.source || "" })), [components]);
  const { documentKind, setDocumentKind, showCollectionIndex, setShowCollectionIndex, contentSearch, setContentSearch, contentTask, setContentTask, setCollapsedPageSlugs, contentPins, taskMetadata, pageItems, postItems, visibleItems, globalSearchItems, entryMatches, pageTree, collapsedPageSlugSet } = useSiteAdminContentLibrary({ actor, rawPages: rawPageItems, rawPosts: rawPostItems, collections: collectionSources, review: hasLoadedOnce ? publicationReview : null, pageTreeOrder });
  const { collectionHistory, setCollectionHistory, collectionBaseline, setCollectionBaseline, selectedComponentName, collectionDraft, collectionDraftRef, collectionSource, selectedTeachingDraft, selectedComponentIssues, componentBaselineFingerprints, componentSaveProblems, componentSaveBlocked, checkpointCollectionEdit, undo: undoCollection, redo: redoCollection } = useSiteAdminCollectionDraft(selected, sourceDraft);

  const refreshSummaryOnly = useCallback(async () => {
    try {
      const next = await readJson<SummaryPayload>("/api/site-admin/mobile/summary");
      setSummary(next.summary);
      setSummaryError("");
      return next.summary;
    } catch (err) {
      setSummaryError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, []);

  const { releaseActivity, watchRelease } = useSiteAdminReleaseMonitor({
    releaseRunning: summary?.release.recommendedAction.kind === "watch-release",
    readJobs: () => readJson<ReleaseJobsPayload>("/api/site-admin/release-jobs?limit=30"),
    refreshSummary: refreshSummaryOnly,
    onActivity: () => setSummaryError(""),
    onError: setSummaryError,
    onFinished: (outcome, coveredRevision, jobId) => {
      setPublicationAttempt((attempt) => attempt?.job.id === jobId ? { ...attempt, outcome } : attempt);
      if (outcome.state !== "succeeded") return;
      const verified = outcome.verifiedPublicationSha;
      const remaining = Math.max(0, savedContentRevisionRef.current - coveredRevision);
      if (verified) setNotice("Published.");
      else setWarning("The Mac mini finished, but did not confirm the public site. Look at the site before you publish again.");
      void refreshPublicationReview().then((review) => {
        if (!review) {
          if (remaining > 0) setPendingPublishCount((count) => Math.max(count, remaining));
        } else if (verified) {
          const pending = review.changes.length;
          setNotice(review.baselineSha !== verified ? "Published. The site has been published again since then."
            : pending ? `Published. ${pending} saved ${pending === 1 ? "change is" : "changes are"} not published yet.`
              : "Published. Everything you saved is on the public site.");
        }
      });
    },
  });

  function recordSavedContent() {
    savedContentRevisionRef.current += 1;
    setPendingPublishCount((current) => current + 1);
    void refreshPublicationReview();
  }

  /** All of a new document is new. What matters is whether visitors will see it. */
  function changeSummary({ kind, path, details }: PublicationReview["changes"][number]) {
    if (kind !== "added") return details?.summary;
    return publicationReview?.inventory?.some((item) => item.path === path && item.hidden) ? "Hidden" : "";
  }

  /** What the lists call a document that is only known by its file. */
  function documentName(path: string) {
    const [, folder, id] = /^(\w+)\/(.+)\.mdx$/.exec(path) ?? [];
    const title = folder === "components" ? componentDefinitions.find((item) => item.name === id)?.label
      : (folder === "posts" ? postItems : folder === "pages" ? pageItems : []).find((item) => item.id === id)?.title;
    return title || publicationReview?.changes.find((change) => change.path === path)?.title || path;
  }

  function publicationState(path: string) {
    const changed = verifiedReview?.changes.some((item) => item.path === path || item.oldPath === path);
    return { pending: Boolean(changed), live: Boolean(verifiedReview?.baselineSha && !changed && !originatingProgress && !unverifiedAttempt) };
  }

  useEffect(() => {
    if (!inspectorOpen) return;
    const panel = document.getElementById("site-admin-inspector");
    const trigger = document.getElementById("site-admin-inspector-trigger");
    if (!panel) return;

    const focusableSelector = [
      "a[href]",
      "button:not([disabled])",
      "input:not([disabled])",
      "textarea:not([disabled])",
      "select:not([disabled])",
      '[tabindex]:not([tabindex="-1"])',
    ].join(",");
    const focusFirst = () =>
      panel.querySelector<HTMLElement>("[data-inspector-close]")?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      // A window opened from the panel handles its own keys.
      if ((event.target as HTMLElement).closest("dialog")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        setInspectorOpen(false);
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = Array.from(
        panel.querySelectorAll<HTMLElement>(focusableSelector),
      ).filter((element) => element.offsetParent !== null);
      if (focusable.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    window.requestAnimationFrame(focusFirst);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      window.requestAnimationFrame(() => trigger?.focus());
    };
  }, [inspectorOpen]);

  const selectedContentKey = selected ? `${selected.kind}:${selected.id}` : "";
  const publicationOrigin = area === "content" ? `content:${selectedContentKey}` : area;
  const originatingAttempt = publicationAttempt?.origin === publicationOrigin ? publicationAttempt : null;

  useEffect(() => {
    const shell = shellRef.current;
    const chrome = chromeRef.current;
    if (!shell || !chrome) return;
    const measure = () => shell.style.setProperty("--admin-chrome-height", `${chrome.getBoundingClientRect().height}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(chrome);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!selectedContentKey) return;
    const atSchedule = opensAtScheduleRef.current;
    opensAtScheduleRef.current = false;
    const frame = window.requestAnimationFrame(() => {
      // A new course is shown at its schedule, which is the next thing to fill in.
      const schedule = atSchedule ? document.querySelector<HTMLElement>('[data-document-field="course.schedule"]') : null;
      if (!schedule) {
        document.getElementById("site-admin-editor-panel")?.scrollIntoView({
          block: "start",
        });
        return;
      }
      schedule.scrollIntoView({ block: "center" });
      schedule.querySelector<HTMLElement>("input,textarea,select")?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selectedContentKey]);

  const selectedPageParents = useMemo(
    () =>
      selected?.kind === "pages"
        ? pageBreadcrumb(selected.id, pageItems, selected.title).slice(0, -1)
        : [],
    [pageItems, selected],
  );
  const componentDefinitions = useMemo(
    () => componentDefinitionsFromPayload(components),
    [components],
  );
  const selectedManagedComponent = useMemo(() => {
    if (!selected || selected.kind !== "pages") return null;
    return findManagedComponentInBody(contentForm.body, componentDefinitions);
  }, [componentDefinitions, contentForm.body, selected]);
  const selectedManagedSummary = selectedManagedComponent
    ? componentSummaryFor(components, selectedManagedComponent.name)
    : undefined;
  const selectedComponentDefinition = selectedComponentName
    ? componentDefinitions.find((definition) => definition.name === selectedComponentName) || null
    : null;
  const release = summary?.release;
  const source = summary?.source;
  // Where content is kept in the database, only the live publication knows the
  // code it was built with. A row with nothing to show is left out.
  const liveBranch = (summary?.livePublication?.branch || source?.branch || "").trim();
  const liveCodeSha = (summary?.livePublication?.codeSha || source?.codeSha || "").trim();
  const activityReleaseJob = useMemo(
    () => (releaseActivity ? selectActiveReleaseJob(releaseActivity.jobs) : null),
    [releaseActivity],
  );
  const activeReleaseJob = releaseActivity
    ? activityReleaseJob
    : release?.runningJob ?? null;
  const activeReleaseJobs = releaseActivity?.jobs ??
    [release?.runningJob, release?.latestJob].filter(
      (job): job is SiteAdminReleaseJobLike => Boolean(job),
    );
  const activeReleaseRunners =
    releaseActivity?.runners.agents ?? release?.runners ?? [];
  const summaryGeneratedAt = Date.parse(summary?.generatedAt || "");
  const calendarSync = calendarSyncReport(summary?.calendar.sync, summaryGeneratedAt, formatWhen);
  const activeReleaseUpdatedAt = Number(
    activeReleaseJob?.updatedAt || activeReleaseJob?.createdAt || 0,
  );
  const releaseRunner = activeReleaseRunners[0];
  const releaseProgressNow = releaseActivity
    ? Date.now()
    : Number.isFinite(summaryGeneratedAt)
      ? summaryGeneratedAt
      : activeReleaseUpdatedAt;
  const releaseProgress = activeReleaseJob
    ? buildSiteAdminReleaseProgress({
        job: activeReleaseJob,
        jobs: activeReleaseJobs,
        runners: activeReleaseRunners,
        now: Number.isFinite(releaseProgressNow) ? releaseProgressNow : 0,
      })
    : release?.progress ?? null;
  const publicationJob = publicationAttempt && !publicationAttempt.outcome
    ? activeReleaseJobs.find((job) => job.id === publicationAttempt.job.id) ?? publicationAttempt.job
    : null;
  const publicationProgress = publicationJob ? buildSiteAdminReleaseProgress({
    job: publicationJob,
    jobs: activeReleaseJobs.length ? activeReleaseJobs : [publicationJob],
    runners: activeReleaseRunners,
    now: Number.isFinite(releaseProgressNow) ? releaseProgressNow : publicationJob.updatedAt,
  }) : null;
  const originatingProgress = originatingAttempt ? publicationProgress : null;
  const areaTitle =
    area === "media"
      ? "Media"
      : area === "release"
        ? "Publish"
        : area === "settings"
          ? "Settings"
          : "Content";
  const selectedIsStructured = !selected?.raw && (selected?.kind === "posts" || selected?.kind === "pages");
  const documentIssues = selectedIsStructured && selected && selected.kind !== "components" ? documentFieldProblems(contentForm, selected.kind) : [];
  const documentSaveIssues = selectedIsStructured && selected && selected.kind !== "components" ? documentDraftProblems(contentForm, selected.kind) : [];
  const selectedCourse = selectedIsStructured && selected?.kind === "pages" ? contentForm.course : null;
  const selectedSourceDraft = selected
    ? selectedIsStructured
      ? sourceForEditedContent(selected.kind, contentForm)
      : collectionSource
    : "";
  const selectedDirty = Boolean(
    selected &&
      (selectedIsStructured
        ? selectedSourceDraft !== contentFormBaseline
        : collectionDraft
          ? JSON.stringify(collectionDraft) !== collectionBaseline
          : selectedSourceDraft !== selected.source),
  );
  selectedSourceDraftRef.current = selectedSourceDraft;
  saveSelectedContentRef.current = saveSelectedContent;
  const homeDirty = Boolean(home && `${homeTitle}\n${homeBody}` !== homeBaseline);
  const nowComparable = `${nowText}\n${nowContext}\n${nowLocation}\n${nowDate}`;
  const nowDirty = Boolean(now && nowComparable !== nowBaseline);
  const createDirty = contentMode === "create" && hasNewDocumentEdits(composer.form);
  const editingExisting = selectedDirty || homeDirty || nowDirty || settingsDirty || announcementDirty;
  const hasUnsavedChanges = editingExisting || createDirty;
  const needsLeaveGuard = editingExisting || (createDirty && composer.storageFailed);
  const navigation = useSiteAdminNavigationGuard({
    dirty: needsLeaveGuard,
    saving: saving || settingsSaving || announcementSaving,
    save: () => navigationSaveRef.current(),
    discard: () => discardActiveDraftsRef.current(),
    error,
  });
  const selectedCourseSlug = selectedCourse ? courseSlug(selectedCourse.code, selectedCourse.term) : "";
  const slugDirty = Boolean(
    selected &&
      (selected.kind === "posts" || selected.kind === "pages") &&
      slugDraft.trim() &&
      slugDraft.trim() !== selected.id,
  );
  const releaseActionKind = release?.recommendedAction.kind;
  const releaseIsRunning =
    Boolean(activeReleaseJob) ||
    (!releaseActivity && releaseActionKind === "watch-release");
  const releaseIsQueued = activeReleaseJob?.status === "queued";
  const releaseRunnerOffline =
    releaseIsQueued && releaseProgress?.runnerState === "offline";
  // Autosave deliberately stops at the draft, so the console has to count the
  // saves itself rather than wait for the release summary to notice them.
  const statusChecking = (!summary && !summaryError) || (!publicationReview && !publicationReviewError);
  const liveSync = liveSyncStatus({
    releaseActionKind,
    pendingSaves: pendingPublishCount,
    releaseRunning: releaseIsRunning,
    checking: statusChecking,
  });
  const publishBlocked =
    releaseSaving ||
    releaseIsRunning;
  const selectedPublicationPath = selected ? versionPathFor(selected.kind, selected.id).slice("content/".length) : "";
  const verifiedReview = !publicationReviewLoading && !publicationReviewError ? publicationReview : null;
  const unpublishedChangeCount = publicationReview?.pendingChangeCount ?? publicationReview?.changes.length ?? 0;
  // Keep the review trigger mounted while its modal revalidates the snapshot.
  const reviewForControls = verifiedReview ?? (publishReviewOpen ? publicationReview : null);
  const lastReviewedChange = publicationReview?.changes.find(({ path, oldPath }) =>
    path === selectedPublicationPath || oldPath === selectedPublicationPath,
  );
  const selectedPublicationChange = reviewForControls ? lastReviewedChange : undefined;
  const documentLiveHref = useMemo(() => selected && selected.kind !== "components" && publicationReview?.baselineSha && !publicationReviewError
    ? publishedDocumentHref(selected.href, selected.source, lastReviewedChange) : "",
    [selected, lastReviewedChange, publicationReview?.baselineSha, publicationReviewError]);
  const collectionLiveHref = selected?.kind === "components" && publicationReview?.baselineSha && !publicationReviewError ? selected.href : "";
  const relatedPublicationChange = !selectedPublicationChange && verifiedReview?.changes.some(
    ({ details }) => selected?.href && details?.routes?.includes(selected.href),
  );
  const selectedEntryChanges = useMemo(() => selectedComponentName && selectedPublicationChange
    ? changedCollectionEntries(selectedComponentName, selectedPublicationChange) : null,
  [selectedComponentName, selectedPublicationChange]);
  const reviewScopes = useMemo(() => new Set(reviewForControls?.availableScopes?.map(({ id }) => id)), [reviewForControls]);
  const retryScope = originatingAttempt?.outcome?.state === "failed" || originatingAttempt?.outcome?.state === "canceled"
    ? originatingAttempt.scope : undefined;
  const documentLiveSync = selected && area === "content" ? liveSyncStatus({
    releaseActionKind: verifiedReview?.baselineSha && !selectedPublicationChange ? "noop" : undefined,
    pendingSaves: selectedPublicationChange ? 1 : 0,
    releaseRunning: Boolean(originatingProgress),
    checking: publicationReviewLoading,
  }) : liveSync;
  const unverifiedAttempt = originatingAttempt?.outcome?.state === "succeeded" && !originatingAttempt.outcome.verifiedPublicationSha;
  const localOnly = Boolean(localAutosaveAt && localDocumentSource.current === selectedSourceDraft);
  const documentStatus = editorialStatus({
    saving,
    localOnly, hidden: selectedIsStructured && contentForm.draft, queued: originatingProgress?.stage === "queued", unverified: unverifiedAttempt,
    blocked: componentSaveBlocked || documentSaveIssues.length > 0 || Boolean(conflict),
    dirty: selectedDirty,
    runnerOffline: area === "content" ? originatingProgress?.stage === "queued" && originatingProgress.runnerState === "offline" : releaseRunnerOffline,
    liveSync: documentLiveSync,
  });
  const liveStatusLabel = selectedDirty
    ? "Save before publishing"
    : releaseRunnerOffline
      ? "Mac mini offline"
    : releaseIsQueued
      ? "Waiting to publish"
    : releaseIsRunning
      ? "Publishing"
      : liveSync.label;
  const editorStatusAdvisory = componentSaveBlocked
    ? "Repair the source before saving. Recovery copy kept locally."
    : recoveredDocumentNeedsReview
    ? "Recovered edits are based on another version. Review them before saving the draft."
    : selectedDirty
    ? ""
    : relatedPublicationChange
      ? "A collection on this page has unpublished changes."
      : "";
  // A course lists these below its schedule.
  const openDocumentIssues = documentIssues.filter(({ field }) => !field.startsWith("course."));
  const selectedCollectionPage = selectedComponentDefinition
    ? pages?.pages.find((page) => findManagedComponentForPage(page, [selectedComponentDefinition])) : undefined;
  const backLabel = componentReturnTarget ? componentReturnTarget.fromIndex ? "Pages" : componentReturnTarget.title
    : selected ? titleForKind(selected.kind) : "";
  const selectedVisibility = visibilityLabel(contentForm.draft);
  async function refreshAll() {
    setLoading(true);
    setError("");
    setWarning("");
    if (hasLoadedOnce) setMediaRefresh((count) => count + 1);
    // It asks Cloudflare and takes longest. Nothing on this page waits for it.
    void refreshSummaryOnly();
    if (hasLoadedOnce) void refreshPublicationReview();
    const results = await Promise.allSettled([
      readJson<HomePayload>("/api/site-admin/home"),
      readJson<NowPayload>("/api/site-admin/now"),
      readJson<PagesPayload>("/api/site-admin/pages?drafts=1"),
      readJson<PageTreePayload>("/api/site-admin/pages/tree"),
      readJson<PostsPayload>("/api/site-admin/posts?drafts=1"),
      readJson<ComponentsPayload>("/api/site-admin/components"),
    ]);
    const failures: { scope: string; message: string }[] = [];
    const [
      homeResult,
      nowResult,
      pagesResult,
      pageTreeResult,
      postsResult,
      componentsResult,
    ] = results;

    if (homeResult.status === "fulfilled") {
      setHome(homeResult.value);
      setHomeTitle(homeResult.value.data.title || "");
      setHomeBody(homeResult.value.data.bodyMdx || "");
      setHomeBaseline(`${homeResult.value.data.title || ""}\n${homeResult.value.data.bodyMdx || ""}`);
    } else {
      failures.push({ scope: "Home", message: homeResult.reason?.message || "failed" });
    }

    if (nowResult.status === "fulfilled") {
      setNow(nowResult.value);
      setNowText(nowResult.value.data.current.text || "");
      setNowContext(nowResult.value.data.current.context || "");
      setNowLocation(nowResult.value.data.current.location || "");
      const nextNowDate = dateInputFromIso(nowResult.value.data.current.updatedAt);
      setNowDate(nextNowDate);
      setNowBaseline(
        `${nowResult.value.data.current.text || ""}\n${nowResult.value.data.current.context || ""}\n${nowResult.value.data.current.location || ""}\n${nextNowDate}`,
      );
    } else {
      failures.push({ scope: "Now", message: nowResult.reason?.message || "failed" });
    }

    if (pagesResult.status === "fulfilled") {
      setPages(pagesResult.value);
    } else {
      failures.push({ scope: "Pages", message: pagesResult.reason?.message || "failed" });
    }

    if (pageTreeResult.status === "fulfilled") {
      setPageTreeOrder(pageTreeResult.value.slugs);
    }

    if (postsResult.status === "fulfilled") {
      setPosts(postsResult.value);
    } else {
      failures.push({ scope: "Posts", message: postsResult.reason?.message || "failed" });
    }

    if (componentsResult.status === "fulfilled") {
      setComponents(componentsResult.value);
    } else {
      failures.push({
        scope: "Collections",
        message: componentsResult.reason?.message || "failed",
      });
    }

    if (failures.length > 0) {
      const authFailures = failures.filter((failure) =>
        isUnauthorizedMessage(failure.message),
      );
      const blockingFailures = failures.filter(
        (failure) => !isUnauthorizedMessage(failure.message),
      );
      if (authFailures.length > 0) {
        setWarning(
          authFailures.length === failures.length
            ? "Your browser session is signed in, but admin API access needs a fresh sign-in. Refresh the session if content does not load."
            : `Some admin data needs a fresh sign-in: ${authFailures
                .map((failure) => failure.scope)
                .join(", ")}.`,
        );
      }
      if (blockingFailures.length > 0) {
        setError(
          blockingFailures
            .map((failure) => `${failure.scope}: ${failure.message}`)
            .join(" · "),
        );
      }
    }
    setLoading(false);
    setHasLoadedOnce(true);
  }

  useEffect(() => {
    void refreshAll();
  }, []);

  const recoverySnapshot = useMemo(() => ({
    source: selectedSourceDraft,
    form: selectedIsStructured ? contentForm : undefined,
    collection: collectionDraft || undefined,
    baseVersion: selected?.version || "",
  }), [selectedSourceDraft, selectedIsStructured, contentForm, collectionDraft, selected?.version]);
  useSiteAdminDraftPersistence({
    kind: `${actor}:${selected?.kind || ""}`, id: selected?.id || "", dirty: selectedDirty, snapshot: recoverySnapshot,
    autosaveEnabled: area === "content" && contentMode !== "create" && !navigation.pending && !selected?.raw && !saving && !conflict && !componentSaveBlocked && documentSaveIssues.length === 0 && !recoveredDocumentNeedsReview,
    onSave: () => saveSelectedContentRef.current({ quiet: true }),
    onRecoverySaved: (at, stored) => { localDocumentSource.current = stored; setLocalAutosaveAt(at); setLocalDraftSnapshot(null); },
    onRecoveryFailure: () => setWarning("This browser could not keep a recovery copy. Save the draft before leaving."),
  });

  const homeForm = useMemo(() => ({ title: homeTitle, bodyMdx: homeBody }), [homeTitle, homeBody]);
  const nowForm = useMemo(() => ({ text: nowText, context: nowContext, location: nowLocation, date: nowDate }), [nowText, nowContext, nowLocation, nowDate]);
  const homeFormRef = useRef(homeForm); homeFormRef.current = homeForm;
  const nowFormRef = useRef(nowForm); nowFormRef.current = nowForm;
  const homePersistence = useSiteAdminSingletonDraft({
    kind: `${actor}:home`, id: "home", ready: Boolean(home), dirty: homeDirty,
    source: JSON.stringify(homeForm), form: homeForm, baseVersion: home?.sourceVersion.fileSha || "",
    enabled: area === "home" && !loading && !saving && !singletonConflict,
    pauseAutosave: navigation.pending,
    onSave: () => saveHome(), onRestore: (form) => { setHomeTitle(form.title); setHomeBody(form.bodyMdx); },
  });
  const nowPersistence = useSiteAdminSingletonDraft({
    kind: `${actor}:now`, id: "now", ready: Boolean(now), dirty: nowDirty,
    source: JSON.stringify(nowForm), form: nowForm, baseVersion: now?.sourceVersion.fileSha || "",
    enabled: area === "now" && !loading && !saving && !singletonConflict && Boolean(nowText.trim()),
    pauseAutosave: navigation.pending,
    onSave: () => saveNow(), onRestore: (form) => { setNowText(form.text); setNowContext(form.context); setNowLocation(form.location); setNowDate(form.date); },
  });
  saveHomeRef.current = async () => { await homePersistence.save(); };
  saveNowRef.current = async () => { await nowPersistence.save(); };
  navigationSaveRef.current = async () => {
    if (area === "settings") return await settingsNavigationRef.current?.save() ?? false;
    if (area === "announcements") return await announcementNavigationRef.current?.save() ?? false;
    if (area === "home") return homePersistence.save();
    if (area === "now") return nowPersistence.save();
    if (contentMode === "create") return createContent();
    return await saveSelectedContentRef.current() === true;
  };
  discardEditorDraftsRef.current = discardEditorDrafts;
  discardActiveDraftsRef.current = discardActiveDrafts;

  useEffect(() => {
    if (!needsLeaveGuard) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [needsLeaveGuard]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      if (saving || navigation.pending) return;
      if (contentMode === "create" && createDirty) {
        void navigationSaveRef.current();
      } else if (area === "home" && homeDirty) {
        void saveHomeRef.current();
      } else if (area === "now" && nowDirty) {
        void saveNowRef.current();
      } else if (selectedDirty) {
        void saveSelectedContentRef.current();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [area, contentMode, createDirty, homeDirty, nowDirty, saving, selectedDirty, navigation.pending]);

  function toggleSelectedVisibility() {
    setContentForm((current) => ({ ...current, draft: !current.draft }));
  }

  function setVersionRestoring(active: boolean) {
    setSaving(active);
    setBlockingMutation(active);
  }

  /**
   * Drops every editor draft. Confirming "discard" used to leave the draft in
   * state with the autosave timer still armed, so the edits were saved 1.6s
   * after the author said to throw them away.
   */
  function discardEditorDrafts() {
    settingsNavigationRef.current?.discard();
    announcementNavigationRef.current?.discard();
    if (selected && selectedDirty) clearLocalDraft(`${actor}:${selected.kind}`, selected.id);
    if (homeDirty) { homePersistence.dismiss(); homePersistence.resume(); }
    if (nowDirty) { nowPersistence.dismiss(); nowPersistence.resume(); }
    if (announcementDirty) clearLocalDraft(`${actor}:announcements`, "active");
    setSelected(null);
    setContentMode("browse");
    setSourceDraft("");
    setCollectionHistory(null);
    setCollectionBaseline("");
    setContentForm(EMPTY_CONTENT_FORM);
    setContentFormBaseline("");
    setSlugDraft("");
    setLocalAutosaveAt("");
    setRecoveredDocumentNeedsReview(false);
    setLocalDraftSnapshot(null);
    setComponentReturnTarget(null);
    setHomeTitle(home?.data.title || "");
    setHomeBody(home?.data.bodyMdx || "");
    setNowText(now?.data.current.text || "");
    setNowContext(now?.data.current.context || "");
    setNowLocation(now?.data.current.location || "");
    setNowDate(dateInputFromIso(now?.data.current.updatedAt));
  }

  function discardActiveDrafts() {
    settingsNavigationRef.current?.discard();
    announcementNavigationRef.current?.discard();
    if (selected && selectedDirty) {
      clearLocalDraft(`${actor}:${selected.kind}`, selected.id);
      setSourceDraft(selected.source);
      const form = formFromEditablePayload(selected.kind, selected.id, selected);
      setContentForm(form);
      setContentFormBaseline(selected.raw || selected.kind === "components" ? selected.source : sourceForEditedContent(selected.kind, form));
      const draft = selected.kind === "components" && !selected.raw && isSiteComponentName(selected.id) ? parseCollectionDraft(selected.id, selected.source) : null;
      setCollectionHistory(draft ? createCollectionHistory(draft) : null);
      setCollectionBaseline(draft ? JSON.stringify(draft) : "");
      setLocalDraftSnapshot(null); setRecoveredDocumentNeedsReview(false);
    }
    if (homeDirty) {
      homePersistence.dismiss(); homePersistence.resume();
      setHomeTitle(home?.data.title || ""); setHomeBody(home?.data.bodyMdx || "");
    }
    if (nowDirty) {
      nowPersistence.dismiss(); nowPersistence.resume();
      setNowText(now?.data.current.text || ""); setNowContext(now?.data.current.context || "");
      setNowLocation(now?.data.current.location || ""); setNowDate(dateInputFromIso(now?.data.current.updatedAt));
    }
    if (createDirty) { composer.clear(); setContentMode("browse"); }
  }

  async function changeArea(nextArea: Area) {
    if (nextArea === area) {
      setInspectorOpen(false);
      return;
    }
    if (!await navigation.authorize()) return;
    if (announcementDirty) clearLocalDraft(`${actor}:announcements`, "active");
    // A dirty settings draft is discarded by unmounting its panel; wiping the
    // document editor for it would throw away a selection that was never dirty.
    if (selectedDirty || homeDirty || nowDirty) discardEditorDraftsRef.current();
    setArea(nextArea);
    setInspectorOpen(false);
  }


  /** The lists follow the collection or the page that was just read or saved. */
  function rememberSummary(kind: EditableKind, id: string, detail: EditableDetailPayload) {
    const { summary: latest, source, title, draft } = detail;
    if (kind === "pages" && title && !detail.raw) {
      const course = formFromEditablePayload(kind, id, detail).course ?? undefined;
      setPages((current) => current && {
        ...current, pages: current.pages.map((page) => page.slug === id ? { ...page, title, draft, course } : page),
      });
    }
    if (!latest || !isSiteComponentName(id)) return;
    setComponents((current) => current && { ...current, summaries: { ...current.summaries, [id]: { ...latest, source } } });
  }

  function applySelectedDetail(
    nextKind: EditableKind,
    id: string,
    detail: EditableDetailPayload,
    token = selectionGateRef.current.open(),
  ) {
    if (selectionGateRef.current.isStale(token)) return null;
    const next = toEditableDetail(nextKind, id, detail);
    rememberSummary(nextKind, id, detail);
    setKind(nextKind);
    if (nextKind === "posts" || nextKind === "pages") {
      setDocumentKind(nextKind);
      setShowCollectionIndex(false);
    }
    setContentMode("edit");
    setSelected(next);
    setDocumentFocusRequest(0);
    setSourceDraft(next.source);
    const draft = nextKind === "components" && !detail.raw && isSiteComponentName(id)
      ? parseCollectionDraft(id, next.source) : null;
    setCollectionHistory(draft ? createCollectionHistory(draft) : null);
    setCollectionBaseline(draft ? JSON.stringify(draft) : "");
    setSlugDraft(id);
    const form = formFromEditablePayload(nextKind, id, detail);
    setContentForm(form);
    const baseline =
      !detail.raw && (nextKind === "posts" || nextKind === "pages")
        ? sourceForEditedContent(nextKind, form)
        : next.source;
    setContentFormBaseline(baseline);
    const view = collectionViewsRef.current.get(id);
    setComponentSearch(view?.search || "");
    setComponentGrouping(view?.grouping || "auto");
    setComponentExpandedIds(view?.expanded || []);
    setLocalAutosaveAt("");
    setContentSavedAt("");
    const localDraft = readLocalDraft<EditableContentForm>(`${actor}:${nextKind}`, id);
    setRecoveredDocumentNeedsReview(false);
    setLocalDraftSnapshot(
      localDraft && (localDraft.source !== baseline ||
        (localDraft.collection && JSON.stringify(localDraft.collection) !== JSON.stringify(draft)))
        ? localDraft : null,
    );
    setArea("content");
    setInspectorOpen(false);
    if (view?.scroll !== undefined) restoreBrowseScroll(view.scroll);
    return next;
  }

  async function selectContent(nextKind: EditableKind, id: string, discardConfirmed = false): Promise<boolean> {
    if (!discardConfirmed && area === "content" && selected?.kind === nextKind && selected.id === id) return true;
    if (
      (area !== "content" || (selected && (selected.kind !== nextKind || selected.id !== id))) &&
      !discardConfirmed && !await navigation.authorize()
    ) {
      return false;
    }
    if (area !== "content" && hasUnsavedChanges) discardEditorDraftsRef.current();
    rememberCollectionView();
    // A double-click used to fire two detail GETs whose responses could land
    // out of order. Only the repeat click is dropped: opening a *different*
    // document must still supersede the load in flight, and the gate below
    // keeps the losing response out of the editor.
    const requestKey = `${nextKind}:${id}`;
    if (selectionLoadingRef.current === requestKey) return false;
    selectionLoadingRef.current = requestKey;
    const token = selectionGateRef.current.open();
    setLoading(true);
    setError("");
    setWarning("");
    setNotice("");
    try {
      let detail: EditableDetailPayload;
      const normalList = nextKind === "posts" ? posts?.posts : nextKind === "pages" ? pages?.pages : undefined;
      const sourceNeedsRepair = nextKind !== "components" && publicationReview?.inventory?.some((item) => item.path === `${nextKind}/${id}.mdx` && (item.issues.some((issue) => issue.field === "source") || (normalList && !normalList.some((item) => item.slug === id) && item.issues.length)));
      try { detail = await readJson<EditableDetailPayload>(`${endpointFor(nextKind, id)}${sourceNeedsRepair ? "?raw=1" : ""}`); }
      catch (error) {
        const knownProblem = publicationReview?.inventory?.find((item) => item.path === `${nextKind}/${id}.mdx`)?.issues.length;
        if (nextKind === "components" || !knownProblem) throw error;
        detail = await readJson<EditableDetailPayload>(`${endpointFor(nextKind, id)}?raw=1`);
      }
      if (selectionGateRef.current.isStale(token)) return false;
      if (nextKind === "components" && publicationReview?.inventory?.find((item) => item.path === `components/${id}.mdx`)?.issues.some((issue) => issue.field === "source")) detail.raw = true;
      applySelectedDetail(nextKind, id, detail, token);
      return true;
    } catch (err) {
      if (selectionGateRef.current.isStale(token)) return false;
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      if (selectionLoadingRef.current === requestKey) {
        selectionLoadingRef.current = "";
      }
      // A superseded load must not clear the spinner out from under the newer
      // one; the request that still owns the selection ends it.
      if (!selectionGateRef.current.isStale(token)) setLoading(false);
    }
  }

  async function saveSelectedContent(options: { quiet?: boolean } = {}) {
    if (!selected || saving || savingContentRef.current) return false;
    if (documentSaveIssues.length) {
      if (!options.quiet) { setWarning("Review the highlighted fields before saving."); focusDocumentField(documentSaveIssues[0].field); }
      return false;
    }
    if (componentSaveBlocked) {
      setWarning(
        componentSaveProblems[0].message,
      );
      return false;
    }
    const sourceAtStart = selectedSourceDraft;
    const collectionAtStart = collectionDraft;
    const selectedAtStart = selected;
    const token = selectionGateRef.current.current();
    const effects = contentSaveEffects(options);
    let saved = false;
    savingContentRef.current = true;
    setSaving(true);
    setError("");
    setWarning("");
    setNotice("");
    try {
      const { version: savedVersion } = await writeJson<MutationPayload>(
        endpointFor(selectedAtStart.kind, selectedAtStart.id),
        "PATCH",
        {
          source: sourceAtStart,
          version: selectedAtStart.version,
        },
      );
      const detail = await readJson<EditableDetailPayload>(
        endpointFor(selectedAtStart.kind, selectedAtStart.id),
      );
      rememberSummary(selectedAtStart.kind, selectedAtStart.id, detail);
      // The author may have opened another document while the round-trip was
      // in flight; writing this response into it would overwrite their body.
      if (selectionGateRef.current.isStale(token)) return;
      // Another window can save between these two requests. Its text was never shown here, so this
      // window goes on from its own save, and its next save asks which text to keep.
      const overtaken = savedVersion !== undefined && detail.version !== savedVersion;
      const next = overtaken
        ? { ...selectedAtStart, source: sourceAtStart, version: savedVersion }
        : toEditableDetail(selectedAtStart.kind, selectedAtStart.id, detail);
      const newerLocalEdits = selectedSourceDraftRef.current !== sourceAtStart ||
        JSON.stringify(collectionDraftRef.current) !== JSON.stringify(collectionAtStart);
      setSelected(selectedAtStart.raw && newerLocalEdits ? { ...next, raw: true } : next);
      setSlugDraft(next.id);
      const form = formFromEditablePayload(
        selectedAtStart.kind,
        selectedAtStart.id,
        detail,
      );
      if (!newerLocalEdits && !overtaken) {
        setSourceDraft(next.source);
        if (!options.quiet) setContentForm(form);
      }
      setContentFormBaseline(
        newerLocalEdits || overtaken
          ? sourceAtStart
          : !detail.raw && (selectedAtStart.kind === "posts" || selectedAtStart.kind === "pages")
            ? sourceForEditedContent(selectedAtStart.kind, form)
            : next.source,
      );
      if (collectionAtStart) setCollectionBaseline(JSON.stringify(collectionAtStart));
      if (!newerLocalEdits) {
        clearLocalDraft(`${actor}:${selectedAtStart.kind}`, selectedAtStart.id);
        setLocalAutosaveAt("");
      }
      setContentSavedAt(new Date().toISOString());
      setRecoveredDocumentNeedsReview(false);
      if (!newerLocalEdits) setLocalDraftSnapshot(null);
      recordSavedContent();
      saved = true;
      if (effects.announce) setNotice(`${next.title} saved.`);
    } catch (err) {
      if (selectionGateRef.current.isStale(token)) return;
      if (err instanceof SiteAdminRequestError && err.status === 409 && selectedAtStart) {
        try {
          const remotePayload = await readJson<EditableDetailPayload>(
            endpointFor(selectedAtStart.kind, selectedAtStart.id),
          );
          if (selectionGateRef.current.isStale(token)) return;
          const remote = toEditableDetail(
            selectedAtStart.kind,
            selectedAtStart.id,
            remotePayload,
          );
          setConflict({
            title: selectedAtStart.title,
            localSource: selectedSourceDraftRef.current,
            remoteSource: remote.source,
            detail:
              selectedAtStart.kind === "components" &&
              isSiteComponentName(selectedAtStart.id)
                ? componentConflictDetail(
                    selectedAtStart.id,
                    selectedAtStart.source,
                    selectedSourceDraftRef.current,
                    remote.source,
                  )
                : undefined,
            remote,
            remotePayload,
          });
          setWarning("A newer saved version exists. Review both versions before continuing.");
        } catch (refreshError) {
          if (selectionGateRef.current.isStale(token)) return;
          setError(refreshError instanceof Error ? refreshError.message : String(refreshError));
        }
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      savingContentRef.current = false;
      setSaving(false);
    }

    if (!saved) return false;
    // Everything below is bookkeeping on top of a save that already succeeded,
    // so it runs outside the mutation's try: a list hiccup used to be reported
    // as a failed save even though the draft was persisted successfully.
    if (effects.reconcileLists && !(await refreshLists())) {
      setWarning("Saved. The content lists could not be refreshed — use Refresh to reload them.");
    }
    return true;
  }

  function reloadConflictVersion() {
    if (!conflict || !selected) return;
    applySelectedDetail(selected.kind, selected.id, conflict.remotePayload);
    clearLocalDraft(`${actor}:${selected.kind}`, selected.id);
    setConflict(null);
    setWarning("");
    setNotice("Latest saved version loaded.");
  }

  async function keepConflictEdits() {
    if (!conflict || !selected) return;
    setBlockingMutation(true);
    setSaving(true);
    setError("");
    const token = selectionGateRef.current.current();
    try {
      await writeJson<MutationPayload>(endpointFor(selected.kind, selected.id), "PATCH", {
        source: conflict.localSource,
        version: conflict.remote.version,
      });
      const detail = await readJson<EditableDetailPayload>(
        endpointFor(selected.kind, selected.id),
      );
      applySelectedDetail(selected.kind, selected.id, detail, token);
      clearLocalDraft(`${actor}:${selected.kind}`, selected.id);
      setConflict(null);
      setWarning("");
      setContentSavedAt(new Date().toISOString());
      await refreshLists();
      recordSavedContent();
      await refreshSummaryOnly();
      setNotice("Your edits were saved as the latest Draft.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
      setBlockingMutation(false);
    }
  }

  async function deleteSelectedContent() {
    if (!selected || !isDeleteSupported(selected.kind)) return;
    const confirmed = window.confirm(`Delete ${selected.title}? You can restore it later from Deleted ${selected.kind}.`);
    if (!confirmed) return;
    setBlockingMutation(true);
    setSaving(true);
    setError("");
    setWarning("");
    setNotice("");
    try {
      await writeJson<{ ok: true }>(endpointFor(selected.kind, selected.id), "DELETE", {
        version: selected.version,
      });
      setInspectorOpen(false);
      setContentMode("browse");
      setSelected(null);
      setSourceDraft("");
      setContentForm(EMPTY_CONTENT_FORM);
      setContentFormBaseline("");
      setSlugDraft("");
      clearLocalDraft(`${actor}:${selected.kind}`, selected.id);
      setLocalAutosaveAt("");
      setContentSavedAt("");
      setLocalDraftSnapshot(null);
      await refreshLists();
      recordSavedContent();
      await refreshSummaryOnly();
      setNotice(`${selected.title} deleted from drafts. Publish to remove it from the site.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
      setBlockingMutation(false);
    }
  }

  async function openRestoredItem(item: DeletedItem) {
    setDeletedItemsOpen(false);
    await refreshLists();
    await selectContent(documentKind, item.slug);
    recordSavedContent();
    await refreshSummaryOnly();
    setNotice(`${item.title} restored to drafts. Publish to show it on the site.`);
  }

  async function moveSelectedContent() {
    if (!selected || !isDeleteSupported(selected.kind)) return;
    const toSlug = slugDraft.trim();
    if (!toSlug || toSlug === selected.id) return;
    if (selectedDirty) {
      setError("Save content changes before renaming the slug.");
      return;
    }
    const below = selected.kind === "pages"
      ? rawPageItems.filter(({ id }) => id.startsWith(`${selected.id}/`) && !id.startsWith(`${toSlug}/`)).length
      : 0;
    const confirmed = window.confirm([
      `Rename ${selected.id} to ${toSlug}?`,
      below === 1 ? "The page below it moves along." : below ? `The ${below} pages below it move along.` : "",
      "Once published, the old address leads to the new one.",
    ].filter(Boolean).join(" "));
    if (!confirmed) return;
    setBlockingMutation(true);
    setSaving(true);
    setError("");
    setWarning("");
    setNotice("");
    try {
      const endpoint =
        selected.kind === "posts"
          ? "/api/site-admin/posts/move"
          : "/api/site-admin/pages/move";
      const moved = await writeJson<{ toSlug?: string; version?: string; access?: ProtectedAccessMode | null }>(
        endpoint,
        "POST",
        {
          fromSlug: selected.id,
          toSlug,
          version: selected.version,
          withSubpages: true,
        },
      );
      await refreshLists();
      // Nothing is unsaved here, and the navigation guard would wait for this very rename.
      await selectContent(selected.kind, moved.toSlug || toSlug, true);
      recordSavedContent();
      await refreshSummaryOnly();
      setNotice([
        `${selected.title} renamed in drafts.`,
        moved.access === "password" ? "The new address is protected by a password." : "",
        moved.access === "github" ? "The new address needs GitHub sign-in, which works after the next site update." : "",
        "Publish to update the public site.",
      ].filter(Boolean).join(" "));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
      setBlockingMutation(false);
    }
  }

  function restoreLocalDraft() {
    if (!selected || !localDraftSnapshot) return;
    const needsReview = requiresRecoveryReview(localDraftSnapshot, selected.version);
    if (needsReview && !window.confirm("A newer saved draft exists. Restore the copy on this device to review it? It is not saved automatically until you press Save draft.")) return;
    setRecoveredDocumentNeedsReview(needsReview);
    if (selected.kind === "posts" || selected.kind === "pages") {
      if (!localDraftSnapshot.form) {
        setError("The copy on this device cannot be opened in this editor.");
        return;
      }
      setContentForm(restoreDocumentForm(selected.kind, localDraftSnapshot.form, localDraftSnapshot.source));
    } else {
      setSourceDraft(localDraftSnapshot.source);
      if (selected.kind === "components" && isSiteComponentName(selected.id)) {
        const draft = localDraftSnapshot.collection?.name === selected.id
          ? localDraftSnapshot.collection
          : parseCollectionDraft(selected.id, localDraftSnapshot.source);
        setCollectionHistory(createCollectionHistory(draft));
      }
    }
    setLocalAutosaveAt(localDraftSnapshot.savedAt);
    setLocalDraftSnapshot(null);
    setNotice("Local autosave restored.");
  }

  async function beginCreate(nextKind?: "posts" | "pages") {
    if (!await navigation.authorize()) return;
    discardEditorDraftsRef.current();
    const resolvedKind = nextKind ?? documentKind;
    setComposerFocusRequest(0);
    setContentMode("create");
    composer.begin(resolvedKind);
  }

  async function closeComposer() {
    if (creatingRef.current) return;
    if (createDirty && composer.storageFailed && !await navigation.authorize()) return;
    setContentMode(selected ? "edit" : "browse");
  }

  async function createContent(): Promise<boolean> {
    if (creatingRef.current) return false;
    const slug = resolvedCreateSlug;
    if (!slug || !createTitle.trim()) {
      setError(createKind === "courses" ? "Fill in the title, the code and the term before creating the course." : "Give the draft a title before creating it.");
      return false;
    }
    const kind = createKind === "posts" ? "posts" : "pages";
    creatingRef.current = true;
    setSaving(true);
    setError("");
    setWarning("");
    setNotice("");
    try {
      await writeJson<CreatePayload>(`/api/site-admin/${kind}`, "POST", {
        slug,
        source: sourceForNewContent({ ...composer.form, course: createCourse }, todayInHalifax()),
      });
      // The POST is committed. Do not offer to create it again if the detail read fails.
      composer.clear();
      const listsRefreshed = await refreshLists();
      setContentMode("browse");
      // Writing goes on where it began. A course goes on with its schedule,
      // and the editor shows it once the course is on the page.
      opensAtScheduleRef.current = createKind === "courses";
      const opened = await selectContent(kind, slug, true);
      if (!opened) opensAtScheduleRef.current = false;
      else if (createKind !== "courses") setDocumentFocusRequest((value) => value + 1);
      setContentSavedAt(new Date().toISOString());
      recordSavedContent();
      void refreshSummaryOnly();
      setNotice(`${createTitle.trim()} created as a draft. ${createVisible ? "Publish" : "Make it visible and publish"} to show it on the site.`);
      // refreshLists() reports instead of throwing, so say so rather than
      // leaving the sidebar quietly missing the new document.
      if (!listsRefreshed) {
        setWarning("Created. The content lists could not be refreshed — use Refresh to reload them.");
      }
      return true;
    } catch (err) {
      opensAtScheduleRef.current = false;
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      creatingRef.current = false;
      setSaving(false);
    }
  }

  /**
   * Reconciles the sidebar lists. Never throws: one list failing must not
   * discard the two that loaded, and must not be mistaken for a failed save.
   * Returns false when any list could not be refreshed.
   */
  async function refreshLists(): Promise<boolean> {
    const [pagesResult, pageTreeResult, postsResult, componentsResult] = await Promise.allSettled([
      readJson<PagesPayload>("/api/site-admin/pages?drafts=1"),
      readJson<PageTreePayload>("/api/site-admin/pages/tree"),
      readJson<PostsPayload>("/api/site-admin/posts?drafts=1"),
      readJson<ComponentsPayload>("/api/site-admin/components"),
    ]);
    if (pagesResult.status === "fulfilled") setPages(pagesResult.value);
    if (pageTreeResult.status === "fulfilled") setPageTreeOrder(pageTreeResult.value.slugs);
    if (postsResult.status === "fulfilled") setPosts(postsResult.value);
    if (componentsResult.status === "fulfilled") setComponents(componentsResult.value);
    return [pagesResult, postsResult, componentsResult].every(
      (result) => result.status === "fulfilled",
    );
  }

  /**
   * Reads the release queue into the Publish tab. Previously the only way to
   * see jobs was a link to the raw API response, which unloaded the page and
   * took any unsaved draft with it.
   */
  const refreshReleaseJobs = useCallback(async () => {
    setReleaseJobsError("");
    try {
      const next = await readJson<ReleaseJobsPayload>(
        "/api/site-admin/release-jobs?limit=20",
      );
      setReleaseJobs(next.jobs);
    } catch (err) {
      setReleaseJobs([]);
      setReleaseJobsError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    if (area !== "release") return;
    void refreshReleaseJobs();
  }, [area, refreshReleaseJobs]);

  async function queueSavedContentPublish(reason: string, reviewed: PublicationReview): Promise<void> {
    const action = contentPublishActionForBrowser();
    if (!action) return;
    const coveredRevision = savedContentRevisionRef.current;
    try {
      const payload = await writeJson<{ job?: SiteAdminReleaseJobLike }>(
        "/api/site-admin/release-jobs",
        "POST",
        {
          action,
          request: {
            source: "site-admin-web-console",
            reason,
            area,
            reviewSnapshotSha: reviewed.snapshotSha,
            reviewBaselineSha: reviewed.baselineSha,
            reviewScope: reviewed.scope || "all",
          },
        },
      );
      if (!payload.job?.id) {
        throw new Error("The server did not say which job it started.");
      }
      setPublicationAttempt({ origin: publicationOrigin, job: payload.job, scope: reviewed.scope || "all" });
      watchRelease(payload.job.id, coveredRevision);
    } catch (err) {
      throw new Error(`Publishing could not start: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function publishSavedContent(reviewed: PublicationReview) {
    if (!reviewed.changes.length || hasUnsavedChanges || publicationReviewLoading || publicationReviewError || reviewed.validation?.blockers.length) return;
    setReleaseSaving(true);
    setError("");
    setWarning("");
    setNotice("");
    try {
      await queueSavedContentPublish("content:publish-reviewed", reviewed);
      setPublishReviewOpen(false);
    } catch (error) {
      await refreshPublicationReview();
      setPublicationReviewError(error instanceof Error ? error.message : String(error));
    } finally {
      setReleaseSaving(false);
    }
  }

  async function saveHome(expectedVersion?: string): Promise<boolean> {
    if (!home || saving) return false;
    const captured = homeFormRef.current;
    setSaving(true);
    setError("");
    setWarning("");
    setNotice("");
    try {
      const result = await writeJson<HomePostPayload>("/api/site-admin/home", "POST", {
        data: {
          ...home.data,
          ...captured,
        },
        expectedFileSha: expectedVersion ?? home.sourceVersion.fileSha,
      });
      setHome({ data: { ...home.data, ...captured }, sourceVersion: result.sourceVersion });
      setHomeBaseline(`${captured.title}\n${captured.bodyMdx}`);
      recordSavedContent();
      void refreshSummaryOnly();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      if (err instanceof SiteAdminRequestError && err.status === 409) {
        const remote = await readJson<HomePayload>("/api/site-admin/home").catch(() => null);
        if (remote) setSingletonConflict({ kind: "home", title: "Home", localSource: JSON.stringify(homeFormRef.current, null, 2), remoteSource: JSON.stringify(remote.data, null, 2), version: remote.sourceVersion.fileSha });
      }
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function saveNow(expectedVersion?: string): Promise<boolean> {
    if (!now || saving) return false;
    const captured = nowFormRef.current;
    setSaving(true);
    setError("");
    setWarning("");
    setNotice("");
    try {
      const next = await writeJson<NowPayload>("/api/site-admin/now", "POST", {
        action: "save-current",
        ...captured,
        expectedFileSha: expectedVersion ?? now.sourceVersion.fileSha,
      });
      setNow(next);
      setNowBaseline(`${captured.text}\n${captured.context}\n${captured.location}\n${captured.date}`);
      recordSavedContent();
      void refreshSummaryOnly();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      if (err instanceof SiteAdminRequestError && err.status === 409) {
        const remote = await readJson<NowPayload>("/api/site-admin/now").catch(() => null);
        if (remote) setSingletonConflict({ kind: "now", title: "Now", localSource: JSON.stringify(nowFormRef.current, null, 2), remoteSource: JSON.stringify(remote.data.current, null, 2), version: remote.sourceVersion.fileSha });
      }
      return false;
    } finally {
      setSaving(false);
    }
  }

  function startHistoryEdit(item: SiteAdminNowUpdate) {
    setEditingHistoryId(item.id);
    setHistoryText(item.text);
    setHistoryDate(dateInputFromIso(item.at));
  }

  async function saveHistoryEdit() {
    if (!now || !editingHistoryId) return;
    setSaving(true);
    setError("");
    setWarning("");
    setNotice("");
    try {
      const next = await writeJson<NowPayload>("/api/site-admin/now", "POST", {
        action: "update-history",
        id: editingHistoryId,
        text: historyText,
        date: historyDate,
        expectedFileSha: now.sourceVersion.fileSha,
      });
      setNow(next);
      setEditingHistoryId("");
      recordSavedContent();
      setNotice("Update saved. Publish to show it on the site.");
      void refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function deleteHistory(id: string) {
    if (!now) return;
    const confirmed = window.confirm("Delete this Now update?");
    if (!confirmed) return;
    setSaving(true);
    setError("");
    setWarning("");
    setNotice("");
    try {
      const next = await writeJson<NowPayload>("/api/site-admin/now", "POST", {
        action: "delete-history",
        id,
        expectedFileSha: now.sourceVersion.fileSha,
      });
      setNow(next);
      recordSavedContent();
      setNotice("Update deleted. It stays on the site until you publish.");
      void refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  const collectionActions = createCollectionActions({
    setCollectionHistory, setComponentExpandedIds, setComponentSearch, selectedComponentName, componentSearch,
    teachingTerm: selectedTeachingDraft?.items[0]?.term || "",
  });
  const { addTeachingEntry, updateTeachingTerm, moveWorksGroup, updatePublicationYear, reorderSelectedComponentItems } = collectionActions;
  const collectionDrag = useCollectionDrag({ disabled: Boolean(componentSearch.trim()), onMove: reorderSelectedComponentItems });

  function toggleComponentEntry(id: string) {
    checkpointCollectionEdit();
    setComponentExpandedIds((current) =>
      current.includes(id) ? current.filter((entryId) => entryId !== id) : [id],
    );
  }

  function issuesForComponentEntry(id: string) {
    return selectedComponentIssues.filter((issue) => issue.entryId === id);
  }

  function focusComponentIssue(issue: (typeof selectedComponentIssues)[number] | undefined) {
    if (!issue) return;
    setComponentSearch("");
    setComponentExpandedIds([issue.entryId]);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const card = document.getElementById(componentEntryDomId(issue.entryId));
        card?.scrollIntoView({ behavior: "smooth", block: "center" });
        const field = document.getElementById(`${componentEntryDomId(issue.entryId)}-drawer`)?.querySelector<HTMLElement>(
          `[data-component-field="${issue.field}"]`,
        );
        const input = field?.matches('input, textarea, select, [contenteditable="true"]')
          ? field : field?.querySelector<HTMLElement>('input, textarea, select, [contenteditable="true"]');
        input?.focus({ preventScroll: true });
      });
    });
  }

  function renderDocumentIssues(issues: typeof documentIssues) {
    if (!issues.length) return null;
    return (
      <div className={styles.missingFields} role="group" aria-label="Fields needing attention">
        <span>{documentSaveIssues.length ? "Before saving:" : "Before publishing:"}</span>
        {issues.map((issue) => <button key={issue.field} type="button" onClick={() => focusDocumentField(issue.field)}>{issue.message}</button>)}
      </div>
    );
  }

  function makeCoursePage(on: boolean) {
    const { course } = contentForm;
    if (!on && course?.schedule.length && !window.confirm("Remove the schedule and the course details from this page? They stay in its earlier versions.")) return;
    if (!on && course) removedCourseRef.current = { id: selected?.id, course };
    const removed = removedCourseRef.current;
    updateContentField("course", !on ? null : removed && removed.id === selected?.id ? removed.course : EMPTY_COURSE);
  }

  function focusDocumentField(field: string) {
    const metadata = ["date", "updated", "cover", "ogImage"].includes(field);
    setInspectorOpen(metadata);
    if (field === "body") setDocumentFocusRequest((value) => value + 1);
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      const find = (name: string) => document.querySelector<HTMLElement>(`[data-document-field="${name}"]`);
      // A link in a schedule has one button for its name and its address.
      const root = find(field) ?? find(field.replace(/\.\w+$/, ""));
      const closed = root?.closest<HTMLDetailsElement>("details:not([open])");
      if (closed) closed.open = true;
      const control = root?.matches("input,textarea,select,button") ? root : root?.querySelector<HTMLElement>('input,textarea,select,[contenteditable="true"]');
      root?.scrollIntoView({ block: "center" });
      control?.focus({ preventScroll: true });
    }));
  }

  function reviewComponentIssue(direction: -1 | 1) {
    if (selectedComponentIssues.length === 0) return;
    const activeField = document.activeElement?.closest<HTMLElement>(
      "[data-structured-entry-form]",
    );
    const activeEntryId = activeField?.dataset.structuredEntryForm || "";
    const activeFieldName = document.activeElement?.getAttribute("data-component-field") || "";
    const currentIndex = selectedComponentIssues.findIndex(
      (issue) => issue.entryId === activeEntryId && issue.field === activeFieldName,
    );
    const nextIndex =
      currentIndex < 0
        ? direction === 1
          ? 0
          : selectedComponentIssues.length - 1
        : (currentIndex + direction + selectedComponentIssues.length) %
          selectedComponentIssues.length;
    focusComponentIssue(selectedComponentIssues[nextIndex]);
  }


  function applyCollectionSource(source: string) {
    if (!selectedComponentName) return;
    const next = parseCollectionDraft(selectedComponentName, source);
    setCollectionHistory((current) => current
      ? commitCollectionDraft(current, next) : createCollectionHistory(next));
    setSourceDraft(source);
    setComponentExpandedIds([]);
  }

  function rememberCollectionView() {
    if (!selectedComponentName) return;
    collectionViewsRef.current.set(selectedComponentName, {
      search: componentSearch, grouping: componentGrouping, scroll: window.scrollY, expanded: componentExpandedIds,
    });
  }

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(`site-admin:views:${actor}`) || "{}");
      if (Array.isArray(saved.collections)) collectionViewsRef.current = new Map(saved.collections);
      if (Array.isArray(saved.documents)) documentViewsRef.current = new Map(saved.documents);
    } catch { /* Corrupt or unavailable preferences do not block editing. */ }
  }, [actor]);

  const workspaceRestored = useSiteAdminWorkspaceLocation({
    actor, ready: hasLoadedOnce,
    location: { area, view: showCollectionIndex ? "collections" : documentKind, ...(selected ? { kind: selected.kind, id: selected.id } : {}) },
    onRestore: async (next) => {
      if (next.area === area && next.kind === selected?.kind && next.id === selected?.id && next.view === (showCollectionIndex ? "collections" : documentKind)) {
        if (!selected) {
          const view = documentViewsRef.current.get(next.view);
          setContentSearch(view?.search || "");
          setContentTask(view?.task || "all");
          restoreBrowseScroll(view?.scroll || 0);
        }
        return true;
      }
      if (!await navigation.authorize()) return false;
      rememberCollectionView();
      setDeletedItemsOpen(false);
      if (next.area === "content" && next.kind && next.id) return selectContent(next.kind as EditableKind, next.id, true);
      discardEditorDraftsRef.current();
      selectionGateRef.current.open();
      setArea(next.area as Area);
      setShowCollectionIndex(next.view === "collections");
      setDocumentKind(next.view === "pages" ? "pages" : "posts");
      const view = documentViewsRef.current.get(next.view);
      setContentSearch(view?.search || "");
      setContentTask(view?.task || "all");
      restoreBrowseScroll(view?.scroll || 0);
      return true;
    },
  });

  useEffect(() => {
    if (!workspaceRestored) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const persist = () => {
      if (selectedComponentName) collectionViewsRef.current.set(selectedComponentName, { search: componentSearch, grouping: componentGrouping, expanded: componentExpandedIds, scroll: window.scrollY });
      if (!selected) documentViewsRef.current.set(showCollectionIndex ? "collections" : documentKind, { search: contentSearch, task: contentTask, scroll: window.scrollY });
      try { sessionStorage.setItem(`site-admin:views:${actor}`, JSON.stringify({ collections: [...collectionViewsRef.current], documents: [...documentViewsRef.current] })); } catch { /* Optional preference. */ }
    };
    const schedulePersist = () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => { timer = undefined; persist(); }, 150);
    };
    persist();
    window.addEventListener("pagehide", persist);
    window.addEventListener("scroll", schedulePersist, { passive: true });
    return () => { clearTimeout(timer); window.removeEventListener("pagehide", persist); window.removeEventListener("scroll", schedulePersist); };
  }, [workspaceRestored, actor, selected, selectedComponentName, componentSearch, componentGrouping, componentExpandedIds, showCollectionIndex, documentKind, contentSearch, contentTask]);

  function addCourseToTerm(term: string) {
    addTeachingEntry(term, teachingDefaultsRef.current.get(term));
  }

  function applyGroupChange(change: CollectionGroupChange) {
    if (!groupEdit) return;
    if (groupEdit.kind === "teaching") {
      const defaults = { role: change.role, period: change.period };
      teachingDefaultsRef.current.set(change.label, defaults);
      if (groupEdit.term === null) addTeachingEntry(change.label, defaults);
      else {
        updateTeachingTerm(groupEdit.term, change.label, defaults, change.fillEmpty);
        if (groupEdit.term !== change.label) teachingDefaultsRef.current.delete(groupEdit.term);
      }
    } else if (groupEdit.kind === "publications") updatePublicationYear(groupEdit.year, change.label);
    else moveWorksGroup(groupEdit.category, change.label === "passed" ? "passed" : "recent");
    setGroupEdit(null);
  }


  function publicationActionForEditor(entryId?: string) {
    if (!selected || !reviewForControls?.baselineSha || selectedDirty || saving || componentSaveBlocked || loading || conflict) return null;
    return editorPublicationAction({
      path: selectedPublicationPath,
      href: selectedIsStructured && contentForm.draft ? "" : selected.href,
      change: selectedPublicationChange,
      scopes: reviewScopes,
      entry: entryId ? { scope: `${selected.id}:${entryId}`, changed: selectedEntryChanges?.get(entryId) } : undefined,
      retryScope,
      pendingCount: unpublishedChangeCount,
    });
  }

  function publishFromEditor(entryId?: string) {
    const action = publicationActionForEditor(entryId);
    if (action?.kind === "review") openPublicationReview(action.scope, action.detail);
    else setPublishRequest({ document: selectedContentKey, entryId });
  }

  /** The publishing window compares what is saved, so it opens after the open edits are saved and read again. */
  const continuePublishRequest = useEffectEvent(() => {
    if (!publishRequest || saving || savingContentRef.current) return;
    if (publishRequest.document !== selectedContentKey || area !== "content" || conflict) { setPublishRequest(null); return; }
    if (selectedDirty) {
      void saveSelectedContentRef.current({ quiet: !documentSaveIssues.length }).then((saved) => { if (!saved) setPublishRequest(null); });
      return;
    }
    if (publicationReviewLoading) return;
    setPublishRequest(null);
    const action = publicationActionForEditor(publishRequest.entryId);
    if (action?.kind === "live") setNotice("Nothing to publish here: it matches the public site.");
    else openPublicationReview(action?.scope ?? "", action?.detail);
  });
  useEffect(() => continuePublishRequest());

  const editorPublication = publicationActionForEditor();
  const collectionEditorActions = {
    canUndo: Boolean(collectionHistory?.past.length),
    canRedo: Boolean(collectionHistory?.future.length),
    onUndo: undoCollection,
    onRedo: redoCollection,
    onCheckpoint: checkpointCollectionEdit,
    draftStatus: documentStatus.label,
    onSave: () => void saveSelectedContent(),
    saveDisabled: saving || !selectedDirty || componentSaveBlocked || loading || Boolean(conflict),
    showSave: selectedDirty || saving,
    publicationActionForEntry: publicationActionForEditor,
    onPublish: publishFromEditor,
    // Edits that were recovered or repaired by hand are saved only when asked for.
    publishUnsaved: selectedDirty ? !recoveredDocumentNeedsReview && !selected?.raw && !conflict
      : Boolean(contentSavedAt) && (saving || publicationReviewLoading),
    publishDisabled: publishBlocked || Boolean(publishRequest) || !contentPublishActionForBrowser(),
    dragProps: collectionDrag.listProps,
  };


  async function selectManagedComponent(
    definition: ComponentDefinition,
    returnTarget: ComponentReturnTarget | null = null,
  ) {
    const opened = await selectContent("components", definition.name);
    if (!opened) return;
    setKind("components");
    setComponentReturnTarget(returnTarget);
  }

  function editManagedComponent(definition: ComponentDefinition) {
    const returnTarget =
      selected && (selected.kind === "pages" || selected.kind === "posts")
        ? { kind: selected.kind, id: selected.id, title: selected.title }
        : null;
    void selectManagedComponent(definition, returnTarget);
  }

  function editComponentByEmbedTag(embedTag: string) {
    const definition = componentDefinitions.find(
      (item) => item.embedTag === embedTag || item.name === embedTag,
    );
    if (!definition) {
      setWarning(`${embedTag} does not have a structured editor yet.`);
      return;
    }
    editManagedComponent(definition);
  }

  async function returnToComponentOrigin() {
    if (!componentReturnTarget) return;
    const target = componentReturnTarget;
    const opened = await selectContent(target.kind, target.id);
    if (opened) setComponentReturnTarget(null);
  }

  /** Opens the editor of a saved file. */
  async function openSavedFile(path: string) {
    const [, folder, id] = /^(posts|pages|components)\/(.+)\.mdx$/.exec(path) ?? [];
    if (folder) {
      const open = area === "content" && selected?.kind === folder && selected.id === id;
      return open || await selectContent(folder as EditableKind, id);
    }
    // The order of the pages and who may open them have no editor of their own.
    if (/^(page-tree|filesystem\/protected-routes)\.json$/.test(path)) await openDocumentKind("pages");
    else await changeArea(path === "home.json" ? "home" : path === "now.json" ? "now" : path === "filesystem/announcements.json" ? "announcements" : "settings");
    return true;
  }

  /** The publishing window stays open: `continuePublishRequest` saves, compares and is done. */
  async function showHiddenDocument(path: string) {
    if (!await openSavedFile(path)) return;
    setContentForm((current) => ({ ...current, draft: false }));
    setPublishRequest({ document: path.replace(/^(\w+)\/(.+)\.mdx$/, "$1:$2") });
  }

  async function selectLibraryContent(nextKind: EditableKind, id: string) {
    if (!selected) documentViewsRef.current.set(showCollectionIndex ? "collections" : documentKind, { search: contentSearch, task: contentTask, scroll: window.scrollY });
    const page = nextKind === "pages" && pages?.pages.find(item => item.slug === id);
    const managed = page && findManagedComponentForPage(page, componentDefinitions);
    if (page && managed) {
      await selectManagedComponent(managed, { kind: "pages", id, title: page.title, fromIndex: true });
      return;
    }
    const opened = await selectContent(nextKind, id);
    if (opened) setComponentReturnTarget(null);
  }

  async function openCollectionEntry(name: SiteComponentName, entryId: string) {
    const grouping = collectionViewsRef.current.get(name)?.grouping || "auto";
    collectionViewsRef.current.set(name, { search: "", grouping, expanded: [entryId] });
    await selectLibraryContent("components", name);
  }

  async function openDocumentKind(nextKind: "posts" | "pages") {
    if (!await navigation.authorize()) return;
    rememberCollectionView();
    if (!selected) documentViewsRef.current.set(showCollectionIndex ? "collections" : documentKind, { search: contentSearch, task: contentTask, scroll: window.scrollY });
    setArea("content");
    selectionGateRef.current.open();
    selectionLoadingRef.current = "";
    setLoading(false);
    setKind(nextKind);
    setDocumentKind(nextKind);
    setShowCollectionIndex(false);
    const view = documentViewsRef.current.get(nextKind);
    setContentSearch(view?.search || "");
    setContentTask(view?.task || "all");
    setContentMode("browse");
    setSelected(null);
    setCollectionHistory(null);
    setCollectionBaseline("");
    setSourceDraft("");
    setContentForm(EMPTY_CONTENT_FORM);
    setContentFormBaseline("");
    setSlugDraft("");
    setLocalAutosaveAt("");
    setLocalDraftSnapshot(null);
    setInspectorOpen(false);
    setComponentReturnTarget(null);
    restoreBrowseScroll(view?.scroll || 0);
  }

  function restoreBrowseScroll(scroll: number) {
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => window.scrollTo({ top: scroll })));
  }

  async function closeSelectedContent() {
    if (!await navigation.authorize()) return false;
    rememberCollectionView();
    selectionGateRef.current.open();
    selectionLoadingRef.current = "";
    setLoading(false);
    setContentMode("browse");
    const index = selected?.kind === "components" ? "collections" : selected?.kind || documentKind;
    setShowCollectionIndex(index === "collections");
    if (selected?.kind === "posts" || selected?.kind === "pages") {
      setDocumentKind(selected.kind);
    }
    setSelected(null);
    setSourceDraft("");
    setCollectionHistory(null);
    setCollectionBaseline("");
    setContentForm(EMPTY_CONTENT_FORM);
    setContentFormBaseline("");
    setSlugDraft("");
    setLocalAutosaveAt("");
    setLocalDraftSnapshot(null);
    setInspectorOpen(false);
    setComponentReturnTarget(null);
    const view = documentViewsRef.current.get(index);
    setContentSearch(view?.search || "");
    setContentTask(view?.task || "all");
    restoreBrowseScroll(view?.scroll || 0);
    void refreshLists();
    return true;
  }

  async function openCollectionIndex() {
    if (!selected) documentViewsRef.current.set(showCollectionIndex ? "collections" : documentKind, { search: contentSearch, task: contentTask, scroll: window.scrollY });
    if (!await closeSelectedContent()) return;
    setArea("content");
    setShowCollectionIndex(true);
    setContentSearch("");
    setContentTask(documentViewsRef.current.get("collections")?.task || "all");
    restoreBrowseScroll(documentViewsRef.current.get("collections")?.scroll || 0);
  }

  function changeContentPicker(value: string) {
    if (value.startsWith("pin:")) {
      const [, kind, id] = value.split(":");
      if (["posts", "pages", "components"].includes(kind) && id) void selectLibraryContent(kind as EditableKind, id);
      return;
    }
    if (value === "collections") {
      openCollectionIndex();
      return;
    }
    if (value === "home" || value === "now" || value === "announcements") {
      changeArea(value);
      return;
    }
    if (value === "posts" || value === "pages") {
      openDocumentKind(value);
      return;
    }
    const componentName = value.replace(/^component:/, "");
    const definition = componentDefinitions.find((item) => item.name === componentName);
    if (definition) void selectManagedComponent(definition);
  }

  function renderContentLibrary() {
    const collectionItems = contentItems({ kind: "components", pages, posts, components });
    const pinned = contentPins.pins.flatMap((key) => {
      const [kind, id] = key.split(":");
      const item = (kind === "posts" ? postItems : kind === "pages" ? pageItems : collectionItems).find((item) => item.id === id);
      return item ? [{ value: `pin:${key}`, label: item.title }] : [];
    });
    const unpublished = (prefix: string) =>
      publicationReview?.changes.some(({ path, oldPath }) => path.startsWith(prefix) || oldPath.startsWith(prefix));
    const current = area === "home" || area === "now" || area === "announcements" ? area
      : selected?.kind === "components" ? `component:${selected.id}`
      : showCollectionIndex ? "collections" : documentKind;
    const pin = selected && area === "content" ? `pin:${selected.kind}:${selected.id}` : "";
    const groups: ContentNavGroup[] = [
      {
        label: "Documents",
        items: (["posts", "pages"] as const).map((value) => ({
          value,
          label: titleForKind(value),
          count: countLabel(hasLoadedOnce ? (value === "posts" ? postItems : pageItems).length : null),
          unit: "items",
          pending: unpublished(`${value}/`),
        })),
      },
      {
        label: "Collections",
        overview: { value: "collections", label: "All collections" },
        items: componentDefinitions.map(({ name, label }) => ({
          value: `component:${name}`,
          label,
          count: countLabel(componentSummaryFor(components, name)?.count),
          unit: "entries",
          pending: unpublished(`components/${name}.mdx`),
        })),
      },
      {
        label: "Site",
        items: [
          { value: "home", label: "Home", pending: unpublished("home.json") },
          { value: "now", label: "Now", pending: unpublished("now.json") },
          { value: "announcements", label: "Announcements", pending: unpublished("filesystem/announcements.json") },
        ],
      },
    ];
    return <SiteAdminContentNav
      groups={pinned.length ? [{ label: "Pinned", items: pinned }, ...groups] : groups}
      current={current}
      picked={pinned.some(({ value }) => value === pin) ? pin : current}
      onChoose={changeContentPicker}
    />;
  }

  function togglePageBranch(slug: string) {
    setCollapsedPageSlugs((current) =>
      current.includes(slug)
        ? current.filter((item) => item !== slug)
        : [...current, slug],
    );
  }

  function renderPin(kind: EditableKind, item: EditableSummary) {
    const key = `${kind}:${item.id}`;
    const pinned = contentPins.pins.includes(key);
    return <IconButton label={`${pinned ? "Unpin" : "Pin"} ${item.title}`} active={pinned} aria-pressed={pinned} variant="ghost" size="sm" onClick={() => contentPins.toggle(key)}><span aria-hidden="true">{pinned ? "★" : "☆"}</span></IconButton>;
  }

  function renderIndexState(item: EditableSummary) {
    const detail = contentTask === "recent" && item.modifiedAt ? `Modified ${formatWhen(item.modifiedAt)}` : item.meta;
    const flagged = Boolean(item.pending || item.draft || item.issueCount);
    if (!detail && !flagged) return null;
    return <span className={styles.contentIndexMeta}>
      {flagged ? <span className={styles.contentTaskBadges}>
        {item.pending ? <span className={styles.contentStateBadge} data-state="pending">Not yet published</span> : null}
        {item.draft ? <span className={styles.contentStateBadge}>Hidden</span> : null}
        {item.issueCount ? <span className={styles.contentStateBadge} data-state="problem">{item.issueCount} {item.issueCount === 1 ? "issue" : "issues"}</span> : null}
      </span> : null}
      {detail ? <small>{detail}</small> : null}
    </span>;
  }

  /** The name of the list, how to narrow it, and what can be added to it, in one line. */
  function renderIndexHeader(title: string, count: string, action?: ReactNode) {
    return (
      <div className={styles.contentIndexHeader}>
        <div className={styles.contentIndexTitleLine}>
          <h2 className={styles.panelTitle}>{title}</h2>
          <span className={styles.contentIndexCount}>{count}</span>
          {!publicationReview ? <span className={styles.contentIndexCount} role="status">
            {publicationReviewError ? <>Status unavailable. <button type="button" className={styles.inlineLink} onClick={() => void refreshPublicationReview()}>Retry status</button></> : "Checking status…"}
          </span> : null}
          {contentPins.unavailable ? <span className={styles.contentIndexCount} role="status">Pins are kept until you close this page.</span> : null}
        </div>
        <div className={styles.contentIndexHeaderActions}>
          <label className={styles.contentIndexSearch}>
            <span className={styles.visuallyHidden}>Search posts, pages and entries</span>
            <input
              className={styles.textField}
              value={contentSearch}
              onChange={(event) => setContentSearch(event.target.value)}
              placeholder="Search posts, pages and entries"
            />
          </label>
          <select className={`${styles.textField} ${styles.contentIndexFilter}`} value={contentTask} data-active={contentTask !== "all"} onChange={(event) => setContentTask(event.target.value as ContentTaskFilter)} aria-label="Content task filter">
            {CONTENT_TASK_FILTERS.map((filter) => <option key={filter.value} value={filter.value} disabled={!publicationReview && ["pending", "issues", "recent"].includes(filter.value)}>{filter.label}</option>)}
          </select>
          {action}
        </div>
      </div>
    );
  }

  function renderPageTreeNodes(
    nodes: PageTreeNode<EditableSummary>[],
    nested = false,
  ) {
    return (
      <ul className={nested ? styles.pageTreeChildren : styles.pageTreeList}>
        {nodes.map((node) => {
          const hasChildren = node.children.length > 0;
          const expanded = hasChildren && (contentTask !== "all" || !collapsedPageSlugSet.has(node.slug));
          const childrenId = `site-admin-page-tree-${encodeURIComponent(node.slug)}`;
          const item = node.item;
          return (
            <li key={node.slug} className={styles.pageTreeItem}>
              <div className={styles.pageTreeRow}>
                {hasChildren ? (
                  <button
                    type="button"
                    className={styles.pageTreeDisclosure}
                    data-expanded={expanded}
                    aria-expanded={expanded}
                    aria-controls={childrenId}
                    aria-label={`${expanded ? "Collapse" : "Expand"} ${node.title}`}
                    title={`${expanded ? "Collapse" : "Expand"} ${node.title}`}
                    onClick={() => togglePageBranch(node.slug)}
                  >
                    <span aria-hidden="true">›</span>
                  </button>
                ) : (
                  <span className={styles.pageTreeDisclosureSpacer} aria-hidden="true" />
                )}

                {item ? (
                  <button
                    type="button"
                    className={styles.pageTreeSelect}
                    onClick={() => void selectLibraryContent("pages", item.id)}
                  >
                    <strong>{item.title}</strong>
                  </button>
                ) : (
                  <span className={styles.pageTreeFolder}>
                    <strong>{node.title}</strong>
                  </span>
                )}

                {item ? renderIndexState(item) : null}
                {item ? renderPin("pages", item) : null}
              </div>

              {expanded ? (
                <div id={childrenId}>{renderPageTreeNodes(node.children, true)}</div>
              ) : null}
            </li>
          );
        })}
      </ul>
    );
  }

  function inContentTask(item: EditableSummary) {
    return contentMatchesTask({ ...item, issueCount: item.issueCount || 0 }, contentTask);
  }

  function renderIndexRows(documents: typeof globalSearchItems, showPath: boolean) {
    return (
      <ul className={styles.contentIndexList}>
        {documents.map(({ kind: itemKind, item }) => (
          <li key={`${itemKind}:${item.id}`} className={styles.contentTaskRow}>
            <button
              type="button"
              className={styles.contentIndexRow}
              onClick={() => void selectLibraryContent(itemKind, item.id)}
            >
              <span className={styles.contentIndexPrimary}>
                <strong>{item.title}</strong>
                {showPath ? (
                  <small>
                    {itemKind === "pages"
                      ? `Pages / ${pagePathLabel(item.id, pageItems)}`
                      : `Posts / ${item.id}`}
                  </small>
                ) : null}
              </span>
              {renderIndexState(item)}
            </button>
            {renderPin(itemKind, item)}
          </li>
        ))}
        {entryMatches.map(({ name, label, entry }) => (
          <li key={`${name}:${entry.id}`} className={styles.contentTaskRow}>
            <button
              type="button"
              className={styles.contentIndexRow}
              onClick={() => void openCollectionEntry(name, entry.id)}
            >
              <span className={styles.contentIndexPrimary}>
                <strong>{entry.title}</strong>
                <small>{label} / {entry.detail}</small>
              </span>
            </button>
          </li>
        ))}
      </ul>
    );
  }

  function renderNoMatches() {
    return (
      <div className={styles.contentIndexEmpty}>
        <h3>No matching content</h3>
        <p>{contentTask === "all" ? "Try another search." : <button type="button" className={styles.inlineLink} onClick={() => setContentTask("all")}>Show all content</button>}</p>
      </div>
    );
  }

  function renderDocumentIndex() {
    const searching = Boolean(contentSearch.trim());
    const documents = (searching
      ? globalSearchItems
      : visibleItems.map((item) => ({ kind: documentKind, item }))).filter(({ item }) => inContentTask(item));
    if (contentTask === "recent") documents.sort((a, b) => Date.parse(b.item.modifiedAt || "") - Date.parse(a.item.modifiedAt || ""));
    const count = documents.length + entryMatches.length;
    const placeholder = contentListPlaceholder({
      hasLoadedOnce,
      itemCount: count,
      searching: searching || contentTask !== "all",
    });

    return (
      <Card className={`${styles.editorPanel} ${styles.contentIndexPanel}`}>
        {renderIndexHeader(
          searching ? "Search results" : titleForKind(documentKind),
          placeholder === "loading" ? "Loading…"
            : searching ? `${count} ${count === 1 ? "match" : "matches"}`
            : `${count} ${count === 1 ? KIND_NOUNS[documentKind] : documentKind}`,
          <Button onClick={() => beginCreate(documentKind)} tone="accent" size="sm">
            {composer.recoverable ? "Resume new draft" : `New ${KIND_NOUNS[documentKind]}`}
          </Button>,
        )}
        {deletedItemsOpen ? <SiteAdminDeletedItems kind={documentKind} onClose={() => setDeletedItemsOpen(false)} onRestored={openRestoredItem} /> : null}

        {placeholder === "loading" ? (
          <ul className={styles.contentIndexList} aria-hidden="true">
            {[0, 1, 2, 3].map((row) => (
              <li key={row}>
                <div className={styles.contentIndexSkeleton} />
              </li>
            ))}
          </ul>
        ) : placeholder === "ready" && documentKind === "pages" && !searching && contentTask !== "recent" ? (
          renderPageTreeNodes(pageTree)
        ) : placeholder === "ready" ? (
          renderIndexRows(documents, searching || (documentKind === "pages" && contentTask === "recent"))
        ) : placeholder === "no-matches" ? (
          renderNoMatches()
        ) : (
          <div className={styles.contentIndexEmpty}>
            <h3>{`No ${documentKind} yet`}</h3>
            <p>Create the first item here.</p>
          </div>
        )}
        <Button className={styles.contentIndexDeleted} onClick={() => setDeletedItemsOpen(true)} variant="ghost" size="sm">
          Deleted {documentKind}
        </Button>
      </Card>
    );
  }

  function renderCollectionIndex() {
    const searching = Boolean(contentSearch.trim());
    const items = contentItems({ kind: "components", pages, posts, components }).map((item) => taskMetadata("components", item)).filter(inContentTask);
    if (contentTask === "recent") items.sort((a, b) => Date.parse(b.modifiedAt || "") - Date.parse(a.modifiedAt || ""));
    const documents = globalSearchItems.filter(({ item }) => inContentTask(item));
    const matches = documents.length + entryMatches.length;
    return <Card className={`${styles.editorPanel} ${styles.contentIndexPanel}`}>
      {renderIndexHeader(
        searching ? "Search results" : "Collections",
        searching ? `${matches} ${matches === 1 ? "match" : "matches"}` : `${items.length} collections`,
      )}
      {searching ? matches ? renderIndexRows(documents, true) : renderNoMatches() : <ul className={styles.contentIndexList}>
        {items.map((item) => <li key={item.id} className={styles.contentTaskRow}>
          <button type="button" className={styles.contentIndexRow} onClick={() => void selectLibraryContent("components", item.id)}>
            <span className={styles.contentIndexPrimary}><strong>{item.title}</strong><small>{item.href}</small></span>
            {renderIndexState(item)}
          </button>
          {renderPin("components", item)}
        </li>)}
      </ul>}
      {!searching && !items.length ? <p className={styles.contentIndexEmpty}>No collections match this filter.</p> : null}
    </Card>;
  }

  return (
    <main ref={shellRef} className={styles.shell} data-area={area} data-workspace-ready={workspaceRestored ? "true" : "false"}>
      <header ref={chromeRef} className={styles.adminChrome}>
        <h1 className={styles.visuallyHidden}>{areaTitle}</h1>
        <nav className={styles.adminTabs} aria-label="Site Admin sections">
          {([
            ["content", "Content"],
            ["media", "Media"],
            ["release", "Publish"],
            ["settings", "Settings"],
          ] as const).map(([id, label]) => {
            const active = id === area || (id === "content" && (area === "home" || area === "now" || area === "announcements"));
            const waiting = id === "release" ? unpublishedChangeCount : 0;
            return (
              <button
                key={id}
                type="button"
                className={styles.adminTab}
                data-active={active}
                aria-current={active ? "page" : undefined}
                title={waiting ? `${waiting} saved ${waiting === 1 ? "change is" : "changes are"} not published yet` : undefined}
                onClick={() => changeArea(id)}
              >
                {label}
                {waiting ? <span className={styles.adminTabCount} aria-hidden="true">{waiting}</span> : null}
              </button>
            );
          })}
        </nav>
        <div className={styles.adminChromeActions}>
          <span className={styles.adminActor}>{actor}</span>
          <Button onClick={async () => { if (await navigation.authorize()) { discardEditorDraftsRef.current(); void refreshAll(); } }} variant="ghost" size="sm" disabled={loading || saving}>
            <span className={styles.adminActionText}>{loading ? "Refreshing" : "Refresh"}</span>
            <span className={styles.adminActionIcon} aria-hidden="true">↻</span>
          </Button>
          <Button href="/" external variant="ghost" size="sm">
            <span className={styles.adminActionText}>Public site</span>
            <span className={styles.adminActionIcon} aria-hidden="true">↗</span>
          </Button>
        </div>
      </header>

      <SiteAdminMessages notice={notice} warning={warning} error={error}
        onDismiss={(kind) => (kind === "notice" ? setNotice : kind === "warning" ? setWarning : setError)("")}>
        <SiteAdminPublicationStatus progress={area === "release" ? null : publicationProgress} outcome={publicationAttempt?.outcome}
          onRetry={() => openPublicationReview(publicationAttempt?.scope)} onDetails={() => changeArea("release")} onDismiss={() => setPublicationAttempt(null)} />
      </SiteAdminMessages>
      {calendarSync.needsAttention && area !== "release" && (area !== "content" || !selected) ? (
        <StatusNotice tone="warning"><strong>Calendar sync: {calendarSync.title}.</strong> {calendarSync.detail}</StatusNotice>
      ) : null}
      {(summary?.backup?.state === "failed" || summary?.backup?.state === "overdue") && area !== "release" && (area !== "content" || !selected) ? (
        <StatusNotice tone="warning">{summary.backup.message} The backup log is on the Mac mini.</StatusNotice>
      ) : null}

      {area === "content" ? (
        <section
          className={`${styles.workspaceGrid} ${styles.contentWorkspace}`}
          data-selected={selected ? "true" : "false"}
        >
          {renderContentLibrary()}

          {selected ? (
            <Card id="site-admin-editor-panel" className={styles.editorPanel}>
              <div className={styles.editorChrome} data-collection={selected.kind === "components" || undefined}>
                <div className={styles.editorToolbar}>
                  <Button
                    onClick={
                      componentReturnTarget?.fromIndex ? () => void openDocumentKind("pages") : componentReturnTarget
                        ? () => void returnToComponentOrigin()
                        : closeSelectedContent
                    }
                    className={styles.backToContentButton}
                    data-overview={(selected.kind === "components" && !componentReturnTarget) || undefined}
                    aria-label={`Back to ${componentReturnTarget && !componentReturnTarget.fromIndex ? backLabel : backLabel.toLowerCase()}`}
                    variant="ghost"
                    size="sm"
                  >
                    <span aria-hidden="true">‹</span><span>{backLabel}</span>
                  </Button>
                  {selected.kind === "components" ? <h2 className={styles.panelTitle}>{selected.title}</h2> : null}
                  <div className={styles.editorStatus}>
                    <span className={styles.statusPill} data-state={documentStatus.tone} role="status">
                      {documentStatus.label}
                    </span>
                    {selectedIsStructured ? (
                      <button
                        type="button"
                        className={styles.statusPill}
                        data-state={selectedVisibility.state}
                        onClick={toggleSelectedVisibility}
                        title={selectedVisibility.actionLabel}
                        aria-label={selectedVisibility.actionLabel}
                      >
                        {selectedVisibility.label}
                      </button>
                    ) : null}
                    {openDocumentIssues.length ? renderDocumentIssues(openDocumentIssues)
                      : !selectedDirty && contentSavedAt ? <span className={styles.editorHint} data-save-time>Saved {formatTime(contentSavedAt)}</span> : null}
                  </div>
                  <div className={styles.editorTools}>
                    {localDraftSnapshot ? (
                      <Button onClick={restoreLocalDraft} variant="subtle" tone="warning" size="sm">Restore local draft</Button>
                    ) : null}
                    {publicationReviewError && !originatingProgress ? (
                      <Button onClick={() => void refreshPublicationReview()} variant="subtle" size="sm">Retry status</Button>
                    ) : null}
                    {collectionDraft || selectedCourse ? (
                      <Button onClick={() => setCollectionPreviewOpen(true)} variant="ghost" size="sm">Preview draft</Button>
                    ) : null}
                    {documentLiveHref || collectionLiveHref ? (
                      reviewForControls
                        ? <Button href={documentLiveHref || collectionLiveHref} external variant="ghost" size="sm">View live</Button>
                        : <Button disabled variant="ghost" size="sm">View live</Button>
                    ) : null}
                    {selectedCollectionPage ? (
                      <Button variant="ghost" size="sm" onClick={() => void selectContent("pages", selectedCollectionPage.slug)
                        .then((opened) => { if (opened) { setComponentReturnTarget(null); setInspectorOpen(true); } })}>Page settings</Button>
                    ) : null}
                    {selectedManagedComponent ? (
                      <Button variant="ghost" size="sm" onClick={() => editManagedComponent(selectedManagedComponent)}>Entries · {countLabel(selectedManagedSummary?.count)}</Button>
                    ) : null}
                    <Button
                      id="site-admin-inspector-trigger"
                      onClick={() => setInspectorOpen((current) => !current)}
                      variant="ghost"
                      size="sm"
                      aria-expanded={inspectorOpen}
                    >
                      Inspector
                    </Button>
                  </div>
                  <div className={styles.editorSaving}>
                    <SaveButton
                      onClick={() => void saveSelectedContent()}
                      aria-busy={saving}
                      pending={selectedDirty}
                      disabled={saving || componentSaveBlocked || Boolean(conflict)}
                    >
                      Save draft
                    </SaveButton>
                    <SiteAdminPublishButton waiting={editorPublication?.kind === "review"} detail={editorPublication?.kind === "review" ? editorPublication.detail : undefined} unsaved={collectionEditorActions.publishUnsaved}
                      disabled={collectionEditorActions.publishDisabled} onPublish={() => publishFromEditor()} />
                  </div>
                </div>
                {editorStatusAdvisory ? <p className={styles.editorHint} role="status">{editorStatusAdvisory}</p> : null}
              </div>
                {selected.kind !== "components" ? <div className={styles.editorHeading}>
                  {selectedPageParents.length ? <nav className={styles.pageBreadcrumb} aria-label="Page location">
                    <ol>{selectedPageParents.map((page) => <li key={page.slug}>{page.title}</li>)}</ol>
                  </nav> : null}
                  {selectedIsStructured ? <h2 className={styles.titleEditor} aria-label={contentForm.title || "Untitled"}>
                    <span aria-hidden="true" className={styles.titleMeasure}>{contentForm.title || "Untitled"}</span>
                    <textarea rows={1} className={styles.editableTitle} data-document-field="title" aria-label="Title" placeholder="Untitled"
                      aria-describedby={documentIssues.some(issue => issue.field === "title") ? "document-title-problem" : undefined}
                      aria-invalid={documentIssues.some(issue => issue.field === "title")} value={contentForm.title} disabled={blockingMutation}
                      onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); focusDocumentField("body"); } }}
                      onChange={event => updateContentField("title", event.target.value.replace(/[\r\n]+/g, " "))} />
                  </h2> : <h2 className={styles.panelTitle}>{selected.title}</h2>}
                  {selectedIsStructured && documentIssues.some(issue => issue.field === "title") ? <small id="document-title-problem" className={styles.fieldError}>{documentIssues.find(issue => issue.field === "title")?.message}</small> : null}
                  {selected.meta ? <p className={styles.cardText}>{selected.meta}</p> : null}
                </div> : null}
                {selected.raw ? <p className={styles.validationSummary} role="status">This document could not be read as structured content. Repair the source, then save to return to the regular editor.</p> : null}
                {selectedIsStructured ? (
                  <>
                    {selectedManagedComponent ? (
                      <>
                        <p className={styles.editorHint}>This page shows the entries of {selectedManagedComponent.label}. Its own settings are in the Inspector.</p>
                        <details className={styles.editorDetails}>
                          <summary>
                            <span>Page source</span>
                            <small>Advanced · {selected.id}.mdx</small>
                          </summary>
                          <div className={styles.editorDetailsBody}>
                            <div className={styles.editorBodyShell}>
                              <SiteAdminMarkdownEditor
                                label={`${selected.title} body`}
                                persistenceKey={`${actor}:${selected.kind}:${selected.id}`}
                                pagePreview={{ title: contentForm.title, routePath: selected.href, document: { kind: selected.kind === "posts" ? "posts" : "pages", slug: selected.id, source: selectedSourceDraft } }}
                                value={contentForm.body}
                                onChange={(body) =>
                                  setContentForm((current) => ({
                                    ...current,
                                    body,
                                  }))
                                }
                                minHeight={320}
                                size="large"
                                blocking={blockingMutation}
                                initialMode="source"
                                visualEditing={false}
                              />
                            </div>
                          </div>
                        </details>
                      </>
                    ) : (
                      <>
                      {selectedCourse ? <>
                        <SiteAdminCourseEditor key={selected.id} course={selectedCourse} disabled={blockingMutation}
                          onChange={(course) => updateContentField("course", course)} />
                        {/* Below the schedule: a row that is not filled in yet must not push the others down. */}
                        {renderDocumentIssues(documentIssues.filter(({ field }) => field.startsWith("course.")))}
                        <div className={styles.editorSectionHeading}>
                          <h3>Page text</h3>
                          <p className={styles.editorHint}>Optional. It comes between the course details and the schedule.</p>
                        </div>
                      </> : null}
                      <div className={styles.editorBodyShell} data-document-field="body">
                        <SiteAdminMarkdownEditor
                          label={`${selected.title} body`}
                          persistenceKey={`${actor}:${selected.kind}:${selected.id}`}
                          focusRequest={documentFocusRequest}
                          bioTemplate={selected.kind === "pages" && selected.id.toLowerCase() === "bio"}
                          pagePreview={selectedCourse ? undefined : { title: contentForm.title, routePath: selected.href, document: { kind: selected.kind === "posts" ? "posts" : "pages", slug: selected.id, source: selectedSourceDraft } }}
                          value={contentForm.body}
                          onChange={(body) =>
                            setContentForm((current) => ({
                              ...current,
                              body,
                            }))
                          }
                          minHeight={selectedCourse ? 240 : 560}
                          size="large"
                          blocking={blockingMutation}
                          onEditComponent={editComponentByEmbedTag}
                        />
                      </div>
                      </>
                    )}
                  </>
                ) : (
                  <>
                    {collectionDraft ? (
                      <SiteAdminCollectionEditors
                        draft={collectionDraft} actions={collectionActions} collectionEditorActions={collectionEditorActions}
                        componentSearch={componentSearch} setComponentSearch={setComponentSearch}
                        componentGrouping={componentGrouping} setComponentGrouping={setComponentGrouping}
                        componentExpandedIds={componentExpandedIds} setComponentExpandedIds={setComponentExpandedIds}
                        selectedComponentIssues={selectedComponentIssues} reviewComponentIssue={reviewComponentIssue}
                        selected={selected} collectionSource={collectionSource} applyCollectionSource={applyCollectionSource}
                        blockingMutation={blockingMutation} dragPropsForEntry={collectionDrag.entryProps}
                        issuesForComponentEntry={issuesForComponentEntry} componentBaselineFingerprints={componentBaselineFingerprints}
                        toggleComponentEntry={toggleComponentEntry} addCourseToTerm={addCourseToTerm} setGroupEdit={setGroupEdit} teachingDefaultsRef={teachingDefaultsRef} pages={pages?.pages ?? []}
                      />
                    ) : (
                      <div className={styles.editorBodyShell} data-document-field="body">
                        <SiteAdminMarkdownEditor
                          label={`${selected.title} source`}
                          persistenceKey={`${actor}:${selected.kind}:${selected.id}`}
                          focusRequest={documentFocusRequest}
                          pagePreview={{ title: selected.title, routePath: selected.href, document: selected.kind === "components" ? undefined : { kind: selected.kind, slug: selected.id, source: selectedSourceDraft } }}
                          value={sourceDraft}
                          onChange={setSourceDraft}
                          minHeight={560}
                          size="large"
                          blocking={blockingMutation}
                          initialMode="source"
                          visualEditing={false}
                        />
                      </div>
                    )}
                  </>
                )}
            </Card>
          ) : (
            showCollectionIndex ? renderCollectionIndex() : renderDocumentIndex()
          )}
          {inspectorOpen ? (
            <button
              type="button"
              className={styles.inspectorScrim}
              aria-hidden="true"
              tabIndex={-1}
              onClick={() => setInspectorOpen(false)}
            />
          ) : null}
          <Card
            id="site-admin-inspector"
            className={styles.inspectorPanel}
            data-open={inspectorOpen ? "true" : "false"}
            role="dialog"
            aria-modal="true"
            aria-label="Draft settings"
            aria-hidden={!inspectorOpen}
            inert={!inspectorOpen}
            tabIndex={-1}
          >
            {selected ? (
              <>
                <div className={styles.panelHeader}>
                  <div>
                    <p className={styles.cardLabel}>Inspector</p>
                    <h2 className={styles.panelTitle}>Draft settings</h2>
                  </div>
                  <Button
                    data-inspector-close
                    onClick={() => setInspectorOpen(false)}
                    variant="ghost"
                    size="sm"
                  >
                    Close
                  </Button>
                </div>

                <section className={styles.inspectorSection}>
                  <p className={styles.inspectorLabel}>State</p>
                  <div className={styles.inspectorPills}>
                    <span className={styles.statusPill} data-state={documentStatus.tone}>
                      {documentStatus.label}
                    </span>
                    {selectedIsStructured ? (
                      <button
                        type="button"
                        className={styles.statusPill}
                        data-state={selectedVisibility.state}
                        onClick={toggleSelectedVisibility}
                        title={selectedVisibility.actionLabel}
                        aria-label={selectedVisibility.actionLabel}
                      >
                        {selectedVisibility.label}
                      </button>
                    ) : null}
                  </div>
                  {editorStatusAdvisory ? <p className={styles.editorHint}>{editorStatusAdvisory}</p>
                    : !selectedDirty && contentSavedAt ? <p className={styles.editorHint}>Saved {formatTime(contentSavedAt)}</p> : null}
                </section>

                {inspectorOpen && selectedIsStructured && selected.kind !== "components" && selected.href ? (
                  <SiteAdminPageAccess key={selected.href} href={selected.href} disabled={blockingMutation} onSaved={recordSavedContent} />
                ) : null}

                {selectedIsStructured ? (
                  <section className={styles.inspectorSection}>
                    <p className={styles.inspectorLabel}>Metadata</p>
                    {isDeleteSupported(selected.kind) ? (
                      <div className={styles.slugMoveRow}>
                        <label className={styles.fieldLabel}>
                          Slug
                          <input
                            className={styles.textField}
                            value={slugDraft}
                            onChange={(event) => setSlugDraft(event.target.value)}
                            spellCheck={false}
                          />
                        </label>
                        <Button
                          onClick={() => void moveSelectedContent()}
                          variant="subtle"
                          size="sm"
                          disabled={saving || selectedDirty || !slugDirty}
                        >
                          Rename
                        </Button>
                      </div>
                    ) : null}
                    {selectedCourseSlug && selectedCourseSlug !== slugDraft.trim() ? (
                      <p className={styles.editorHint}>
                        The usual address of this course is /{selectedCourseSlug}.{" "}
                        <Button variant="ghost" size="sm" onClick={() => setSlugDraft(selectedCourseSlug)}>Use it</Button>
                      </p>
                    ) : null}
                    {selected.kind === "posts" ? (
                      <label className={styles.fieldLabel}>
                        Date
                        <input
                          className={styles.textField}
                          type="date"
                          data-document-field="date"
                          aria-label="Date"
                          aria-invalid={documentIssues.some((issue) => issue.field === "date")}
                          aria-describedby={documentIssues.some((issue) => issue.field === "date") ? "document-date-problem" : undefined}
                          value={contentForm.date}
                          onChange={(event) => updateContentField("date", event.target.value)}
                        />
                        {documentIssues.find((issue) => issue.field === "date") ? <small id="document-date-problem" className={styles.fieldError}>{documentIssues.find((issue) => issue.field === "date")?.message}</small> : null}
                      </label>
                    ) : (
                      <label className={styles.fieldLabel}>
                        Updated
                        <input
                          className={styles.textField}
                          type="date"
                          data-document-field="updated"
                          aria-invalid={documentIssues.some((issue) => issue.field === "updated")}
                          aria-describedby={documentIssues.some((issue) => issue.field === "updated") ? "document-updated-problem" : undefined}
                          value={contentForm.updated}
                          onChange={(event) => updateContentField("updated", event.target.value)}
                        />
                        {documentIssues.find((issue) => issue.field === "updated") ? <small id="document-updated-problem" className={styles.fieldError}>{documentIssues.find((issue) => issue.field === "updated")?.message}</small> : null}
                      </label>
                    )}
                    <label className={styles.checkField}>
                      <input
                        type="checkbox"
                        checked={!contentForm.draft}
                        onChange={(event) => updateContentField("draft", !event.target.checked)}
                      />
                      Visible on the public site
                    </label>
                    {selected.kind === "pages" && !selectedManagedComponent ? (
                      <label className={styles.checkField}>
                        <input
                          type="checkbox"
                          checked={Boolean(selectedCourse)}
                          onChange={(event) => makeCoursePage(event.target.checked)}
                        />
                        Course page with a schedule
                      </label>
                    ) : null}
                    <label className={styles.fieldLabel}>
                      Description
                      <textarea
                        className={styles.textArea}
                        rows={3}
                        value={contentForm.description}
                        onChange={(event) => updateContentField("description", event.target.value)}
                        placeholder="Optional"
                      />
                    </label>
                    {selected.kind === "posts" ? (
                      <>
                        <label className={styles.fieldLabel}>
                          Tags
                          <input
                            className={styles.textField}
                            value={contentForm.tags}
                            onChange={(event) => updateContentField("tags", event.target.value)}
                            placeholder="Comma separated"
                          />
                        </label>
                        <div className={styles.assetField}>
                          <label className={styles.fieldLabel}>
                            Cover
                            <input
                              className={styles.textField}
                              data-document-field="cover"
                              aria-label="Cover"
                              aria-invalid={documentIssues.some((issue) => issue.field === "cover")}
                              aria-describedby={documentIssues.some((issue) => issue.field === "cover") ? "document-cover-problem" : undefined}
                              value={contentForm.cover}
                              onChange={(event) => updateContentField("cover", event.target.value)}
                              placeholder="Optional"
                            />
                            {documentIssues.find((issue) => issue.field === "cover") ? <small id="document-cover-problem" className={styles.fieldError}>{documentIssues.find((issue) => issue.field === "cover")?.message}</small> : null}
                          </label>
                          <Button
                            onClick={() => setAssetPickerTarget("cover")}
                            variant="subtle"
                            size="sm"
                          >
                            Choose
                          </Button>
                        </div>
                        <div className={styles.assetField}>
                          <label className={styles.fieldLabel}>
                            Share image
                            <input
                              className={styles.textField}
                              data-document-field="ogImage"
                              aria-label="Share image"
                              aria-invalid={documentIssues.some((issue) => issue.field === "ogImage")}
                              aria-describedby={documentIssues.some((issue) => issue.field === "ogImage") ? "document-ogImage-problem" : undefined}
                              value={contentForm.ogImage}
                              onChange={(event) => updateContentField("ogImage", event.target.value)}
                              placeholder="Optional"
                            />
                            {documentIssues.find((issue) => issue.field === "ogImage") ? <small id="document-ogImage-problem" className={styles.fieldError}>{documentIssues.find((issue) => issue.field === "ogImage")?.message}</small> : null}
                          </label>
                          <Button
                            onClick={() => setAssetPickerTarget("ogImage")}
                            variant="subtle"
                            size="sm"
                          >
                            Choose
                          </Button>
                        </div>
                      </>
                    ) : null}
                  </section>
                ) : null}

                {selectedManagedComponent ? (
                  <section className={styles.inspectorSection}>
                    <p className={styles.inspectorLabel}>Collection on this page</p>
                    <div className={styles.inspectorStat}>
                      <span>{selectedManagedComponent.label}</span>
                      <strong>{entryCountLabel(selectedManagedSummary?.count)}</strong>
                    </div>
                    <Button
                      onClick={() => editManagedComponent(selectedManagedComponent)}
                      variant="subtle"
                      size="sm"
                    >
                      Edit entries
                    </Button>
                  </section>
                ) : null}

                <section className={styles.inspectorSection}>
                  <p className={styles.inspectorLabel}>Version history</p>
                  <SiteAdminVersionHistory
                    path={versionPathFor(selected.kind, selected.id)}
                    currentSource={selectedSourceDraft}
                    currentVersion={selected.version}
                    beforeRestore={navigation.authorize}
                    onRestoringChange={setVersionRestoring}
                    onRestored={async () => {
                      setBlockingMutation(true);
                      const token = selectionGateRef.current.current();
                      try {
                        clearLocalDraft(`${actor}:${selected.kind}`, selected.id);
                        const detail = await readJson<EditableDetailPayload>(
                          endpointFor(selected.kind, selected.id),
                        );
                        applySelectedDetail(selected.kind, selected.id, detail, token);
                        await refreshLists();
                        recordSavedContent();
                        await refreshSummaryOnly();
                        setNotice("Earlier version restored. Publish to show it on the site.");
                      } finally {
                        setBlockingMutation(false);
                      }
                    }}
                  />
                </section>

                {isDeleteSupported(selected.kind) ? (
                  <details className={`${styles.editorDetails} ${styles.dangerZone}`}>
                    <summary>
                      <span>Danger zone</span>
                      <small>Delete this {KIND_NOUNS[selected.kind]}</small>
                    </summary>
                    <div className={styles.editorDetailsBody}>
                      <p className={styles.editorHint}>
                        Deleting removes this draft now, and its public page once you publish. To bring
                        it back, open {titleForKind(selected.kind)} and choose Deleted {selected.kind}.
                      </p>
                      <div className={styles.panelActions}>
                        <Button
                          onClick={() => void deleteSelectedContent()}
                          variant="subtle"
                          tone="danger"
                          size="sm"
                          disabled={saving}
                        >
                          Delete {KIND_NOUNS[selected.kind]}
                        </Button>
                      </div>
                    </div>
                  </details>
                ) : null}
              </>
            ) : (
              <div className={styles.emptyInspector}>
                <p className={styles.cardLabel}>Inspector</p>
                <h2 className={styles.panelTitle}>No item selected</h2>
                <p className={styles.cardText}>
                  Select content to edit metadata, route, publish state, and recovery
                  information.
                </p>
              </div>
            )}
          </Card>
        </section>
      ) : null}

      {area === "content" && contentMode === "create" ? (
        <SiteAdminActionDialog title={`New ${KIND_NOUNS[createKind]}`} onClose={() => void closeComposer()} closeOnBackdrop busy={saving} wide>
          <fieldset className={styles.composerFields} disabled={saving}>
            <div className={styles.segmented} role="group" aria-label="New content type">
              {(["posts", "pages", "courses"] as const).map((value) => <button type="button" key={value}
                aria-pressed={createKind === value} data-active={createKind === value} onClick={() => { setComposerFocusRequest(0); composer.update({ kind: value }); }}>{titleForKind(value)}</button>)}
            </div>
            <input className={styles.editableTitle} data-start-here aria-label="Title" placeholder="Untitled" value={createTitle}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing || createKind === "courses") return;
                event.preventDefault();
                setComposerFocusRequest((count) => count + 1);
              }}
              onChange={(event) => composer.update({ title: event.target.value })} />
            {createKind === "courses" ? <>
              <CourseNameFields course={createCourse} onChange={(change) => composer.update({ course: { ...createCourse, ...change } })} />
              <p className={styles.editorHint}>{resolvedCreateSlug
                ? `The address will be /${resolvedCreateSlug}. It stays the same when the term is over.`
                : "The code and the term make the address of the course."} The schedule comes next.</p>
            </> : null}
            {createKind !== "courses" || createBody.trim() ? <SiteAdminMarkdownEditor label="New content body" value={createBody} onChange={(body) => composer.update({ body })}
              minHeight={220} placeholder="Start writing, or type / for commands…" blocking={saving} focusRequest={composerFocusRequest} immediate /> : null}
            <details className={styles.editorDetails}>
              <summary>Publication settings</summary>
              <div className={styles.editorDetailsBody}>
                <label className={styles.fieldLabel}>Slug<input className={styles.textField} value={createSlug}
                  onChange={(event) => composer.update({ slug: event.target.value })} placeholder={resolvedCreateSlug} /></label>
                {createKind === "posts" ? <label className={styles.fieldLabel}>Date<input type="date" className={styles.textField} value={createDate}
                  onChange={(event) => composer.update({ date: event.target.value })} /></label> : null}
                <label className={styles.fieldLabel}>Description<input className={styles.textField} value={createDescription}
                  onChange={(event) => composer.update({ description: event.target.value })} /></label>
                <label className={styles.checkField}><input type="checkbox" checked={createVisible}
                  onChange={(event) => composer.update({ visible: event.target.checked })} />Visible on the public site</label>
              </div>
            </details>
            {error ? <p role="alert">{error}</p> : null}
            <div className={styles.composerFooter}>
              <span role="status">{composer.storageFailed ? "Local recovery unavailable. Keep this editor open." : createDirty ? "Saved on this device only" : ""}</span>
              {createDirty ? <Button size="sm" variant="ghost" onClick={() => { if (window.confirm("Discard this new draft from this device?")) { composer.clear(); setContentMode("browse"); } }}>Discard draft</Button> : null}
              <Button onClick={() => void createContent()} tone="accent" size="sm" disabled={saving || !resolvedCreateSlug || !createTitle.trim()}>Create {KIND_NOUNS[createKind]}</Button>
            </div>
          </fieldset>
        </SiteAdminActionDialog>
      ) : null}

      {area === "media" ? (
        <SiteAdminMediaLibrary refresh={mediaRefresh} />
      ) : null}

      {area === "settings" ? (
        <SiteAdminSettingsPanel onDirtyChange={setSettingsDirty} onSavingChange={setSettingsSaving} navigationActions={settingsNavigationRef}
          {...publicationState("filesystem/site-config.json")} onSaved={recordSavedContent}
          onReview={() => openPublicationReview("document:filesystem/site-config.json")} />
      ) : null}

      {area === "release" ? (
        <section className={styles.releaseWorkspace}>
          <Card className={styles.releaseOverview}>
            <div className={styles.releaseHeader}>
                <h2 className={styles.panelTitle}>
                  {releaseIsRunning && releaseProgress
                    ? releaseProgress.label
                    : liveSync.state === "pending"
                      ? "Ready to publish"
                      : liveSync.state === "live"
                        ? "Everything is published"
                        : statusChecking
                          ? "Checking the public site"
                          : summaryError ? "Status unavailable" : "Status not confirmed"}
                </h2>
              {liveSync.state !== "live" || releaseIsRunning ? (
                <Button
                  onClick={() => openPublicationReview()}
                  tone="accent"
                  disabled={publishBlocked}
                >
                  {releaseSaving
                    ? "Starting"
                    : releaseIsRunning
                      ? liveStatusLabel
                      : "Publish…"}
                </Button>
              ) : null}
            </div>
            {releaseIsRunning && releaseProgress ? (
              <SiteAdminPublishingProgress progress={releaseProgress} />
            ) : (
              <p className={styles.cardText}>
                {liveSync.state === "pending"
                  ? `${liveSync.pendingCount || "Some"} saved change${
                      liveSync.pendingCount === 1 ? " is" : "s are"
                    } not on the public site yet.`
                  : liveSync.state === "live"
                    ? "Saved content matches the public site."
                    : statusChecking
                      ? "Comparing your saved content with the public site…"
                      : summaryError
                        ? `Could not load the status: ${summaryError}`
                        : "It is not certain that the public site shows your latest publication. Choose Refresh to check again."}
              </p>
            )}
            {publicationReview?.changes.length ? <ul className={styles.contentIndexList} aria-label="Not yet published">
              {publicationReview.changes.map((change) => {
                const what = <>
                  <span className={styles.contentIndexPrimary}>
                    <strong>{documentName(change.path)}</strong>
                    {changeSummary(change) ? <small>{changeSummary(change)}</small> : null}
                  </span>
                  {CHANGE_KIND_LABELS[change.kind] ? <span className={styles.contentIndexMeta}>
                    <span className={styles.contentStateBadge}>{CHANGE_KIND_LABELS[change.kind]}</span>
                  </span> : null}
                </>;
                return <li key={change.path}>{change.kind === "deleted" ? <div className={styles.contentIndexRow}>{what}</div>
                  : <button type="button" className={styles.contentIndexRow} onClick={() => void openSavedFile(change.path)}>{what}</button>}</li>;
              })}
            </ul> : null}
          </Card>

          <SiteAdminCalendarSync sync={summary?.calendar.sync} report={calendarSync} formatWhen={formatWhen} />

          <details
            className={styles.releaseDisclosure}
            open={releaseIsRunning ? true : undefined}
          >
            <summary>
              <span>
                <strong>Publishing history</strong>
                <small>Recent jobs, the Mac mini, and the backup</small>
              </span>
              <span className={styles.muted}>
                {releaseIsRunning
                  ? "Publishing"
                  : releaseJobs?.[0] ? describeReleaseJob(releaseJobs[0]).state : ""}
              </span>
            </summary>
            <div className={styles.releaseDisclosureBody}>
              <dl className={styles.kvGrid}>
                <div>
                  <dt>Last publication checked</dt>
                  <dd>{summary?.livePublication?.verifiedAt ? <time dateTime={summary.livePublication.verifiedAt}>{formatWhen(summary.livePublication.verifiedAt)}</time> : "Not confirmed"}</dd>
                </div>
                <div>
                  <dt>Mac mini that publishes</dt>
                  <dd>
                    {releaseProgress?.runnerState === "offline" ? "Offline"
                      : releaseRunner ? releaseRunner.status === "running" ? "Working" : "Ready"
                        : summaryError ? "Unavailable" : "Not seen yet"}
                  </dd>
                  {releaseRunner?.lastSeenAt ? <small>Last seen {formatWhen(releaseRunner.lastSeenAt)}</small> : null}
                </div>
                <div>
                  <dt>Backup</dt>
                  <dd>{summary?.backup ? BACKUP_STATE_LABELS[summary.backup.state] : "Unavailable"}</dd>
                  {summary?.backup ? <small>{summary.backup.message}</small> : null}
                </div>
              </dl>
              <div className={styles.releaseJobsHeader}>
                <strong>Recent jobs</strong>
                <Button onClick={() => void refreshReleaseJobs()} variant="subtle" size="sm">
                  Reload
                </Button>
              </div>
              {releaseJobsError ? (
                <p className={styles.cardText}>{releaseJobsError}</p>
              ) : releaseJobs === null ? (
                <LoadingState label="Loading recent jobs…" />
              ) : releaseJobs.length === 0 ? (
                <p className={styles.cardText}>Nothing has been published from here yet.</p>
              ) : (
                <ul className={styles.contentIndexList}>
                  {releaseJobs.slice(0, 6).map((job) => (
                    <li key={job.id}>
                      <div className={styles.contentIndexRow}>
                        <span className={styles.contentIndexPrimary}>
                          <strong>{describeReleaseJob(job).title}</strong>
                          {job.status === "failed" && job.error ? <small title={job.error}>{job.error}</small> : null}
                        </span>
                        <span className={styles.contentIndexMeta}>
                          <span className={styles.contentStateBadge} data-problem={job.status === "failed"}>{describeReleaseJob(job).state}</span>
                          <small>{formatWhen(job.finishedAt || job.createdAt)}</small>
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </details>

          <details className={styles.releaseDisclosure}>
            <summary>
              <span>
                <strong>Diagnostics and recovery</strong>
                <small>Technical details of the running version</small>
              </span>
            </summary>
            <div className={styles.releaseDisclosureBody}>
              <dl className={styles.kvGrid}>
                {liveBranch ? (
                  <div>
                    <dt>Branch</dt>
                    <dd>{liveBranch}</dd>
                  </div>
                ) : null}
                {liveCodeSha ? (
                  <div>
                    <dt>Code</dt>
                    <dd title={liveCodeSha}>{shortSha(liveCodeSha)}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>Live Worker</dt>
                  <dd title={summary?.livePublication?.workerVersionId}>{summary?.livePublication ? shortSha(summary.livePublication.workerVersionId) : "Unknown"}</dd>
                </div>
                <div>
                  <dt>Published content</dt>
                  <dd title={summary?.livePublication?.snapshotSha || undefined}>{summary?.livePublication?.snapshotSha ? shortSha(summary.livePublication.snapshotSha) : "Unknown"}</dd>
                </div>
              </dl>
              <SiteAdminStatusPanel />
              <div className={styles.linkRow}>
                <Link href="/api/site-admin/status">API status</Link>
                <Link href="/api/site-admin/mobile/summary">Summary</Link>
                <Link href="/api/site-admin/release-jobs">Release jobs</Link>
              </div>
            </div>
          </details>
        </section>
      ) : null}

      {area === "home" ? (
        <section className={styles.workspaceGrid}>
          {renderContentLibrary()}
          <SiteAdminHomeEditor home={home} homePersistence={homePersistence}
            homeTitle={homeTitle} setHomeTitle={setHomeTitle} homeBody={homeBody} setHomeBody={setHomeBody}
            homeDirty={homeDirty} saving={saving} publicationState={publicationState}
            onReview={() => openPublicationReview("document:home.json")} beforeRestore={navigation.authorize}
            onRestored={async () => { await refreshAll(); recordSavedContent(); setNotice("Earlier Home draft restored. Publish to show it on the site."); }}
            onRestoringChange={setVersionRestoring}
            actor={actor} blockingMutation={blockingMutation}
          />
        </section>
      ) : null}

      {area === "announcements" ? (
        <section className={styles.workspaceGrid}>
          {renderContentLibrary()}
          <SiteAdminAnnouncementsPanel
            actor={actor}
            {...publicationState("filesystem/announcements.json")}
            onReview={() => openPublicationReview("document:filesystem/announcements.json")}
            onDirtyChange={setAnnouncementDirty}
            onSavingChange={setAnnouncementSaving}
            beforeNavigate={navigation.authorize}
            navigationPending={navigation.pending}
            navigationActions={announcementNavigationRef}
            onSaved={(action) => {
              recordSavedContent();
              void refreshSummaryOnly();
              // The editor itself shows that a draft was saved.
              if (action !== "save") setNotice(action === "restore"
                ? "Earlier announcements restored. Publish to show them on the site."
                : "Announcement deleted. It stays on the site until you publish.");
            }}
          />
        </section>
      ) : null}

      {area === "now" ? (
        <section className={styles.workspaceGrid}>
          {renderContentLibrary()}
          <SiteAdminNowEditor now={now} nowPersistence={nowPersistence}
            nowText={nowText} setNowText={setNowText} nowDate={nowDate} setNowDate={setNowDate} nowContext={nowContext} setNowContext={setNowContext} nowLocation={nowLocation} setNowLocation={setNowLocation} editingHistoryId={editingHistoryId} setEditingHistoryId={setEditingHistoryId} historyText={historyText} setHistoryText={setHistoryText} historyDate={historyDate} setHistoryDate={setHistoryDate}
            nowDirty={nowDirty} saving={saving} publicationState={publicationState}
            onReview={() => openPublicationReview("document:now.json")} beforeRestore={navigation.authorize}
            onRestored={async () => { await refreshAll(); recordSavedContent(); setNotice("Earlier Now draft restored. Publish to show it on the site."); }}
            onRestoringChange={setVersionRestoring}
             formatWhen={formatWhen} saveHistoryEdit={saveHistoryEdit} startHistoryEdit={startHistoryEdit} deleteHistory={deleteHistory}
          />
        </section>
      ) : null}

      {assetPickerTarget ? (
        <div className={styles.drawerScrim} role="presentation">
          <div className={styles.mediaPickerDialog} role="dialog" aria-modal="true">
            <SiteAdminMediaLibrary
              mode="pick"
              kind="image"
              onClose={() => setAssetPickerTarget(null)}
              onSelect={(asset: SiteAdminAsset) => {
                const target = assetPickerTarget;
                setContentForm((current) => ({ ...current, [target]: asset.url }));
                setAssetPickerTarget(null);
              }}
            />
          </div>
        </div>
      ) : null}

      {groupEdit ? <SiteAdminCollectionGroupDialog group={groupEdit} onClose={() => setGroupEdit(null)} onApply={applyGroupChange} /> : null}

      {collectionPreviewOpen && selected?.kind === "components" ? <SiteAdminPagePreview title={selected.title} routePath={selected.href} component={selectedComponentName || undefined} source={selectedSourceDraft} onClose={() => setCollectionPreviewOpen(false)} /> : null}
      {collectionPreviewOpen && selected && selectedCourse ? <SiteAdminPagePreview title={contentForm.title} routePath={selected.href} document={{ kind: "pages", slug: selected.id, source: selectedSourceDraft }} source={contentForm.body} onClose={() => setCollectionPreviewOpen(false)} /> : null}

      {publishReviewOpen ? <SiteAdminPublicationReviewDialog
        review={publicationReview} loading={publicationReviewLoading || Boolean(publishRequest)} error={publicationReviewError}
        initialScope={publicationChoice.scope} note={publicationChoice.note}
        busy={releaseSaving} disabled={hasUnsavedChanges || saving || releaseSaving || releaseIsRunning || !contentPublishActionForBrowser()}
        hasUnsaved={hasUnsavedChanges && !publishRequest}
        onShow={(path) => void showHiddenDocument(path)}
        target={contentPublishActionForBrowser() === "publish-content-production" ? "the live site" : contentPublishActionForBrowser() === "publish-content-staging" ? "the test site" : ""}
        nameOf={documentName}
        readScope={readScopedPublicationReview}
        onClose={() => setPublishReviewOpen(false)} onRefresh={() => void refreshPublicationReview()} onConfirm={(reviewed) => void publishSavedContent(reviewed)}
        onIssue={async (issue) => {
          setPublishReviewOpen(false);
          if (!await openSavedFile(issue.path)) return;
          if (issue.path.startsWith("components/") && issue.entryId) focusComponentIssue({ entryId: issue.entryId, field: issue.field, message: issue.message });
          else if (issue.path.endsWith(".mdx")) focusDocumentField(issue.field);
        }}
      /> : null}

      <SiteAdminNavigationDialog guard={navigation} />
      {conflict ? (
        <SiteAdminConflictDialog
          conflict={conflict}
          busy={saving}
          onReload={reloadConflictVersion}
          onKeepMine={() => void keepConflictEdits()}
          onClose={() => setConflict(null)}
        />
      ) : null}
      {singletonConflict ? <SiteAdminConflictDialog conflict={singletonConflict} busy={saving}
        onClose={() => setSingletonConflict(null)}
        onReload={() => {
          const copy = singletonConflict;
          void (async () => {
            if (copy.kind === "home") {
              const remote = await readJson<HomePayload>("/api/site-admin/home");
              setHome(remote); setHomeTitle(remote.data.title || ""); setHomeBody(remote.data.bodyMdx || "");
              setHomeBaseline(`${remote.data.title || ""}\n${remote.data.bodyMdx || ""}`); homePersistence.dismiss(); homePersistence.resume();
            } else {
              const remote = await readJson<NowPayload>("/api/site-admin/now");
              const date = dateInputFromIso(remote.data.current.updatedAt);
              setNow(remote); setNowText(remote.data.current.text || ""); setNowContext(remote.data.current.context || ""); setNowLocation(remote.data.current.location || ""); setNowDate(date);
              setNowBaseline(`${remote.data.current.text || ""}\n${remote.data.current.context || ""}\n${remote.data.current.location || ""}\n${date}`); nowPersistence.dismiss(); nowPersistence.resume();
            }
            setSingletonConflict(null); setError("");
          })().catch((error) => setError(error instanceof Error ? error.message : String(error)));
        }}
        onKeepMine={() => {
          const copy = singletonConflict;
          void (copy.kind === "home" ? saveHome(copy.version) : saveNow(copy.version)).then((saved) => {
            if (saved) { setSingletonConflict(null); (copy.kind === "home" ? homePersistence : nowPersistence).resume(); }
          });
        }} /> : null}
    </main>
  );
}
