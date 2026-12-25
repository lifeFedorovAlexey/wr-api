import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  buildObjectStoragePublicUrl,
  buildStorageKey,
  createObjectStorageClient,
  shouldUseS3PublicUrls,
} from "./objectStorage.mjs";

const EXT_BY_CONTENT_TYPE = {
  "image/png": ".png",
  "image/webp": ".webp",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/avif": ".avif",
  "image/gif": ".gif",
  "model/gltf-binary": ".glb",
  "application/octet-stream": ".bin",
  "video/mp4": ".mp4",
};
const FAILED_RETRY_COOLDOWN_MS = 1000 * 60 * 60 * 12;
const GUIDE_ASSET_FETCH_TIMEOUT_MS = Math.max(
  1_000,
  Number(process.env.GUIDE_ASSET_FETCH_TIMEOUT_MS || 15_000),
);

function sanitizeAssetKey(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function buildGuideAssetKey(...parts) {
  return parts.map((part) => sanitizeAssetKey(part)).filter(Boolean).join("-");
}

export function buildGuideAssetProxyPath(assetKey, sourceUrl = null) {
  const safeKey = sanitizeAssetKey(assetKey);
  if (!safeKey) return null;
  const query = sourceUrl ? `?src=${encodeURIComponent(sourceUrl)}` : "";
  return `/wr-api/api/assets/${safeKey}${query}`;
}

export function buildGuideAssetMirrorApiUrl(assetKey, sourceUrl, mirrorApiOrigin) {
  const safeKey = sanitizeAssetKey(assetKey);
  const origin = String(mirrorApiOrigin || "").replace(/\/+$/, "");
  if (!safeKey || !sourceUrl || !origin) return null;

  let route = "/assets";
  try {
    if (/\/wr-api$/i.test(new URL(origin).pathname.replace(/\/+$/, ""))) {
      // Public deployments expose API routes through /wr-api/api; Nginx does
      // not proxy the legacy /wr-api/assets path.
      route = "/api/assets";
    }
  } catch {
    // Keep support for local bare host:port origins.
  }

  return `${origin}${route}/${encodeURIComponent(safeKey)}?src=${encodeURIComponent(sourceUrl)}`;
}

export function buildPublicGuideAssetPath(assetKey, sourceUrl = null, env = process.env) {
  const safeKey = sanitizeAssetKey(assetKey);

  if (shouldUseS3PublicUrls(env) && sourceUrl) {
    return (
      buildObjectStoragePublicUrl(buildGuideAssetStorageKey(safeKey, sourceUrl), env) ||
      `/wr-api/api/assets/${safeKey}?src=${encodeURIComponent(sourceUrl)}`
    );
  }

  return buildGuideAssetProxyPath(safeKey, sourceUrl);
}

export function resolveGuideAssetsDir(env = process.env) {
  if (env.GUIDE_ASSETS_DIR) {
    return env.GUIDE_ASSETS_DIR;
  }

  if (process.platform === "win32") {
    return path.resolve(process.cwd(), ".runtime", "guide-assets");
  }

  return "/var/lib/wr-api/guide-assets";
}

function buildFallbackGuideAssetsDir() {
  return path.resolve(process.cwd(), ".runtime", "guide-assets");
}

export function detectGuideAssetExtension(sourceUrl, contentType = "") {
  const normalizedContentType = String(contentType).split(";")[0].trim().toLowerCase();
  if (
    normalizedContentType &&
    normalizedContentType !== "application/octet-stream" &&
    EXT_BY_CONTENT_TYPE[normalizedContentType]
  ) {
    return EXT_BY_CONTENT_TYPE[normalizedContentType];
  }

  try {
    const { pathname } = new URL(sourceUrl);
    const ext = path.extname(pathname).toLowerCase();
    if (
      ext &&
      [".png", ".webp", ".jpg", ".jpeg", ".avif", ".gif", ".glb", ".mp4"].includes(ext)
    ) {
      return ext === ".jpeg" ? ".jpg" : ext;
    }
  } catch {
    // Fall back to the default extension when the source is not a parseable URL.
  }

  return ".png";
}

export function buildStoredGuideAssetFileName(assetKey, sourceUrl, contentType = "") {
  return `${sanitizeAssetKey(assetKey)}${detectGuideAssetExtension(sourceUrl, contentType)}`;
}

export function buildGuideAssetStorageKey(assetKey, sourceUrl, contentType = "") {
  return buildStorageKey("assets", buildStoredGuideAssetFileName(assetKey, sourceUrl, contentType));
}

export function detectGuideAssetContentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();

  if (ext === ".webp") return "image/webp";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".avif") return "image/avif";
  if (ext === ".gif") return "image/gif";
  if (ext === ".glb") return "model/gltf-binary";
  if (ext === ".bin") return "model/gltf-binary";
  if (ext === ".mp4") return "video/mp4";

  return "image/png";
}

