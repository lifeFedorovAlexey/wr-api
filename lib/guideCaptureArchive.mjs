import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { resolveGuideAssetsDir } from "./guideAssets.mjs";
import { filterChampionsForPublicPool } from "./championPublicPool.mjs";
import { getChampionSlugRecord } from "./championSlug.mjs";

export const GUIDE_CAPTURE_ROLES = Object.freeze(["solo", "jungle", "mid", "adc", "support"]);

const ROLE_ORDER = new Map(GUIDE_CAPTURE_ROLES.map((role, index) => [role, index]));
const GUIDE_CAPTURE_TABS = new Set(["popular", "top"]);
const GUIDE_CAPTURE_SLOT_KINDS = new Set(["item", "rune", "summonerspell"]);

const CAPTURE_ONLY_NAMES = Object.freeze({
  chogath: "Cho'Gath",
  hwei: "Hwei",
  reksai: "Rek'Sai",
  skarner: "Skarner",
  sylas: "Sylas",
  taliyah: "Taliyah",
  yunara: "Yunara",
});

function assertSlug(value, label) {
  if (typeof value !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) {
    throw new Error(`Invalid ${label}`);
  }
}

function countCandidateSlots(value) {
  const slots = Array.isArray(value) ? value : [];
  return {
    candidates: slots.filter((slot) => slot?.state === "candidate" && typeof slot.id === "string").length,
    total: slots.length,
  };
}

export function canonicalizeGuideCaptureRowsForPublicPool(rows = [], championRows = []) {
  const publicChampions = new Map();
  for (const champion of filterChampionsForPublicPool(championRows)) {
    const canonical = getChampionSlugRecord(champion?.slug)?.canonical;
    if (!canonical) continue;
    const existing = publicChampions.get(canonical);
    if (!existing || champion.slug === canonical) publicChampions.set(canonical, champion);
  }

  const canonicalRows = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const canonical = getChampionSlugRecord(row?.guideSlug)?.canonical;
    if (!canonical || !publicChampions.has(canonical)) continue;
    canonicalRows.push(row.guideSlug === canonical ? row : { ...row, guideSlug: canonical });
  }

  return { rows: canonicalRows, publicChampions };
}
export function collectGuideCaptureEvidenceFiles(payload) {
  const files = new Set();
  for (const group of Array.isArray(payload?.groups) ? payload.groups : []) {
    for (const row of Array.isArray(group?.rows) ? group.rows : []) {
      if (row?.evidence) files.add(row.evidence);
    }
    const statusEvidence = group?.statusEvidence;
    for (const value of Array.isArray(statusEvidence) ? statusEvidence : statusEvidence ? [statusEvidence] : []) {
      if (value) files.add(value);
    }
    for (const entry of Array.isArray(group?.notShown) ? group.notShown : []) {
      for (const value of Array.isArray(entry?.evidence) ? entry.evidence : entry?.evidence ? [entry.evidence] : []) {
        if (value) files.add(value);
      }
    }
  }
  return Array.from(files);
}

function assertNoIdentityFields(value, path = "payload") {
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (/nickname|playername|matchid|accountid/i.test(key)) {
      throw new Error(`Identity field is not allowed: ${path}.${key}`);
    }
    assertNoIdentityFields(child, `${path}.${key}`);
  }
}

export function buildGuideCaptureSnapshot(payload, { sourceFile, sourceBytes, verifiedMappings = [] } = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Capture payload must be an object");
  }

  const guideSlug = payload.champion;
  const role = payload.role;
  assertSlug(guideSlug, "champion slug");
  if (!GUIDE_CAPTURE_ROLES.includes(role)) throw new Error(`Unsupported capture role: ${String(role)}`);
  if (sourceFile !== `${guideSlug}__${role}.json`) throw new Error("Capture filename does not match champion and role");
  if (!Array.isArray(payload.availableRoles) || !payload.availableRoles.includes(role)) {
    throw new Error("Capture role is absent from availableRoles");
  }
  if (payload.availableRoles.some((availableRole) => !GUIDE_CAPTURE_ROLES.includes(availableRole))) {
    throw new Error("Capture contains an unsupported available role");
  }
  if (!Array.isArray(payload.groups)) throw new Error("Capture groups must be an array");
  if (typeof payload.status !== "string" || !payload.status) throw new Error("Capture status is missing");
  const capturedAt = new Date(payload.at);
  if (!Number.isFinite(capturedAt.getTime())) throw new Error("Capture timestamp is invalid");
  assertNoIdentityFields(payload);

  const bytes = sourceBytes ?? Buffer.from(JSON.stringify(payload));
  const checkedMappings = validateGuideCaptureVerifiedMappings(payload, verifiedMappings);
  return {
    guideSlug,
    role,
    matchPatch: typeof payload.matchPatch === "string" ? payload.matchPatch : null,
    period: typeof payload.period === "string" ? payload.period : null,
    region: typeof payload.region === "string" ? payload.region : null,
    rank: typeof payload.rank === "string" ? payload.rank : null,
    recordStatus: payload.status,
    sourceKind: "wild_rift_client_visible_menu",
    sourceFile,
    sourceSha256: createHash("sha256").update(bytes).digest("hex"),
    capturedAt,
    payload,
    verifiedMappings: checkedMappings,
  };
}

