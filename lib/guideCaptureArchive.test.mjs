import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildGuideCaptureSnapshot,
  collectGuideCaptureEvidenceFiles,
  countUnverifiedShortGroups,
  projectGuideCaptureArchive,
  projectGuideCaptureSnapshot,
} from './guideCaptureArchive.mjs';

function capturePayload(overrides = {}) {
  return {
    champion: 'yunara',
    role: 'adc',
    availableRoles: ['adc'],
    at: '2026-12-24T03:00:00.000Z',
    status: 'HOLD',
    matchPatch: '7.3i',
    period: null,
    region: null,
    rank: null,
    catalogVerified: false,
    groups: [
      {
        tab: 'popular',
        rows: [{
          place: 1,
          status: 'HOLD',
          popularity: 2718,
          winRatePct: 54.83,
          item: [
            { state: 'candidate', id: 'infinity-edge' },
            { state: 'unknown', id: null },
          ],
          rune: [{ state: 'candidate', id: 'brutal' }],
          summonerspell: [{ state: 'candidate', id: 'flash' }],
          evidence: 'yunara__adc__popular1.png',
        }],
        missing: [2, 3],
      },
      { tab: 'top', rows: [], missing: [1, 2, 3], reason: 'soon' },
    ],
    ...overrides,
  };
}

test('capture import preserves patch, unknown metadata, HOLD, and source payload', () => {
  const payload = capturePayload();
  const row = buildGuideCaptureSnapshot(payload, {
    sourceFile: 'yunara__adc.json',
    sourceBytes: Buffer.from('source-json'),
  });

  assert.equal(row.guideSlug, 'yunara');
  assert.equal(row.role, 'adc');
  assert.equal(row.matchPatch, '7.3i');
  assert.equal(row.period, null);
  assert.equal(row.region, null);
  assert.equal(row.rank, null);
  assert.equal(row.recordStatus, 'HOLD');
  assert.equal(row.payload, payload);
  assert.match(row.sourceSha256, /^[a-f0-9]{64}$/);
});

test('capture import rejects duo and identity-bearing fields', () => {
  assert.throws(
    () => buildGuideCaptureSnapshot(capturePayload({ role: 'duo' }), { sourceFile: 'yunara__duo.json' }),
    /Unsupported capture role/,
  );
  assert.throws(
    () => buildGuideCaptureSnapshot(capturePayload({ playerName: 'hidden' }), { sourceFile: 'yunara__adc.json' }),
    /Identity field is not allowed/,
  );
});

test('guide projection exposes counts and stats without IDs or evidence filenames', () => {
  const row = {
    guideSlug: 'yunara',
    role: 'adc',
    recordStatus: 'HOLD',
    matchPatch: '7.3i',
    period: null,
    region: null,
    rank: null,
    capturedAt: new Date('2026-12-24T03:00:00.000Z'),
    payload: capturePayload(),
  };
  const projected = projectGuideCaptureSnapshot(row);
  const popular = projected.groups[0];

  assert.equal(projected.status, 'HOLD');
  assert.equal(projected.period, null);
  assert.equal(popular.rows[0].popularity, 2718);
  assert.equal(popular.rows[0].winRatePct, 54.83);
  assert.deepEqual(popular.rows[0].itemSlots, { candidates: 1, total: 2 });
  assert.deepEqual(popular.rows[0].runeSlots, { candidates: 1, total: 1 });
  assert.equal(popular.rows[0].evidence, undefined);
  assert.equal(JSON.stringify(projected).includes('infinity-edge'), false);
  assert.equal(JSON.stringify(projected).includes('yunara__adc__popular1.png'), false);
  assert.equal(projected.groups[1].visibleText, null);
  assert.equal(projected.groups[1].reason, 'soon');
  assert.equal(projected.groups[1].unverifiedShort, true);
});

test('archive projection groups roles and keeps the seven capture-only labels', () => {
  const rows = ['chogath', 'hwei', 'reksai', 'skarner', 'sylas', 'taliyah', 'yunara'].map((guideSlug) => ({
    guideSlug,
    role: guideSlug === 'yunara' ? 'adc' : 'mid',
    recordStatus: 'HOLD',
    matchPatch: '7.3i',
    period: null,
    region: null,
    rank: null,
    capturedAt: new Date('2026-12-24T03:00:00.000Z'),
    payload: capturePayload({ champion: guideSlug, role: guideSlug === 'yunara' ? 'adc' : 'mid' }),
  }));
  const archive = projectGuideCaptureArchive(rows, { hwei: 'Хвей' });
  const labels = new Map(archive.champions.map((champion) => [champion.slug, champion.name]));

  assert.equal(archive.status, 'HOLD');
  assert.equal(archive.championCount, 7);
  assert.equal(archive.roleRecordCount, 7);
  assert.equal(labels.get('reksai'), "Rek'Sai");
  assert.equal(labels.get('hwei'), 'Хвей');
});

test('evidence references are collected and short groups need status evidence', () => {
  const payload = capturePayload({
    groups: [
      { tab: 'popular', rows: [{ evidence: 'a.png' }], statusEvidence: ['status-a.png'] },
      { tab: 'top', rows: [], reason: 'soon' },
    ],
  });

  assert.deepEqual(collectGuideCaptureEvidenceFiles(payload), ['a.png', 'status-a.png']);
  assert.equal(countUnverifiedShortGroups(payload), 1);
});


test('reviewed near cluster verifies only the supported candidate and bounded distance', () => {
  const sha = 'a'.repeat(64);
  const proof = {method:'visual-reviewed-near-cluster',sourceSha256:sha,cropSha256:sha,assetSha256:sha,manifestSha256:sha,representativeCropSha256:sha,farthestCropSha256:sha,featureDistance:6.5,cluster:'item-1'};
  const mapping = {championSlug:'yunara',role:'adc',tab:'popular',place:1,kind:'item',slot:1,id:'infinity-edge',label:'Infinity Edge',imageUrl:null,localAsset:'guide-item-infinity-edge-image.png',evidenceFile:'yunara__adc__popular1.png',provenance:'Visual proof',visualProof:proof};
  const build = m => buildGuideCaptureSnapshot(capturePayload(),{sourceFile:'yunara__adc.json',verifiedMappings:[m]});
  assert.equal(build(mapping).verifiedMappings[0].id,'infinity-edge');
  assert.throws(()=>build({...mapping,visualProof:{...proof,featureDistance:6.501}}),/matching visual proof/);
  assert.throws(()=>build({...mapping,id:'void-staff',localAsset:'guide-item-void-staff-image.png'}),/unresolved slot/);
  assert.throws(()=>build({...mapping,visualProof:{...proof,farthestCropSha256:'bad'}}),/matching visual proof/);
});
