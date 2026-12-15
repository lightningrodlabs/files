/** The pure part of the Moss search: matching files and building hits. Only type imports, so node can test it. */
import type {SearchHit, SearchMatch, SearchOptions, WAL} from "@theweave/api";


/** A file that the search looks at. */
export interface SearchableFile {
  /** WAL of the file's manifest */
  wal: WAL,
  name: string,
  /** The tags on the file, public and private */
  tags: string[],
  /** Action timestamp of the manifest or of its publication, in microseconds */
  time?: number | undefined,
  /** The publication was deleted */
  deleted?: boolean | undefined,
}

export interface Snippet {
  before: string,
  match: string,
  after: string,
}

/** Characters of text on each side of the match in a snippet */
const RADIUS = 40;


/** Holochain times are in microseconds, Moss's in milliseconds. A missing or 0 time is unknown. */
export function toMs(us: number | undefined): number | undefined {
  if (us === undefined || !Number.isFinite(us) || us <= 0) return undefined;
  return Math.floor(us / 1000);
}


/** The first place where `filterLC` occurs in `text`, with text on each side, or undefined. */
export function snippetOf(text: string, filterLC: string): Snippet | undefined {
  const flat = text.replace(/\s+/g, " ").trim();
  const start = flat.toLowerCase().indexOf(filterLC);
  if (!filterLC || start < 0) return undefined;
  const end = start + filterLC.length;
  const from = Math.max(0, start - RADIUS);
  const to = Math.min(flat.length, end + RADIUS);
  return {
    before: (from > 0 ? "…" : "") + flat.slice(from, start),
    match: flat.slice(start, end),
    after: flat.slice(end, to) + (to < flat.length ? "…" : ""),
  };
}


/** Most recent first, hits without a time last, then cut to `limit`. */
export function mostRecentHits(hits: SearchHit[], limit: number): SearchHit[] {
  const sorted = [...hits].sort((a, b) => {
    if (a.lastModified === undefined) return b.lastModified === undefined ? 0 : 1;
    if (b.lastModified === undefined) return -1;
    return b.lastModified - a.lastModified;
  });
  return sorted.slice(0, Math.max(0, limit));
}


/**
 * Files whose name or tags contain the search text, ignoring case. One hit per file. A match in
 * the name gives no `matches`; each matching tag is a match labelled "Tag".
 */
export function searchFiles(files: SearchableFile[], searchFilter: string, options: SearchOptions, iconSrc: string): SearchHit[] {
  const filterLC = searchFilter.trim().toLowerCase();
  if (!filterLC) return [];
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (file.deleted) continue;
    const nameMatches = file.name.toLowerCase().includes(filterLC);
    const tagMatches: SearchMatch[] = [];
    for (const tag of new Set(file.tags)) {
      const snippet = snippetOf(tag, filterLC);
      if (snippet) tagMatches.push({snippet, label: "Tag"});
    }
    if (!nameMatches && !tagMatches.length) continue;
    /** A file can be listed twice, for example as a private and a public manifest */
    const key = Array.from(file.wal.hrl[1]).join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    const hit: SearchHit = {wal: file.wal, assetInfo: {name: file.name, icon_src: iconSrc}};
    const lastModified = toMs(file.time);
    if (lastModified !== undefined) hit.lastModified = lastModified;
    const kept = tagMatches.slice(0, Math.max(0, options.maxMatchesPerHit));
    if (kept.length) hit.matches = kept;
    if (tagMatches.length > kept.length) hit.matchCount = tagMatches.length;
    hits.push(hit);
  }
  return mostRecentHits(hits, options.limit);
}


/**
 * Waits for `promise` at most `ms`. Resolves `{ok: true, value}` if it resolved in time, and
 * `{ok: false}` if it rejected or did not settle in time. Never rejects.
 */
export async function settleWithin<T>(promise: Promise<T>, ms: number): Promise<{ok: true, value: T} | {ok: false}> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ok: false}>((resolve) => timer = setTimeout(() => resolve({ok: false}), ms));
  const settled = promise.then((value) => ({ok: true as const, value}), () => ({ok: false as const}));
  try {
    return await Promise.race([settled, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
