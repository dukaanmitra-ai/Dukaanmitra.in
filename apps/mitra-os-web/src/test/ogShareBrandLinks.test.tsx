import React from "react";
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { HelmetProvider } from "react-helmet-async";
import { AuthSessionProvider } from "../../contexts/AuthSessionContext";
import BlogPost, { buildBlogShareUrl } from "../../components/BlogPost";
import Contact from "../../components/Contact";
import About from "../../components/About";
import { GlobalCityPage } from "../../components/GlobalCityPage";
import Layout from "../../components/Layout";
import {
  COMPANY_LINKEDIN_URL,
  DEFAULT_OG_IMAGE_URL,
  FOUNDER_LINKEDIN_URL,
  OFFICIAL_PARTNERSHIPS_EMAIL,
  OFFICIAL_PARTNERSHIPS_MAILTO,
} from "../../lib/brandLinks";

vi.mock("firebase/auth", () => ({
  getAuth: vi.fn(() => ({})),
  onAuthStateChanged: vi.fn((_auth, cb: (user: unknown) => void) => {
    cb(null);
    return vi.fn();
  }),
  signOut: vi.fn().mockResolvedValue(undefined),
  GoogleAuthProvider: vi.fn(),
  signInWithPopup: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
}));

vi.mock("../../components/HybridMovieWrapper", () => ({
  HybridMovieWrapper: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));

describe("Static OG metadata and default raster preview card", () => {
  it("index.html declares static OG, Twitter, and canonical tags pointing to og-default.png", () => {
    const indexPath = path.resolve(process.cwd(), "index.html");
    const html = fs.readFileSync(indexPath, "utf8");

    expect(html).toContain('<link rel="canonical" href="https://dukaanmitra.in/" />');
    expect(html).toContain('<meta property="og:url" content="https://dukaanmitra.in/" />');
    expect(html).toContain('<meta property="og:site_name" content="DukaanMitra" />');
    expect(html).toContain(
      `<meta property="og:image" content="${DEFAULT_OG_IMAGE_URL}" />`
    );
    expect(html).toContain('<meta property="og:image:width" content="1200" />');
    expect(html).toContain('<meta property="og:image:height" content="630" />');
    expect(html).toContain(
      `<meta name="twitter:image" content="${DEFAULT_OG_IMAGE_URL}" />`
    );
  });

  it("public/og-default.png exists and is a 1200x630 PNG", () => {
    const pngPath = path.resolve(process.cwd(), "public/og-default.png");
    const buf = fs.readFileSync(pngPath);

    // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
    expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    expect(width).toBe(1200);
    expect(height).toBe(630);
  });
});

describe("BlogPost social share intents", () => {
  const slug = "whatsapp-se-khata-kaise-likhe-guide";
  let openSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    window.gtag = vi.fn();
  });

  afterEach(() => {
    openSpy.mockRestore();
    delete window.gtag;
  });

  it("builds encoded share URLs with UTM parameters for WhatsApp, Twitter, and LinkedIn", () => {
    const title = "WhatsApp se Khata Kaise Likhe";

    const wa = buildBlogShareUrl("WhatsApp", slug, title);
    expect(wa.trackedUrl).toBe(
      `https://dukaanmitra.in/blog/${slug}?utm_source=whatsapp&utm_medium=social&utm_campaign=blog_share`
    );
    expect(wa.shareUrl).toBe(
      `https://wa.me/?text=${encodeURIComponent(`${title} ${wa.trackedUrl}`)}`
    );

    const tw = buildBlogShareUrl("Twitter", slug, title);
    expect(tw.trackedUrl).toBe(
      `https://dukaanmitra.in/blog/${slug}?utm_source=twitter&utm_medium=social&utm_campaign=blog_share`
    );
    expect(tw.shareUrl).toBe(
      `https://twitter.com/intent/tweet?text=${encodeURIComponent(title)}&url=${encodeURIComponent(tw.trackedUrl)}`
    );

    const li = buildBlogShareUrl("LinkedIn", slug, title);
    expect(li.trackedUrl).toBe(
      `https://dukaanmitra.in/blog/${slug}?utm_source=linkedin&utm_medium=social&utm_campaign=blog_share`
    );
    expect(li.shareUrl).toBe(
      `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(li.trackedUrl)}`
    );
  });

  it("opens encoded share URLs with noopener,noreferrer and emits GA4 social_share event on click", () => {
    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={[`/blog/${slug}`]}>
          <Routes>
            <Route path="/blog/:slug" element={<BlogPost />} />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>
    );

    const platforms = [
      { label: "WhatsApp", source: "whatsapp", prefix: "https://wa.me/?text=" },
      {
        label: "Twitter",
        source: "twitter",
        prefix: "https://twitter.com/intent/tweet?",
      },
      {
        label: "LinkedIn",
        source: "linkedin",
        prefix: "https://www.linkedin.com/sharing/share-offsite/?url=",
      },
    ];

    for (const { label, source, prefix } of platforms) {
      openSpy.mockClear();
      (window.gtag as ReturnType<typeof vi.fn>).mockClear();

      fireEvent.click(screen.getByRole("button", { name: `Share on ${label}` }));

      expect(openSpy).toHaveBeenCalledTimes(1);
      const [openedUrl, target, features] = openSpy.mock.calls[0];
      expect(String(openedUrl).startsWith(prefix)).toBe(true);
      expect(decodeURIComponent(String(openedUrl))).toContain(
        `utm_source=${source}`
      );
      expect(decodeURIComponent(String(openedUrl))).toContain(
        "utm_medium=social"
      );
      expect(decodeURIComponent(String(openedUrl))).toContain(
        "utm_campaign=blog_share"
      );
      expect(target).toBe("_blank");
      expect(features).toBe("noopener,noreferrer");

      expect(window.gtag).toHaveBeenCalledWith(
        "event",
        "social_share",
        expect.objectContaining({
          platform: source,
          slug,
          url: `https://dukaanmitra.in/blog/${slug}?utm_source=${source}&utm_medium=social&utm_campaign=blog_share`,
        })
      );
    }
  });

  it("handles undefined window.gtag and popup-blocked window.open without throwing", () => {
    delete window.gtag;
    openSpy.mockImplementation(() => {
      throw new Error("Popup blocked");
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={[`/blog/${slug}`]}>
          <Routes>
            <Route path="/blog/:slug" element={<BlogPost />} />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>
    );

    expect(() =>
      fireEvent.click(screen.getByRole("button", { name: "Share on LinkedIn" }))
    ).not.toThrow();

    warnSpy.mockRestore();
  });
});