export function countUnverifiedShortGroups(payload) {
  return (Array.isArray(payload?.groups) ? payload.groups : []).filter((group) => {
    const evidence = group?.statusEvidence;
    const hasStatusEvidence = Array.isArray(evidence) ? evidence.length > 0 : Boolean(evidence);
    return (Array.isArray(group?.rows) ? group.rows.length : 0) < 3 && !hasStatusEvidence;
  }).length;
}

export function validateGuideCaptureVerifiedMappings(payload, mappings = []) {
  if (!Array.isArray(mappings)) throw new Error("Verified icon mappings must be an array");
  const seen = new Set();
  return mappings.map((mapping) => {
    assertSlug(mapping?.championSlug, "verified champion slug");
    if (mapping.championSlug !== payload.champion || mapping.role !== payload.role) {
      throw new Error("Verified icon mapping points to a different champion or role");
    }
    if (!GUIDE_CAPTURE_TABS.has(mapping.tab)) throw new Error("Unsupported verified icon tab");
    if (!Number.isInteger(mapping.place) || mapping.place < 1) throw new Error("Invalid verified build place");
    if (!GUIDE_CAPTURE_SLOT_KINDS.has(mapping.kind)) throw new Error("Unsupported verified slot kind");
    if (!Number.isInteger(mapping.slot) || mapping.slot < 1) throw new Error("Invalid verified slot number");
    assertSlug(mapping.id, "verified entity slug");
    if (typeof mapping.label !== "string" || !mapping.label.trim()) throw new Error("Verified icon label is missing");
    if (typeof mapping.provenance !== "string" || !mapping.provenance.trim()) {
      throw new Error("Verified icon provenance is missing");
    }
    if (typeof mapping.evidenceFile !== "string" || pathBasename(mapping.evidenceFile) !== mapping.evidenceFile || !mapping.evidenceFile.endsWith(".png")) {
      throw new Error("Invalid verified icon evidence filename");
    }
    const assetKind = mapping.kind;
    const proof = mapping.visualProof;
    const isSha = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
    const validProof = !!proof && [proof.sourceSha256, proof.cropSha256, proof.assetSha256, proof.manifestSha256].every(isSha)
      && (proof.method === "exact-pixel-reviewed-cluster" || (proof.method === "visual-reviewed-near-cluster"
        && [proof.representativeCropSha256, proof.farthestCropSha256].every(isSha)
        && Number.isFinite(proof.featureDistance) && proof.featureDistance >= 0 && proof.featureDistance <= 6.5
        && /^(item|rune)-[1-9][0-9]*$/.test(proof.cluster)));
    const allowedAsset = ["png", "webp"].map((extension) => `guide-${assetKind}-${mapping.id}-image.${extension}`);
    let iconUrl = null;
    if (mapping.imageUrl === null) {
      if (!validProof || !allowedAsset.includes(mapping.localAsset)) throw new Error("Verified local-only asset requires matching visual proof");
    } else {
      try { iconUrl = new URL(mapping.imageUrl); } catch { throw new Error("Invalid verified icon URL"); }
      if (iconUrl.protocol !== "https:" || iconUrl.hostname !== "s3.twcstorage.ru"
        || !iconUrl.pathname.includes("/assets/") || !allowedAsset.includes(pathBasename(iconUrl.pathname))) {
        throw new Error("Verified icon URL is outside the project asset CDN");
      }
    }

    const key = `${mapping.tab}:${mapping.place}:${mapping.kind}:${mapping.slot}`;
    if (seen.has(key)) throw new Error("Duplicate verified icon slot mapping");
    seen.add(key);
    const group = payload.groups.find((candidate) => candidate.tab === mapping.tab);
    const build = group?.rows?.find((candidate) => candidate.place === mapping.place);
    const slots = build?.[mapping.kind];
    const slot = Array.isArray(slots) ? slots[mapping.slot - 1] : null;
    if (build?.evidence !== mapping.evidenceFile || !slot || (!(["unknown", "ambiguous"].includes(slot.state)) && !(slot.state === "candidate" && slot.id === mapping.id && validProof))) {
      throw new Error(`Verified mapping does not point to an unresolved slot: ${key}`);
    }
    assertNoIdentityFields(mapping, `verifiedMappings.${key}`);

    return {
      tab: mapping.tab,
      place: mapping.place,
      kind: mapping.kind,
      slot: mapping.slot,
      id: mapping.id,
      label: mapping.label.trim(),
      imageUrl: iconUrl?.toString() ?? null,
      evidenceFile: mapping.evidenceFile,
      provenance: mapping.provenance.trim(),
      ...(validProof ? { visualProof: proof, ...(mapping.imageUrl === null ? { localAsset: mapping.localAsset } : {}) } : {}),
    };
  });
}

