import {AppClient} from "@holochain/client";
import {AppletHash, SearchHit, SearchOptions, WAL, WeaveServices} from "@theweave/api";
import {wrapPathInSvg} from "@ddd-qc/we-utils";
import {GetStrategy} from "@holochain-open-dev/core-types";
import {mdiFileOutline} from "@mdi/js";
import {FilesApp} from "@files/app";
import {SearchableFile, searchFiles, settleWithin} from "./searchHits";

/** How long the search waits for the main view to load, before it loads the files itself */
const WAIT_MS = 10 * 1000;


/**
 * The app that Moss searches. Moss sends its search requests to the Tool's main view, which is the
 * iframe where `createFilesApplet()` builds this app, so the search reads the files it holds.
 */
let resolveApp: (app: FilesApp) => void;
const searchApp: Promise<FilesApp> = new Promise((resolve) => resolveApp = resolve);

export function setSearchApp(app: FilesApp) {
  resolveApp(app);
}


/** The files the app's own search shows: published files that are not deleted, and this agent's private files */
async function loadFiles(app: FilesApp): Promise<SearchableFile[]> {
  const ready = await settleWithin(app.localPerspectiveReady, WAIT_MS);
  const dvm = app.filesDvm;
  const delivery = dvm.deliveryZvm;
  if (!ready.ok) {
    /** The main view failed or is slow to load: query the private manifests here (one batch call) */
    console.warn("Files/we-applet/search(): local perspective not ready, loading files directly");
    await delivery.zomeProxy.queryAll();
  }
  /** The main view pulls the published files right after the local load: do it here if it has not happened yet */
  if (!ready.ok || delivery.probeDhtCount == 0) {
    await delivery.probeDht(GetStrategy.Local, true);
  }
  const tagging = dvm.taggingZvm.perspective;
  const dnaHash = dvm.cell.address.dnaId.hash;
  const files: SearchableFile[] = [];
  for (const [eh, pprm] of delivery.perspective.publicParcels.entries()) {
    files.push({
      wal: {hrl: [dnaHash, eh.hash]},
      name: pprm.description.name,
      tags: tagging.getTargetPublicTags(eh).concat(tagging.getTargetPrivateTags(eh)),
      time: pprm.creationTs,
      deleted: !!pprm.deleteInfo,
    });
  }
  for (const [eh, [manifest, ts]] of delivery.perspective.privateManifests.entries()) {
    files.push({
      wal: {hrl: [dnaHash, eh.hash]},
      name: manifest.description.name,
      tags: tagging.getTargetPrivateTags(eh),
      time: ts,
    });
  }
  return files;
}


/**
 * Files whose name or tags match the search, one hit per file. Opening a hit opens the file view.
 * The time of a hit is the action timestamp of the publication, or of the manifest for a private file.
 */
export async function searchAssets(
  _appletClient: AppClient,
  _appletHash: AppletHash,
  _weServices: WeaveServices,
  searchFilter: string,
  options: SearchOptions,
): Promise<SearchHit[]> {
  if (!searchFilter.trim()) return [];
  const app = await settleWithin(searchApp, WAIT_MS);
  if (!app.ok) return [];
  let files: SearchableFile[];
  try {
    files = await loadFiles(app.value);
  } catch (e) {
    console.warn("Files/we-applet/search(): failed to load files", e);
    return [];
  }
  return searchFiles(files, searchFilter, options, wrapPathInSvg(mdiFileOutline));
}


/** For a Moss that does not call searchAssets: the same files, as plain WALs */
export async function search(appletClient: AppClient, appletHash: AppletHash, weServices: WeaveServices, searchFilter: string): Promise<Array<WAL>> {
  const hits = await searchAssets(appletClient, appletHash, weServices, searchFilter, {limit: 50, maxMatchesPerHit: 0});
  return hits.map((h) => h.wal);
}
