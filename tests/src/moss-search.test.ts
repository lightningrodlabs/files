import { assert, test, vi } from 'vitest';
import { runScenario } from '@holochain-open-dev/tryorama';
import type { AppWebsocket } from '@holochain/client';
import { CustomElementRegistry } from '@lit-labs/ssr-dom-shim';
import { ConductorAppProxy, EntryId, HappViewModel } from '@ddd-qc/lit-happ';
import { DELIVERY_INTERGRITY_ZOME_NAME } from '@ddd-qc/delivery';
import { GetStrategy } from '@holochain-open-dev/core-types';

import { FILES_DEFAULT_ROLE_NAME, FilesDvm, splitFile } from '../../webcomponents/src/index';
import { DEFAULT_FILES_DEF } from '../../webapp/src/happDef';
import { getAssetInfo } from '../../we-applet/src/appletServices/getAssetInfo';
import { expectSearchContract } from './weave-test-kit/expect-search-contract';

const happPath = process.cwd() + '/../artifacts/files.happ';
const appSource = { appBundleSource: { type: 'path' as const, value: happPath } };

const SEARCH = '../../we-applet/src/appletServices/search';
type SearchModule = typeof import('../../we-applet/src/appletServices/search');

// The Moss search of Files reads the view models of the main view (`FilesApp.filesDvm`).
// `FilesApp` itself is a Lit element that needs a browser (its page imports Vaadin, which
// needs `document`), so this test builds what `FilesApp` builds, in the same order:
// `HappElement.constructHvm()`, `FilesApp.hvmConstructed()` and
// `FilesApp.perspectiveInitializedFromLocal()`. The view models are the UI's own.
async function openSession(appWs: AppWebsocket, load: boolean): Promise<FilesDvm> {
  // What a view model needs of the Lit element that holds it.
  const host: any = Object.assign(new EventTarget(), { addController() {}, requestUpdate() {} });
  const hvmDef = { ...DEFAULT_FILES_DEF, id: appWs.installedAppId };
  const appProxy = await ConductorAppProxy.new(hvmDef.id, { socket: appWs, timeout: 20 * 1000 }, 'FIXME');
  const hvm = await HappViewModel.new(host, appProxy, hvmDef, true);
  const dvm = hvm.getDvm(FilesDvm.DEFAULT_BASE_ROLE_NAME) as FilesDvm;
  for (const zvm of [dvm.deliveryZvm, dvm.filesZvm, dvm.taggingZvm, dvm.profilesZvm]) {
    appProxy.getCellProxy(zvm.cell.address).setCanThrottle(false);
  }
  if (load) {
    await hvm.initializePerspectiveFromLocal();
    await dvm.profilesZvm.probeAllProfiles(GetStrategy.Local);
    hvm.probeAll(GetStrategy.Local);
  }
  return dvm;
}

async function waitFor<T>(what: string, fn: () => T | Promise<T>): Promise<NonNullable<T>> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const value = await fn();
    if (value) return value as NonNullable<T>;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

// Writes one small file with the calls that the view model makes for the "Add file" dialog
// (store-dialog.ts, then FilesDvm.writeChunks() and handleDeliveryEntryPulse()): the chunks,
// the manifest (published to the group, or private), then the tags on the manifest.
// The test awaits each step. The view model starts each next step from a signal.
function fileWriter(dvm: FilesDvm) {
  return async (name: string, isPrivate: boolean, tags: string[]): Promise<EntryId> => {
    const file = new File([`content of ${name}`], name, { type: 'text/plain' });
    const split = await splitFile(file, dvm.dnaProperties.maxChunkSize);
    const chunks = split.chunks.map((data) => ({ data_hash: split.dataHash, data }));
    if (isPrivate) {
      const ehs = await dvm.filesZvm.zomeProxy.writePrivateFileChunks(chunks);
      const eh = await dvm.filesZvm.commitPrivateManifest(file, split.dataHash, ehs.map((eh) => new EntryId(eh)));
      await dvm.taggingZvm.tagPrivateEntry(eh, tags, name);
      return eh;
    }
    const ehs = await dvm.filesZvm.zomeProxy.writePublicFileChunks(chunks);
    await dvm.filesZvm.publishFileManifest(file, split.dataHash, ehs.map((eh) => new EntryId(eh)));
    // `publish_file_manifest` returns the hash of the public parcel. The file is known by the hash of its manifest.
    const eh = await waitFor(`the public parcel of ${name}`, () =>
      Array.from(dvm.deliveryZvm.perspective.publicParcels.entries())
        .find(([_eh, pprm]) => pprm.description.name === name)?.[0]);
    await dvm.taggingZvm.tagPublicEntry(eh, tags, name);
    return eh;
  };
}

