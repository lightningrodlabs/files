import {describe, expect, it, vi} from "vitest";
import type {WAL} from "@theweave/api";
import {mostRecentHits, SearchableFile, searchFiles, settleWithin, snippetOf, toMs} from "./searchHits";

const ICON = "icon";
const opts = {limit: 10, maxMatchesPerHit: 3};

function wal(n: number): WAL {
  return {hrl: [new Uint8Array([1]), new Uint8Array([n])]};
}

function file(n: number, name: string, tags: string[] = [], time?: number, deleted?: boolean): SearchableFile {
  return {wal: wal(n), name, tags, time, deleted};
}


describe("searchFiles", () => {
  it("returns nothing for an empty query", () => {
    expect(searchFiles([file(1, "report.pdf")], "  ", opts, ICON)).toEqual([]);
  });

  it("gives a name-only match without matches", () => {
    const hits = searchFiles([file(1, "Report.pdf", ["misc"], 5_000_000)], "report", opts, ICON);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.assetInfo).toEqual({name: "Report.pdf", icon_src: ICON});
    expect(hits[0]!.matches).toBeUndefined();
    expect(hits[0]!.matchCount).toBeUndefined();
    expect(hits[0]!.lastModified).toBe(5_000);
  });

  it("gives tag matches with a label and snippet", () => {
    const hits = searchFiles([file(1, "a.png", ["holiday", "Beach Holidays", "work"])], "holiday", opts, ICON);
    expect(hits[0]!.matches).toEqual([
      {snippet: {before: "", match: "holiday", after: ""}, label: "Tag"},
      {snippet: {before: "Beach ", match: "Holiday", after: "s"}, label: "Tag"},
    ]);
    expect(hits[0]!.matchCount).toBeUndefined();
  });

  it("cuts matches to maxMatchesPerHit and sets matchCount", () => {
    const hits = searchFiles([file(1, "a.png", ["x1", "x2", "x3", "x4"])], "x", {limit: 10, maxMatchesPerHit: 2}, ICON);
    expect(hits[0]!.matches).toHaveLength(2);
    expect(hits[0]!.matchCount).toBe(4);
  });

  it("with maxMatchesPerHit 0 keeps no matches but counts them", () => {
    const hits = searchFiles([file(1, "a.png", ["x1"])], "x", {limit: 10, maxMatchesPerHit: 0}, ICON);
    expect(hits[0]!.matches).toBeUndefined();
    expect(hits[0]!.matchCount).toBe(1);
  });

  it("sorts by lastModified, most recent first, no time last, and cuts to limit", () => {
    const files = [
      file(1, "doc old", [], 1_000_000),
      file(2, "doc none"),
      file(3, "doc new", [], 3_000_000),
      file(4, "doc mid", [], 2_000_000),
    ];
    const all = searchFiles(files, "doc", opts, ICON);
    expect(all.map((h) => h.assetInfo.name)).toEqual(["doc new", "doc mid", "doc old", "doc none"]);
    expect(all[3]!.lastModified).toBeUndefined();
    const cut = searchFiles(files, "doc", {limit: 2, maxMatchesPerHit: 3}, ICON);
    expect(cut.map((h) => h.assetInfo.name)).toEqual(["doc new", "doc mid"]);
  });

  it("leaves out deleted files", () => {
    const hits = searchFiles([file(1, "doc a", [], 1, true), file(2, "doc b")], "doc", opts, ICON);
    expect(hits.map((h) => h.assetInfo.name)).toEqual(["doc b"]);
  });

  it("gives one hit per file", () => {
    const hits = searchFiles([file(1, "doc", [], 2_000), file(1, "doc", [], 2_000)], "doc", opts, ICON);
    expect(hits).toHaveLength(1);
  });

  it("leaves out files that do not match", () => {
    expect(searchFiles([file(1, "a.png", ["b"])], "zzz", opts, ICON)).toEqual([]);
  });
});


describe("helpers", () => {
  it("toMs divides microseconds and treats 0 as unknown", () => {
    expect(toMs(1_700_000_000_123_456)).toBe(1_700_000_000_123);
    expect(toMs(0)).toBeUndefined();
    expect(toMs(undefined)).toBeUndefined();
  });

  it("snippetOf adds ellipses around long text", () => {
    const s = snippetOf("a".repeat(50) + "key" + "b".repeat(50), "key")!;
    expect(s.match).toBe("key");
    expect(s.before.startsWith("…")).toBe(true);
    expect(s.after.endsWith("…")).toBe(true);
  });

  it("mostRecentHits puts hits without time last", () => {
    const hits = [{wal: wal(1), assetInfo: {name: "a", icon_src: ""}}, {wal: wal(2), assetInfo: {name: "b", icon_src: ""}, lastModified: 1}];
    expect(mostRecentHits(hits, 5).map((h) => h.assetInfo.name)).toEqual(["b", "a"]);
  });
});


describe("settleWithin (fallback when the main view does not load)", () => {
  it("gives the value of a promise that resolves in time", async () => {
    expect(await settleWithin(Promise.resolve(7), 100)).toEqual({ok: true, value: 7});
  });

  it("falls back when the promise rejects", async () => {
    expect(await settleWithin(Promise.reject(new Error("load failed")), 100)).toEqual({ok: false});
  });

  it("falls back when the promise never settles", async () => {
    vi.useFakeTimers();
    try {
      const result = settleWithin(new Promise<number>(() => {}), 10_000);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await result).toEqual({ok: false});
    } finally {
      vi.useRealTimers();
    }
  });
});
