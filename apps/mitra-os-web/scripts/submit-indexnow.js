/* global console, process, URL, AbortController, setTimeout, clearTimeout */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { DEFAULT_SITE_URL, INDEXNOW_KEY, normalizeSiteUrl } from "./generate-seo.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PRODUCTION_SITE_URL = DEFAULT_SITE_URL;
export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
const DEFAULT_TIMEOUT_MS = 10000;

/**
 * Parse unique <loc> URLs from sitemap.xml content.
 */
export function parseSitemapUrls(sitemapXml) {
  if (!sitemapXml || typeof sitemapXml !== "string") {
    return [];
  }
  const urls = new Set();
  const locRegex = /<loc>\s*([^<\s][^<]*?)\s*<\/loc>/g;
  let match;
  while ((match = locRegex.exec(sitemapXml)) !== null) {
    const url = match[1].trim();
    if (url) {
      urls.add(url);
    }
  }
  return Array.from(urls);
}

/**
 * Submit sitemap URLs to IndexNow strictly in production when explicitly enabled.
 * Logs HTTP errors or network timeouts without throwing so CI deploy rollback state is unaffected.
 */
export async function submitIndexNow(options = {}) {
  const appRoot = options.appRoot || path.resolve(__dirname, "..");
  const sitemapPath = options.sitemapPath || path.join(appRoot, "public", "sitemap.xml");
  const logger = options.logger || console;
  const fetchImpl = options.fetch || globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const key = options.key || process.env.INDEXNOW_KEY || INDEXNOW_KEY;

  const rawSiteUrl = options.siteUrl !== undefined ? options.siteUrl : process.env.SITE_URL;
  const siteUrl = normalizeSiteUrl(rawSiteUrl);
  const indexNowEnabled =
    options.indexNowEnabled !== undefined
      ? String(options.indexNowEnabled)
      : String(process.env.INDEXNOW_ENABLED || "");

  if (siteUrl !== PRODUCTION_SITE_URL) {
    logger.log(
      `[submit-indexnow] Skipping IndexNow submission: SITE_URL (${siteUrl}) is not production (${PRODUCTION_SITE_URL}).`
    );
    return { submitted: false, reason: "non-production-site-url", urlCount: 0 };
  }

  if (indexNowEnabled !== "true") {
    logger.log('[submit-indexnow] Skipping IndexNow submission: INDEXNOW_ENABLED is not "true".');
    return { submitted: false, reason: "indexnow-disabled", urlCount: 0 };
  }

  if (!fs.existsSync(sitemapPath)) {
    logger.warn(
      `[submit-indexnow] Skipping IndexNow submission: sitemap.xml not found at ${sitemapPath}.`
    );
    return { submitted: false, reason: "missing-sitemap", urlCount: 0 };
  }

  const sitemapXml = fs.readFileSync(sitemapPath, "utf8");
  const urlList = parseSitemapUrls(sitemapXml);

  if (urlList.length === 0) {
    logger.warn(
      `[submit-indexnow] Skipping IndexNow submission: no <loc> URLs found in ${sitemapPath}.`
    );
    return { submitted: false, reason: "empty-sitemap", urlCount: 0 };
  }

  const host = new URL(siteUrl).host;
  const payload = {
    host,
    key,
    keyLocation: `${siteUrl}/${key}.txt`,
    urlList,
  };

  logger.log(`[submit-indexnow] Submitting ${urlList.length} URLs to IndexNow for ${host}...`);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(INDEXNOW_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (response.ok) {
      logger.log(`[submit-indexnow] IndexNow submission succeeded with HTTP ${response.status}.`);
      return { submitted: true, status: response.status, urlCount: urlList.length };
    }

    const bodyText = typeof response.text === "function" ? await response.text() : "";
    logger.warn(
      `[submit-indexnow] IndexNow API returned HTTP ${response.status}${bodyText ? `: ${bodyText}` : ""}. Continuing without failing deployment.`
    );
    return {
      submitted: false,
      reason: "http-error",
      status: response.status,
      urlCount: urlList.length,
    };
  } catch (error) {
    const reason = error && error.name === "AbortError" ? "timeout" : "network-error";
    logger.warn(
      `[submit-indexnow] IndexNow submission failed (${reason}): ${error?.message || error}. Continuing without failing deployment.`
    );
    return { submitted: false, reason, urlCount: urlList.length };
  } finally {
    clearTimeout(timer);
  }
}

const isDirectExecution = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isDirectExecution) {
  submitIndexNow().catch((error) => {
    console.warn(
      `[submit-indexnow] Unexpected error: ${error?.message || error}. Continuing without failing deployment.`
    );
  });
}