// Runs the tool's own Moss search (we-applet/src/appletServices) over files that a real
// conductor holds. The unit tests give `searchFiles` hand-built files, so they cannot see
// a loader that reads a wrong field or a time in the wrong unit.
test('Moss search over real files follows the search contract', async () => {
  await runScenario(async (scenario) => {
    const startedAt = Date.now();
    const alice = await scenario.addPlayerWithApp(appSource);
    const appWs = alice.appWs as AppWebsocket;
    const dnaHash = alice.cells[0].cell_id[0];

    // First session: the main view where the person adds the files.
    const writer = await openSession(appWs, true);
    const write = fileWriter(writer);
    const publish = (name: string, tags: string[]) => write(name, false, tags);
    const commitPrivate = (name: string, tags: string[]) => write(name, true, tags);

    // One file per place where the search reads the word, oldest first.
    const publicByName = await publish('Zebra notes.txt', []);
    const publicByGroupTag = await publish('Plain report.txt', ['zebra', 'reports']);
    const privateByName = await commitPrivate('My ZEBRA diary.txt', []);
    const privateByTags = await commitPrivate('Plain private.txt', ['zebra-stripes', 'misc', 'zebras']);
    // The "+" in the Tags column of the file table (file-table.ts): a personal tag on a group file.
    const publicByPersonalTag = await publish('Plain shared.txt', []);
    await writer.taggingZvm.tagPrivateEntry(publicByPersonalTag, ['my zebra pile'], 'Plain shared.txt');
    // Files that must not match.
    const plainPublic = await publish('Horse.txt', ['stable']);
    const plainPrivate = await commitPrivate('Donkey.txt', ['barn']);
    // A group file that the person removes again (files-main-page.ts).
    const removed = await publish('Zebra removed.txt', ['zebra']);
    await writer.removePublicParcel(removed);

    // Second session: Moss starts the main view again and sends the search to it.
    // Nothing is left in memory, so the search reads what the conductor returns.
    const { search, searchAssets, setSearchApp } = (await import(SEARCH)) as SearchModule;
    const dvm = await openSession(appWs, true);
    setSearchApp({ filesDvm: dvm, localPerspectiveReady: Promise.resolve() } as any);

    const isPublic = new Set([publicByName, publicByGroupTag, publicByPersonalTag].map((eh) => eh.b64));
    const hits = await expectSearchContract({
      // The services that `setupFilesMainView()` in we-applet/src/index.ts gives to Moss.
      services: { getAssetInfo, search, searchAssets },
      client: appWs,
      query: 'zebra',
      dnaHash,
      startedAt,
      expected: [
        { hash: publicByName.hash, name: 'Zebra notes.txt' },
        { hash: publicByGroupTag.hash, name: 'Plain report.txt', matches: ['zebra'] },
        { hash: privateByName.hash, name: 'My ZEBRA diary.txt' },
        { hash: privateByTags.hash, name: 'Plain private.txt', matches: ['zebra', 'zebra'] },
        { hash: publicByPersonalTag.hash, name: 'Plain shared.txt', matches: ['zebra'] },
      ],
      absent: [plainPublic.hash, plainPrivate.hash, removed.hash],
      // Most recent first.
      order: [publicByPersonalTag.hash, privateByTags.hash, privateByName.hash, publicByGroupTag.hash, publicByName.hash],
      recordInfoFor: (hash) => ({
        roleName: FILES_DEFAULT_ROLE_NAME,
        integrityZomeName: DELIVERY_INTERGRITY_ZOME_NAME,
        entryType: isPublic.has(new EntryId(hash).b64) ? 'public_manifest' : 'private_manifest',
      }),
    });

    const hitOf = (eh: EntryId) => hits.find((h) => new EntryId(h.wal.hrl[1]).b64 === eh.b64);
    const snippets = (eh: EntryId) => (hitOf(eh).matches ?? []).map((m: any) => `${m.label}: ${m.snippet.before}[${m.snippet.match}]${m.snippet.after}`).sort();
    // A match in the name gives no `matches`. Each matching tag is one match.
    assert.equal(hitOf(publicByName).matches, undefined);
    assert.equal(hitOf(privateByName).matches, undefined);
    assert.deepEqual(snippets(publicByGroupTag), ['Tag: [zebra]']);
    assert.deepEqual(snippets(privateByTags), ['Tag: [zebra]-stripes', 'Tag: [zebra]s']);
    assert.deepEqual(snippets(publicByPersonalTag), ['Tag: my [zebra] pile']);
  });
});

// When the main view fails to load, the search loads the files itself (search.ts,
// "local perspective not ready"). It then knows the names, not the tags.
test('Moss search finds files by name when the main view did not load', async () => {
  await runScenario(async (scenario) => {
    const startedAt = Date.now();
    const alice = await scenario.addPlayerWithApp(appSource);
    const appWs = alice.appWs as AppWebsocket;

    const write = fileWriter(await openSession(appWs, true));
    const publicFile = await write('Zebra notes.txt', false, []);
    const privateFile = await write('Zebra diary.txt', true, []);
    const plain = await write('Horse.txt', false, []);

    // A new copy of the search module, as in a new page, and view models that did not load.
    vi.resetModules();
    (globalThis as any).customElements = new CustomElementRegistry();
    const { search, searchAssets, setSearchApp } = (await import(SEARCH)) as SearchModule;
    const dvm = await openSession(appWs, false);
    const failed = Promise.reject(new Error('the main view failed'));
    failed.catch(() => {});
    setSearchApp({ filesDvm: dvm, localPerspectiveReady: failed } as any);

    await expectSearchContract({
      services: { search, searchAssets },
      client: appWs,
      query: 'zebra',
      dnaHash: alice.cells[0].cell_id[0],
      startedAt,
      expected: [
        { hash: publicFile.hash, name: 'Zebra notes.txt' },
        { hash: privateFile.hash, name: 'Zebra diary.txt' },
      ],
      absent: [plain.hash],
      order: [privateFile.hash, publicFile.hash],
    });
  });
});
