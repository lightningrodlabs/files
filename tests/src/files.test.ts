import { assert, test } from 'vitest';

import { dhtSync, runScenario, CallableCell } from '@holochain-open-dev/tryorama';
import { AgentPubKey, EntryHash } from '@holochain/client';

// Two-agent runtime check for the Holochain 0.7.1 line. The first zome call on each cell
// runs `init` for every coordinator (zDelivery's and zdk's cap grants included), so a
// green run also shows those grants commit on a 0.7.1 conductor. The DM-only delivery at
// the end goes through Alice's `call_remote` into Bob's zDelivery, which only succeeds if
// Bob's unrestricted grant is in place.

const happPath = () => process.cwd() + '/../artifacts/files.happ';
const appSource = () => ({
  appBundleSource: { type: 'path' as const, value: happPath() },
});

const ZOME = 'zFiles';

const chunk = (data: string) => ({ data_hash: `hash-${data}`, data });

async function writeFile(
  cell: CallableCell,
  visibility: 'public' | 'private',
  filename: string,
  data: string,
): Promise<EntryHash> {
  const chunks: EntryHash[] = await cell.callZome({
    zome_name: ZOME,
    fn_name: visibility === 'public' ? 'write_public_file_chunks' : 'write_private_file_chunks',
    payload: [chunk(data)],
  });
  assert.equal(chunks.length, 1);
  const [eh]: [EntryHash, unknown] = await cell.callZome({
    zome_name: ZOME,
    fn_name: visibility === 'public' ? 'publish_file_manifest' : 'commit_private_file',
    payload: {
      filename,
      filetype: 'text/plain',
      data_hash: `file-${data}`,
      orig_filesize: data.length,
      chunks,
    },
  });
  return eh;
}

async function waitFor<T>(what: string, fn: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

test('public file, public tag and a DM-only private share across two agents', async () => {
  await runScenario(async (scenario) => {
    const [alice, bob] = await scenario.addPlayersWithApps([appSource(), appSource()]);
    await scenario.shareAllAgents();
    const aliceCell = alice.cells[0];
    const bobCell = bob.cells[0];
    const dnaHash = aliceCell.cell_id[0];

    // Public file: Alice publishes chunk + manifest, Bob reads the manifest from the network.
    // publish_file_manifest returns the PublicParcel (ParcelReference) hash, not the manifest's.
    const parcelRefEh = await writeFile(aliceCell, 'public', 'hello.txt', 'hello world');
    await dhtSync([alice, bob], dnaHash);
    const parcelRef: any = await bobCell.callZome({
      zome_name: 'zDelivery',
      fn_name: 'fetch_parcel_ref',
      payload: [parcelRefEh, 'Network'],
    });
    assert.ok(parcelRef, 'Bob finds the ParcelReference');
    const publicEh: EntryHash = parcelRef.parcel_eh;
    const aliceManifest = await aliceCell.callZome({
      zome_name: ZOME,
      fn_name: 'get_file_info_from_local',
      payload: publicEh,
    });
    const bobManifest = await bobCell.callZome({
      zome_name: ZOME,
      fn_name: 'get_file_info_from_network',
      payload: publicEh,
    });
    assert.deepEqual(bobManifest, aliceManifest);
    assert.equal((bobManifest as any).description.name, 'hello.txt');

    // Public tag on that file: Alice tags, Bob reads the tag back.
    await aliceCell.callZome({
      zome_name: 'zTagging',
      fn_name: 'tag_public_entry',
      payload: { tags: ['greeting'], target: publicEh, link_tag_to_entry: '' },
    });
    await dhtSync([alice, bob], dnaHash);
    const bobTags: string[] = await bobCell.callZome({
      zome_name: 'zTagging',
      fn_name: 'find_public_tags_for_entry',
      payload: publicEh,
    });
    assert.deepEqual(bobTags, ['greeting']);

    // Private file shared DM-only: the notice reaches Bob through call_remote.
    const privateEh = await writeFile(aliceCell, 'private', 'secret.txt', 'for bob only');
    await aliceCell.callZome({
      zome_name: ZOME,
      fn_name: 'send_file',
      payload: {
        manifest_eh: privateEh,
        strategy: 'DmOnly',
        recipients: [bobCell.cell_id[1] as AgentPubKey],
      },
    });
    // zFiles::get_private_files_from is not used here: it calls a zDelivery `pull_inbox`
    // that no longer exists upstream (unused by the UI). Query zDelivery directly instead.
    const notices: [any, number][] = await waitFor(
      'the delivery notice on Bob',
      () =>
        bobCell.callZome({
          zome_name: 'zDelivery',
          fn_name: 'query_DeliveryNotice',
          payload: { Sender: aliceCell.cell_id[1] },
        }),
      (ns: [any, number][]) => ns.length > 0,
    );
    assert.equal(notices.length, 1);
    const [notice] = notices[0];
    assert.deepEqual(notice.sender, aliceCell.cell_id[1]);
    assert.deepEqual(notice.summary.parcel_reference.parcel_eh, privateEh);
    assert.equal(notice.summary.parcel_reference.description.name, 'secret.txt');
  });
});