function pathBasename(value) {
  return String(value || "").split(/[\\/]/).pop();
}

function localCaptureAssetUrl(mapping) {
  const { kind, id, localAsset } = mapping || {};
  if (!["item", "rune", "summonerspell"].includes(kind) || !/^[a-z0-9-]+$/.test(id || "")) return null;
  const assetKey = `guide-${kind}-${id}-image`;
  if (localAsset && ![`${assetKey}.png`, `${assetKey}.webp`].includes(localAsset)) return null;
  const assetsDir = resolveGuideAssetsDir();
  if (![".png", ".webp"].some((extension) => existsSync(path.join(assetsDir, `${assetKey}${extension}`)))) return null;
  return `/wr-api/api/assets/${assetKey}`;
}

export function projectGuideCaptureSnapshot(row) {
  const payload = row?.payload || {};
  const verifiedMappings = Array.isArray(row?.verifiedMappings) ? row.verifiedMappings : [];
  return {
    championSlug: row.guideSlug,
    role: row.role,
    status: row.recordStatus,
    matchPatch: row.matchPatch ?? null,
    period: row.period ?? null,
    region: row.region ?? null,
    rank: row.rank ?? null,
    capturedAt: row.capturedAt instanceof Date ? row.capturedAt.toISOString() : row.capturedAt ?? null,
    groups: (Array.isArray(payload.groups) ? payload.groups : []).map((group) => {
      const statusEvidence = group?.statusEvidence;
      const statusEvidenceCount = Array.isArray(statusEvidence)
        ? statusEvidence.length
        : statusEvidence
          ? 1
          : 0;
      const sourceRows = Array.isArray(group?.rows) ? group.rows : [];
      return {
        tab: group?.tab || "unknown",
        buildCount: sourceRows.length,
        missing: Array.isArray(group?.missing) ? group.missing : [],
        reason: group?.reason || null,
        visibleText: group?.unavailable?.visibleText || null,
        statusEvidenceCount,
        unverifiedShort: sourceRows.length < 3 && statusEvidenceCount === 0,
        rows: sourceRows.map((build) => ({
          place: build?.place ?? null,
          popularity: Number.isFinite(build?.popularity) ? build.popularity : null,
          winRatePct: Number.isFinite(build?.winRatePct) ? build.winRatePct : null,
          status: build?.status || row.recordStatus,
          itemSlots: countCandidateSlots(build?.item),
          runeSlots: countCandidateSlots(build?.rune),
          summonerSpellSlots: countCandidateSlots(build?.summonerspell),
          verifiedIcons: verifiedMappings
            .filter((mapping) => mapping.tab === group?.tab && mapping.place === build?.place)
            .map(({ kind, slot, label, imageUrl, provenance, id, localAsset }) => ({
              kind,
              slot,
              label,
              id,
              imageUrl: localCaptureAssetUrl({ kind, id, localAsset }) || imageUrl,
              provenance,
            })),
        })),
      };
    }),
  };
}

export function guideCaptureDisplayName(slug) {
  if (CAPTURE_ONLY_NAMES[slug]) return CAPTURE_ONLY_NAMES[slug];
  return String(slug || "")
    .split("-")
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

export function projectGuideCaptureArchive(rows, guideNames = {}) {
  const byChampion = new Map();
  for (const row of rows) {
    const current = byChampion.get(row.guideSlug) || [];
    current.push(projectGuideCaptureSnapshot(row));
    byChampion.set(row.guideSlug, current);
  }

  const champions = Array.from(byChampion, ([slug, roles]) => ({
    slug,
    name: guideNames[slug] || guideCaptureDisplayName(slug),
    roles: roles.sort((left, right) => (ROLE_ORDER.get(left.role) ?? 99) - (ROLE_ORDER.get(right.role) ?? 99)),
  })).sort((left, right) => left.name.localeCompare(right.name, "en"));

  return {
    status: "HOLD",
    championCount: champions.length,
    roleRecordCount: rows.length,
    champions,
  };
}
