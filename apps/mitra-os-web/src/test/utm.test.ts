import { beforeEach, describe, expect, it } from "vitest";
import {
  FIRST_TOUCH_STORAGE_KEY,
  FIRST_TOUCH_TTL_MS,
  LAST_TOUCH_STORAGE_KEY,
  captureAttribution,
  getAnalyticsUtmParams,
  getFirstTouchAttribution,
  getLastTouchAttribution,
  getLeadAttribution,
  parseUtmParams,
} from "../../lib/utm";

describe("UTM attribution utility", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it("parses all supported UTM and LinkedIn click parameters", () => {
    const parsed = parseUtmParams(
      "?utm_source=linkedin&utm_medium=paid_social&utm_campaign=q1_b2b&utm_content=carousel_1&utm_term=kirana_pos&li_fat_id=test123&ignored=foo"
    );

    expect(parsed).toEqual({
      utm_source: "linkedin",
      utm_medium: "paid_social",
      utm_campaign: "q1_b2b",
      utm_content: "carousel_1",
      utm_term: "kirana_pos",
      li_fat_id: "test123",
    });
  });

  it("persists first-touch in localStorage and last-touch in sessionStorage across multi-page navigation", () => {
    const t0 = 1_700_000_000_000;
    captureAttribution({
      pathname: "/",
      search: "?utm_source=linkedin&utm_medium=paid_social&utm_campaign=q1_b2b&li_fat_id=test123",
      referrer: "https://www.linkedin.com/",
      now: t0,
    });

    // Navigate to /pricing and /contact without UTM query parameters
    captureAttribution({
      pathname: "/pricing",
      search: "",
      referrer: "https://dukaanmitra.in/",
      now: t0 + 5_000,
    });
    captureAttribution({
      pathname: "/contact",
      search: "",
      referrer: "https://dukaanmitra.in/pricing",
      now: t0 + 10_000,
    });

    const first = getFirstTouchAttribution(t0 + 10_000);
    const last = getLastTouchAttribution();

    expect(first).toMatchObject({
      utm_source: "linkedin",
      utm_medium: "paid_social",
      utm_campaign: "q1_b2b",
      li_fat_id: "test123",
      landing_path:
        "/?utm_source=linkedin&utm_medium=paid_social&utm_campaign=q1_b2b&li_fat_id=test123",
      referrer: "https://www.linkedin.com/",
    });
    expect(last).toEqual(first);
    expect(getAnalyticsUtmParams(t0 + 10_000)).toEqual({
      utm_source: "linkedin",
      utm_medium: "paid_social",
      utm_campaign: "q1_b2b",
      li_fat_id: "test123",
    });
  });

  it("updates last-touch only when new UTM parameters appear while preserving first-touch", () => {
    const t0 = 1_700_000_000_000;
    captureAttribution({
      pathname: "/",
      search: "?utm_source=linkedin&utm_campaign=q1_b2b&li_fat_id=li_001",
      referrer: "https://www.linkedin.com/",
      now: t0,
    });

    // New campaign click in same session
    captureAttribution({
      pathname: "/pricing",
      search: "?utm_source=google&utm_medium=cpc&utm_campaign=search_brand",
      referrer: "https://www.google.com/",
      now: t0 + 60_000,
    });

    const first = getFirstTouchAttribution(t0 + 60_000);
    const last = getLastTouchAttribution();
    const lead = getLeadAttribution(t0 + 60_000);

    expect(first?.utm_source).toBe("linkedin");
    expect(first?.utm_campaign).toBe("q1_b2b");
    expect(first?.li_fat_id).toBe("li_001");

    expect(last?.utm_source).toBe("google");
    expect(last?.utm_medium).toBe("cpc");
    expect(last?.utm_campaign).toBe("search_brand");

    expect(lead.first_touch?.utm_source).toBe("linkedin");
    expect(lead.last_touch?.utm_source).toBe("google");
    expect(lead.utm_source).toBe("google");
    expect(Object.values(lead).every((v) => v !== undefined)).toBe(true);
  });

  it("expires first-touch attribution after 30 days", () => {
    const t0 = 1_700_000_000_000;
    captureAttribution({
      pathname: "/",
      search: "?utm_source=linkedin&utm_campaign=old_campaign",
      now: t0,
    });

    expect(getFirstTouchAttribution(t0 + FIRST_TOUCH_TTL_MS - 1_000)?.utm_campaign).toBe(
      "old_campaign"
    );
    expect(getFirstTouchAttribution(t0 + FIRST_TOUCH_TTL_MS + 1_000)).toBeNull();
    expect(window.localStorage.getItem(FIRST_TOUCH_STORAGE_KEY)).toBeNull();
    expect(window.sessionStorage.getItem(LAST_TOUCH_STORAGE_KEY)).not.toBeNull();
  });
});
