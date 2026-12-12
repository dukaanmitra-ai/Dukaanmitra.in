// @vitest-environment node
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SITE_URL,
  INDEXNOW_KEY,
  PUBLIC_DOC_ROUTES,
  generateSeo,
  normalizeSiteUrl,
} from "../generate-seo.js";
import { INDEXNOW_ENDPOINT, parseSitemapUrls, submitIndexNow } from "../submit-indexnow.js";

const APP_ROOT = path.resolve(__dirname, "../..");
const REAL_GEO_DATA_PATH = path.join(APP_ROOT, "lib", "geoData.json");

const tempDirs: string[] = [];

function createTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mitra-seo-test-"));
  tempDirs.push(dir);
  return dir;
}

function createSilentLogger() {
  return {
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("normalizeSiteUrl", () => {
  it("defaults to https://dukaanmitra.in when unset or empty", () => {
    expect(normalizeSiteUrl(undefined)).toBe(DEFAULT_SITE_URL);
    expect(normalizeSiteUrl("")).toBe(DEFAULT_SITE_URL);
    expect(normalizeSiteUrl("   ")).toBe(DEFAULT_SITE_URL);
  });

  it("strips trailing slashes from valid URLs", () => {
    expect(normalizeSiteUrl("https://staging.dukaanmitra.in/")).toBe(
      "https://staging.dukaanmitra.in"
    );
    expect(normalizeSiteUrl("https://staging.dukaanmitra.in///")).toBe(
      "https://staging.dukaanmitra.in"
    );
    expect(normalizeSiteUrl("http://localhost:3000/")).toBe("http://localhost:3000");
  });

  it("fails fast on invalid protocol or malformed URL", () => {
    expect(() => normalizeSiteUrl("ftp://dukaanmitra.in")).toThrow(/Invalid SITE_URL protocol/i);
    expect(() => normalizeSiteUrl("javascript:alert(1)")).toThrow(/Invalid SITE_URL protocol/i);
    expect(() => normalizeSiteUrl("not-a-valid-url")).toThrow(/Invalid SITE_URL/i);
  });
});

describe("generateSeo", () => {
  it("generates deduplicated sitemap including core, state hub, city, programmatic, and blog routes", () => {
    const tmpDir = createTempDir();
    const publicDir = path.join(tmpDir, "public");
    const logger = createSilentLogger();

    generateSeo({
      publicDir,
      geoDataPath: REAL_GEO_DATA_PATH,
      logger,
      lastmod: "2026-12-11",
    });

    const sitemapXml = fs.readFileSync(path.join(publicDir, "sitemap.xml"), "utf8");
    const rawMatches = Array.from(sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g), (m) => m[1]);
    const uniqueUrls = new Set(rawMatches);

    // Every <loc> entry must be unique
    expect(rawMatches.length).toBeGreaterThan(0);
    expect(rawMatches.length).toBe(uniqueUrls.size);

    // Verify core routes merged from both old scripts
    expect(uniqueUrls.has("https://dukaanmitra.in")).toBe(true);
    expect(uniqueUrls.has("https://dukaanmitra.in/docs")).toBe(true);
    expect(uniqueUrls.has("https://dukaanmitra.in/security")).toBe(true);
    expect(uniqueUrls.has("https://dukaanmitra.in/changelog")).toBe(true);
    expect(uniqueUrls.has("https://dukaanmitra.in/roadmap")).toBe(true);
    expect(uniqueUrls.has("https://dukaanmitra.in/founder")).toBe(true);
    expect(uniqueUrls.has("https://dukaanmitra.in/support")).toBe(true);
    expect(uniqueUrls.has("https://dukaanmitra.in/llms.txt")).toBe(true);
    expect(uniqueUrls.has("https://dukaanmitra.in/llms-full.txt")).toBe(true);

    // Verify programmatic comparisons, pages, and blogs
    expect(uniqueUrls.has("https://dukaanmitra.in/compare/okcredit")).toBe(true);
    expect(uniqueUrls.has("https://dukaanmitra.in/p/retail-store-software")).toBe(true);
    expect(uniqueUrls.has("https://dukaanmitra.in/p/bharat-commerce-os")).toBe(true);
    expect(uniqueUrls.has("https://dukaanmitra.in/blog/udhaar-ka-hisaab-kaise-rakhe")).toBe(true);

    // Verify city routes (including /:city previously dropped by generate-sitemap.js)
    expect(uniqueUrls.has("https://dukaanmitra.in/solutions/retail-ai-kanpur")).toBe(true);
    expect(uniqueUrls.has("https://dukaanmitra.in/kanpur")).toBe(true);

    // Verify state hub and global city routes from geoData.json
    expect(uniqueUrls.has("https://dukaanmitra.in/solutions/india/uttar-pradesh")).toBe(true);
    expect(uniqueUrls.has("https://dukaanmitra.in/solutions/india/uttar-pradesh/kanpur")).toBe(
      true
    );

    // Verify all expected public artifacts are written only to publicDir
    expect(fs.existsSync(path.join(publicDir, "robots.txt"))).toBe(true);
    expect(fs.existsSync(path.join(publicDir, "city-map.json"))).toBe(true);
    expect(fs.existsSync(path.join(publicDir, "llms.txt"))).toBe(true);
    expect(fs.existsSync(path.join(publicDir, "llms-full.txt"))).toBe(true);
    expect(fs.readFileSync(path.join(publicDir, `${INDEXNOW_KEY}.txt`), "utf8")).toBe(INDEXNOW_KEY);
    expect(fs.existsSync(path.join(tmpDir, "dist"))).toBe(false);
  });

  it("writes allowlisted public docs with zero leaked internal .md filenames and distinct llms.txt vs llms-full.txt", () => {
    const tmpDir = createTempDir();
    const publicDir = path.join(tmpDir, "public");
    const logger = createSilentLogger();

    generateSeo({
      publicDir,
      geoDataPath: REAL_GEO_DATA_PATH,
      logger,
    });

    const llmsTxt = fs.readFileSync(path.join(publicDir, "llms.txt"), "utf8");
    const llmsFullTxt = fs.readFileSync(path.join(publicDir, "llms-full.txt"), "utf8");

    // No internal markdown files leaked
    for (const content of [llmsTxt, llmsFullTxt]) {
      expect(content).not.toMatch(/\.md\b/i);
      expect(content).not.toContain("SECURITY_REPORT");
      expect(content).not.toContain("ENVIRONMENT_AND_SECRETS");
      expect(content).not.toContain("AGENTS.md");
      expect(content).not.toContain("TECH_DEBT");
    }

    // Explicit allowlist of public documentation routes present in both
    for (const doc of PUBLIC_DOC_ROUTES) {
      expect(llmsTxt).toContain(`https://dukaanmitra.in${doc.path}`);
      expect(llmsFullTxt).toContain(`https://dukaanmitra.in${doc.path}`);
    }

    // llms.txt is a concise summary while llms-full.txt includes API contract and full directory
    expect(llmsTxt).not.toBe(llmsFullTxt);
    expect(llmsFullTxt.length).toBeGreaterThan(llmsTxt.length);
    expect(llmsTxt).not.toContain("## API Endpoint Definitions");
    expect(llmsFullTxt).toContain("## API Endpoint Definitions");
    expect(llmsFullTxt).toContain("POST /api/verify-payment");
    expect(llmsFullTxt).toContain("### Use Cases & Local Solutions (Programmatic Hubs)");
  });

  it("applies SITE_URL environment override and normalizes trailing slashes", () => {
    const tmpDir = createTempDir();
    const publicDir = path.join(tmpDir, "public");
    const logger = createSilentLogger();

    const prevSiteUrl = process.env.SITE_URL;
    process.env.SITE_URL = "https://preview.dukaanmitra.in///";
    try {
      const result = generateSeo({
        publicDir,
        geoDataPath: REAL_GEO_DATA_PATH,
        logger,
      });
      expect(result.siteUrl).toBe("https://preview.dukaanmitra.in");
    } finally {
      if (prevSiteUrl === undefined) {
        delete process.env.SITE_URL;
      } else {
        process.env.SITE_URL = prevSiteUrl;
      }
    }

    const sitemapXml = fs.readFileSync(path.join(publicDir, "sitemap.xml"), "utf8");
    const robotsTxt = fs.readFileSync(path.join(publicDir, "robots.txt"), "utf8");
    const llmsTxt = fs.readFileSync(path.join(publicDir, "llms.txt"), "utf8");

    expect(sitemapXml).toContain("<loc>https://preview.dukaanmitra.in</loc>");
    expect(sitemapXml).toContain("<loc>https://preview.dukaanmitra.in/docs</loc>");
    expect(sitemapXml).not.toContain("https://dukaanmitra.in");
    expect(robotsTxt).toContain("Sitemap: https://preview.dukaanmitra.in/sitemap.xml");
    expect(llmsTxt).toContain("Website: https://preview.dukaanmitra.in");
  });

  it("fails fast before writing any files when SITE_URL has an invalid protocol", () => {
    const tmpDir = createTempDir();
    const publicDir = path.join(tmpDir, "public");
    const logger = createSilentLogger();

    expect(() =>
      generateSeo({
        publicDir,
        geoDataPath: REAL_GEO_DATA_PATH,
        siteUrl: "ftp://invalid.dukaanmitra.in",
        logger,
      })
    ).toThrow(/Invalid SITE_URL protocol/i);

    expect(fs.existsSync(publicDir)).toBe(false);
  });

  it("logs a warning and still generates core, programmatic, blog, and city routes when geoData.json is missing or empty", () => {
    const tmpDir = createTempDir();
    const publicDirMissing = path.join(tmpDir, "public-missing");
    const missingLogger = createSilentLogger();

    generateSeo({
      publicDir: publicDirMissing,
      geoDataPath: path.join(tmpDir, "does-not-exist.json"),
      logger: missingLogger,
    });

    expect(missingLogger.warn).toHaveBeenCalled();
    const missingSitemap = fs.readFileSync(path.join(publicDirMissing, "sitemap.xml"), "utf8");
    expect(missingSitemap).toContain("<loc>https://dukaanmitra.in/features</loc>");
    expect(missingSitemap).toContain("<loc>https://dukaanmitra.in/p/retail-store-software</loc>");
    expect(missingSitemap).toContain(
      "<loc>https://dukaanmitra.in/blog/udhaar-ka-hisaab-kaise-rakhe</loc>"
    );
    expect(missingSitemap).toContain("<loc>https://dukaanmitra.in/kanpur</loc>");
    expect(
      JSON.parse(fs.readFileSync(path.join(publicDirMissing, "city-map.json"), "utf8"))
    ).toEqual([]);

    const emptyGeoPath = path.join(tmpDir, "empty-geo.json");
    fs.writeFileSync(emptyGeoPath, "", "utf8");
    const publicDirEmpty = path.join(tmpDir, "public-empty");
    const emptyLogger = createSilentLogger();

    generateSeo({
      publicDir: publicDirEmpty,
      geoDataPath: emptyGeoPath,
      logger: emptyLogger,
    });

    expect(emptyLogger.warn).toHaveBeenCalled();
    expect(fs.existsSync(path.join(publicDirEmpty, "sitemap.xml"))).toBe(true);
  });

  it("makes zero outbound network calls during prebuild generation", () => {
    const tmpDir = createTempDir();
    const publicDir = path.join(tmpDir, "public");
    const logger = createSilentLogger();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("fetch should never be called during generateSeo");
    });

    generateSeo({
      publicDir,
      geoDataPath: REAL_GEO_DATA_PATH,
      logger,
    });

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("submitIndexNow", () => {
  function writeSampleSitemap(dir: string, siteUrl = DEFAULT_SITE_URL) {
    const sitemapPath = path.join(dir, "sitemap.xml");
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${siteUrl}</loc></url>
  <url><loc>${siteUrl}/docs</loc></url>
  <url><loc>${siteUrl}/docs</loc></url>
</urlset>`;
    fs.writeFileSync(sitemapPath, xml, "utf8");
    return sitemapPath;
  }

  it("parses unique <loc> URLs from sitemap.xml", () => {
    const urls = parseSitemapUrls(`
      <urlset>
        <url><loc>https://dukaanmitra.in</loc></url>
        <url><loc>https://dukaanmitra.in/docs</loc></url>
        <url><loc>https://dukaanmitra.in/docs</loc></url>
      </urlset>
    `);
    expect(urls).toEqual(["https://dukaanmitra.in", "https://dukaanmitra.in/docs"]);
  });

  it("skips submission when INDEXNOW_ENABLED is not true", async () => {
    const tmpDir = createTempDir();
    const sitemapPath = writeSampleSitemap(tmpDir);
    const fetchMock = vi.fn();
    const logger = createSilentLogger();

    const result = await submitIndexNow({
      sitemapPath,
      siteUrl: DEFAULT_SITE_URL,
      indexNowEnabled: "false",
      fetch: fetchMock,
      logger,
    });

    expect(result.submitted).toBe(false);
    expect(result.reason).toBe("indexnow-disabled");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips submission when SITE_URL is not production https://dukaanmitra.in", async () => {
    const tmpDir = createTempDir();
    const sitemapPath = writeSampleSitemap(tmpDir, "https://staging.dukaanmitra.in");
    const fetchMock = vi.fn();
    const logger = createSilentLogger();

    const result = await submitIndexNow({
      sitemapPath,
      siteUrl: "https://staging.dukaanmitra.in/",
      indexNowEnabled: "true",
      fetch: fetchMock,
      logger,
    });

    expect(result.submitted).toBe(false);
    expect(result.reason).toBe("non-production-site-url");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("submits parsed sitemap URLs when SITE_URL is production and INDEXNOW_ENABLED is true", async () => {
    const tmpDir = createTempDir();
    const sitemapPath = writeSampleSitemap(tmpDir);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => "",
    });
    const logger = createSilentLogger();

    const result = await submitIndexNow({
      sitemapPath,
      siteUrl: "https://dukaanmitra.in/",
      indexNowEnabled: "true",
      fetch: fetchMock,
      logger,
    });

    expect(result).toEqual({ submitted: true, status: 200, urlCount: 2 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [endpoint, init] = fetchMock.mock.calls[0];
    expect(endpoint).toBe(INDEXNOW_ENDPOINT);
    expect(init.method).toBe("POST");
    const payload = JSON.parse(init.body);
    expect(payload).toEqual({
      host: "dukaanmitra.in",
      key: INDEXNOW_KEY,
      keyLocation: `https://dukaanmitra.in/${INDEXNOW_KEY}.txt`,
      urlList: ["https://dukaanmitra.in", "https://dukaanmitra.in/docs"],
    });
  });

  it("logs HTTP errors and network timeouts without throwing", async () => {
    const tmpDir = createTempDir();
    const sitemapPath = writeSampleSitemap(tmpDir);
    const logger = createSilentLogger();

    const httpErrorResult = await submitIndexNow({
      sitemapPath,
      siteUrl: DEFAULT_SITE_URL,
      indexNowEnabled: "true",
      fetch: vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        text: async () => "Service Unavailable",
      }),
      logger,
    });

    expect(httpErrorResult.submitted).toBe(false);
    expect(httpErrorResult.reason).toBe("http-error");
    expect(httpErrorResult.status).toBe(503);
    expect(logger.warn).toHaveBeenCalled();

    const abortError = new Error("The operation was aborted");
    abortError.name = "AbortError";
    const timeoutResult = await submitIndexNow({
      sitemapPath,
      siteUrl: DEFAULT_SITE_URL,
      indexNowEnabled: "true",
      fetch: vi.fn().mockRejectedValue(abortError),
      logger,
    });

    expect(timeoutResult.submitted).toBe(false);
    expect(timeoutResult.reason).toBe("timeout");
    expect(logger.warn).toHaveBeenCalled();
  });
});