describe("Unified brand links across public pages", () => {
  it("Contact renders partnerships@dukaanmitra.in and omits personal Gmail", () => {
    const { container } = render(
      <HelmetProvider>
        <MemoryRouter initialEntries={["/contact"]}>
          <Contact />
        </MemoryRouter>
      </HelmetProvider>
    );

    const emailLink = screen.getByRole("link", {
      name: OFFICIAL_PARTNERSHIPS_EMAIL,
    });
    expect(emailLink).toHaveAttribute("href", OFFICIAL_PARTNERSHIPS_MAILTO);
    expect(container.innerHTML).not.toContain("amitsharma99976@gmail.com");
  });

  it("About renders canonical founder LinkedIn URL", () => {
    render(
      <HelmetProvider>
        <MemoryRouter initialEntries={["/about"]}>
          <About />
        </MemoryRouter>
      </HelmetProvider>
    );

    const linkedInLink = screen.getByRole("link", { name: /LinkedIn/i });
    expect(linkedInLink).toHaveAttribute("href", FOUNDER_LINKEDIN_URL);
  });

  it("GlobalCityPage renders canonical founder LinkedIn URL", () => {
    const { container } = render(
      <HelmetProvider>
        <MemoryRouter initialEntries={["/solutions/india/uttar-pradesh/kanpur"]}>
          <Routes>
            <Route
              path="/solutions/:country/:state/:city"
              element={<GlobalCityPage />}
            />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>
    );

    const founderLink = screen.getByRole("link", { name: "Amit Sharma" });
    expect(founderLink).toHaveAttribute("href", FOUNDER_LINKEDIN_URL);
    expect(container.innerHTML).not.toContain("linkedin.com/in/amitsharma");
  });

  it("Layout renders canonical company LinkedIn URL in footer", () => {
    const { container } = render(
      <HelmetProvider>
        <AuthSessionProvider>
          <MemoryRouter initialEntries={["/"]}>
            <Layout>
              <div>Page content</div>
            </Layout>
          </MemoryRouter>
        </AuthSessionProvider>
      </HelmetProvider>
    );

    const companyLinkedIn = container.querySelector(
      `a[href="${COMPANY_LINKEDIN_URL}"]`
    );
    expect(companyLinkedIn).not.toBeNull();
  });
});