async function loadManifest(manifestPath) {
  try {
    const raw = await readFile(manifestPath, "utf8");
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function downloadGuideAssetWithTimeout(sourceUrl, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new Error(`timeout after ${GUIDE_ASSET_FETCH_TIMEOUT_MS}ms`)),
    GUIDE_ASSET_FETCH_TIMEOUT_MS,
  );

  try {
    const response = await fetch(sourceUrl, {
      ...options,
      signal: controller.signal,
    });

    const contentType = response.headers.get("content-type") || "";
    const buffer = response.ok && response.body
      ? Buffer.from(await response.arrayBuffer())
      : null;

    return {
      response,
      contentType,
      buffer,
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveGuideAssetsDirWithFallback(env, options) {
  let assetsDir = resolveGuideAssetsDir(env);

  try {
    await mkdir(assetsDir, { recursive: true });
  } catch (error) {
    if (env.GUIDE_ASSETS_DIR) {
      throw error;
    }

    const fallbackDir = buildFallbackGuideAssetsDir();
    if (typeof options.onFallbackDir === "function") {
      options.onFallbackDir({
        fallbackDir,
        assetsDir,
        error,
      });
    } else {
      console.warn(
        `[guideAssets] fallback assets dir ${fallbackDir} after mkdir failed for ${assetsDir}: ${error?.message || error}`,
      );
    }
    await mkdir(fallbackDir, { recursive: true });
    assetsDir = fallbackDir;
  }

  return assetsDir;
}

function resolveGuideAssetFilePath(assetsDir, entry) {
  if (!entry?.fileName) {
    return null;
  }

  const filePath = path.join(assetsDir, entry.fileName);
  return existsSync(filePath) ? filePath : null;
}

function findRecoverableGuideAssetFilePath(assetsDir, safeKey, sourceUrl) {
  // The filename is chosen from the response MIME type when downloading, but
  // after a manifest write failure only the source URL remains. Its suffix
  // may be absent or disagree with that MIME type (for example, a JPEG served
  // from an extensionless URL), so check every extension this store can write.
  const extensions = new Set([
    detectGuideAssetExtension(sourceUrl),
    ...Object.values(EXT_BY_CONTENT_TYPE),
  ]);
  const matches = [...extensions]
    .map((extension) => path.join(assetsDir, `${safeKey}${extension}`))
    .filter((filePath) => existsSync(filePath));
  return matches.length === 1 ? matches[0] : null;
}

function shouldReuseMirroredGuideAsset(prev, sourceUrl, assetsDir) {
  return Boolean(
    prev?.sourceUrl === sourceUrl &&
    prev?.fileName &&
    resolveGuideAssetFilePath(assetsDir, prev),
  );
}

function createGuideAssetManifestEntry(sourceUrl, fileName, error = null) {
  return {
    sourceUrl,
    fileName,
    lastFailedAt: error ? new Date().toISOString() : null,
    lastError: error ? error?.message || String(error) : null,
  };
}

async function storeMirroredGuideAssetFile({ assetsDir, safeKey, sourceUrl, contentType, buffer, prev }) {
  const fileName = buildStoredGuideAssetFileName(safeKey, sourceUrl, contentType);
  const tempPath = path.join(assetsDir, `${fileName}.tmp`);
  const finalPath = path.join(assetsDir, fileName);

  await writeFile(tempPath, buffer);
  try {
    await rename(tempPath, finalPath);
  } catch (error) {
    // On Windows, rename does not replace an existing destination. This can
    // happen after a previous failed mirror left the file on disk but the
    // manifest could not record it. Remove the stale target and retry.
    if ((error?.code !== "EPERM" && error?.code !== "EEXIST") || !existsSync(finalPath)) {
      throw error;
    }

    await rm(finalPath, { force: true });
    await rename(tempPath, finalPath);
  }

  if (prev?.fileName && prev.fileName !== fileName) {
    await rm(path.join(assetsDir, prev.fileName), { force: true });
  }

  return { fileName, finalPath };
}

async function persistGuideAssetManifest(manifest, manifestPath, safeKey, entry) {
  manifest[safeKey] = entry;
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
}

async function performGuideAssetMirror({
  safeKey,
  sourceUrl,
  env,
  assetsDir,
  manifest,
  manifestPath,
  prev,
  objectStorage,
}) {
  const { response, contentType, buffer } = await downloadGuideAssetWithTimeout(sourceUrl, {
    headers: {
      "user-agent": "wildriftallstats-bot/1.0 (+https://wildriftallstats.ru)",
      accept: "*/*",
    },
  });
  if (!response.ok || !buffer) {
    throw new Error(`HTTP ${response.status}`);
  }

  const { fileName, finalPath } = await storeMirroredGuideAssetFile({
    assetsDir,
    safeKey,
    sourceUrl,
    contentType,
    buffer,
    prev,
  });

  await persistGuideAssetManifest(
    manifest,
    manifestPath,
    safeKey,
    createGuideAssetManifestEntry(sourceUrl, fileName),
  );

  if (objectStorage) {
    const detectedContentType = contentType || detectGuideAssetContentType(finalPath);
    const storageKey = buildGuideAssetStorageKey(safeKey, sourceUrl, detectedContentType);

    if (!(await objectStorage.objectExists(storageKey))) {
      await objectStorage.uploadFile(
        finalPath,
        storageKey,
        detectedContentType,
        "public, max-age=31536000, immutable",
      );
    }
  }

  return buildPublicGuideAssetPath(safeKey, sourceUrl, env);
}

async function finalizeGuideAssetMirrorFailure({
  error,
  options,
  manifest,
  manifestPath,
  safeKey,
  sourceUrl,
  prev,
  env,
}) {
  if (typeof options.onMirrorError === "function") {
    options.onMirrorError({
      assetKey: safeKey,
      sourceUrl,
      error,
    });
  } else {
    console.warn(`[guideAssets] failed to mirror ${safeKey}:`, error?.message || error);
  }

  await persistGuideAssetManifest(
    manifest,
    manifestPath,
    safeKey,
    createGuideAssetManifestEntry(sourceUrl, prev?.fileName || null, error),
  );

  return buildPublicGuideAssetPath(safeKey, sourceUrl, env);
}

export async function createGuideAssetStore(env = process.env, options = {}) {
  const objectStorage = options.objectStorage || createObjectStorageClient(env);
  const assetsDir = await resolveGuideAssetsDirWithFallback(env, options);
  const manifestPath = path.join(assetsDir, "manifest.json");
  const manifest = await loadManifest(manifestPath);

  function getCachedFilePath(assetKey) {
    const mappedFile = resolveGuideAssetFilePath(assetsDir, manifest[assetKey]);
    if (mappedFile) return mappedFile;
    if (!/^[a-z0-9-]+$/.test(assetKey)) return null;
    return findRecoverableGuideAssetFilePath(assetsDir, assetKey, null);
  }

  function shouldSkipRetry(assetKey, sourceUrl) {
    const entry = manifest[assetKey];
    if (!entry?.sourceUrl || entry.sourceUrl !== sourceUrl) {
      return false;
    }

    if (!entry?.lastFailedAt) {
      return false;
    }

    const failedAt = Date.parse(entry.lastFailedAt);
    if (!Number.isFinite(failedAt)) {
      return false;
    }

    return Date.now() - failedAt < FAILED_RETRY_COOLDOWN_MS;
  }

  async function ensureObjectStorageMirror(assetKey, sourceUrl, filePath, contentType = "") {
    if (!objectStorage || !filePath) {
      return;
    }

    const detectedContentType = contentType || detectGuideAssetContentType(filePath);
    const storageKey = buildGuideAssetStorageKey(assetKey, sourceUrl, detectedContentType);
    if (await objectStorage.objectExists(storageKey)) {
      return;
    }

    await objectStorage.uploadFile(
      filePath,
      storageKey,
      detectedContentType,
      "public, max-age=31536000, immutable",
    );
  }

  async function mirror(assetKey, sourceUrl) {
    const safeKey = sanitizeAssetKey(assetKey);
    if (!safeKey || !sourceUrl) return null;

    if (objectStorage) {
      const storageKey = buildGuideAssetStorageKey(safeKey, sourceUrl);
      if (await objectStorage.objectExists(storageKey)) {
        return buildPublicGuideAssetPath(safeKey, sourceUrl, env);
      }
    }

    const prev = manifest[safeKey];
    if (prev?.sourceUrl === sourceUrl && !prev?.fileName && prev?.lastFailedAt) {
      // Recover files written before a Windows rename failed. The old manifest
      // has no fileName even though the downloaded destination is already on
      // disk, which would otherwise trigger retry cooldown and keep returning
      // a 404 indefinitely.
      const recoveredFilePath = findRecoverableGuideAssetFilePath(assetsDir, safeKey, sourceUrl);
      if (recoveredFilePath) {
        const recoveredFileName = path.basename(recoveredFilePath);
        const recoveredEntry = createGuideAssetManifestEntry(sourceUrl, recoveredFileName);
        manifest[safeKey] = recoveredEntry;
        await persistGuideAssetManifest(manifest, manifestPath, safeKey, recoveredEntry);
        await ensureObjectStorageMirror(
          safeKey,
          sourceUrl,
          recoveredFilePath,
          detectGuideAssetContentType(recoveredFilePath),
        );
        return buildPublicGuideAssetPath(safeKey, sourceUrl, env);
      }
    }

    const prevFilePath = resolveGuideAssetFilePath(assetsDir, prev);
    if (shouldReuseMirroredGuideAsset(prev, sourceUrl, assetsDir) && prevFilePath) {
      await ensureObjectStorageMirror(safeKey, sourceUrl, prevFilePath);
      return buildPublicGuideAssetPath(safeKey, sourceUrl, env);
    }

    if (shouldSkipRetry(safeKey, sourceUrl) && !options.throwOnMirrorError) {
      return buildPublicGuideAssetPath(safeKey, sourceUrl, env);
    }

    try {
      return await performGuideAssetMirror({
        safeKey,
        sourceUrl,
        env,
        assetsDir,
        manifest,
        manifestPath,
        prev,
        objectStorage,
      });
    } catch (error) {
      const publicPath = await finalizeGuideAssetMirrorFailure({
        error,
        options,
        manifest,
        manifestPath,
        safeKey,
        sourceUrl,
        prev,
        env,
      });

      if (options.throwOnMirrorError) {
        throw error;
      }

      return publicPath;
    }
  }

  return { mirror, assetsDir, getCachedFilePath };
}
