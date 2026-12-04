import { describe, it, expect } from "vitest";
import { createHash } from "crypto";
import { readFileSync } from "fs";
import { resolve } from "path";

// Security headers ship from vercel.json. Pinned here so a config edit can't
// quietly drop them:
//  - frame-ancestors / X-Frame-Options: the coach app can't be framed by
//    another site (a framed "Make Head" or "Remove" button could be
//    clickjacked).
//  - Referrer-Policy: a parent-form link's slug never leaks in full to
//    another site (origin only, cross-origin). Deliberately NOT no-referrer:
//    Firebase API keys restricted by HTTP referrer need it.
//  - A script CSP is a separate step (Firebase auth, Sentry, the inline theme
//    script); these directives restrict no scripts.
//  - That step has started as Content-Security-Policy-Report-Only: the full
//    policy, sent in the mode where a mistake costs a console message instead
//    of a blank app. A wrong script-src can't be caught by a unit test — it
//    takes the live site, sign-in included — so it is NOT enforced yet. What
//    can be checked here is that the policy matches the code: the inline
//    script's hash, and the hosts the app really calls.
const config = JSON.parse(
  readFileSync(resolve(__dirname, "../../vercel.json"), "utf8"),
);
const headers = Object.fromEntries(
  config.headers
    .find((h: any) => h.source === "/(.*)")
    .headers.map((h: any) => [h.key.toLowerCase(), h.value]),
);

const root = (file: string) =>
  readFileSync(resolve(__dirname, "../..", file), "utf8");

// "a b c; d e" -> { a: ["b", "c"], d: ["e"] }
const parseCsp = (value: string): Record<string, string[]> =>
  Object.fromEntries(
    value
      .split(";")
      .map((d) => d.trim().split(/\s+/))
      .filter((parts) => parts[0])
      .map(([name, ...sources]) => [name, sources]),
  );

describe("vercel.json security headers", () => {
  it("can't be framed", () => {
    expect(headers["content-security-policy"]).toMatch(
      /frame-ancestors 'none'/,
    );
    expect(headers["x-frame-options"]).toBe("DENY");
  });
  it("sends origin-only referrers cross-site and no sniffing", () => {
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["x-content-type-options"]).toBe("nosniff");
  });
  it("turns off device features the app never uses", () => {
    for (const f of ["camera=()", "microphone=()", "geolocation=()"])
      expect(headers["permissions-policy"]).toContain(f);
  });
  it("still routes the SPA and leaves /api alone", () => {
    expect(config.rewrites).toEqual([
      { source: "/((?!api/).*)", destination: "/index.html" },
    ]);
  });

  it("leaves the ENFORCING policy exactly as it was", () => {
    // Nothing here may start blocking scripts, styles or requests until the
    // report-only policy below has run clean on the live site.
    expect(headers["content-security-policy"]).toBe(
      "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
    );
  });
});

describe("vercel.json report-only content security policy", () => {
  const csp = parseCsp(headers["content-security-policy-report-only"] || "");

  it("is sent, and locks everything unlisted to this origin", () => {
    expect(csp["default-src"]).toEqual(["'self'"]);
    // Promoting it later must not LOSE what is enforced today.
    expect(csp["frame-ancestors"]).toEqual(["'none'"]);
    expect(csp["object-src"]).toEqual(["'none'"]);
    expect(csp["base-uri"]).toEqual(["'self'"]);
    expect(csp["form-action"]).toEqual(["'self'"]);
  });

  it("allows index.html's inline script by hash — and no other inline script", () => {
    const html = root("index.html");
    const inline = [
      ...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g),
    ].map((m) => m[1]);
    // The theme-before-first-paint script. If one is added, changed or even
    // re-indented, its hash changes and this fails until vercel.json follows
    // (Vite copies inline classic scripts into dist/index.html byte for byte).
    expect(inline.length).toBe(1);
    const hashes = inline.map(
      (body) =>
        `'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`,
    );
    for (const hash of hashes) expect(csp["script-src"]).toContain(hash);
    expect(csp["script-src"].filter((s) => s.startsWith("'sha"))).toEqual(
      hashes,
    );
    expect(csp["script-src"]).toContain("'self'");
    for (const banned of ["'unsafe-inline'", "'unsafe-eval'", "*", "https:"])
      expect(csp["script-src"]).not.toContain(banned);
  });

  it("allows Google sign-in: the gapi loader script and the auth helper frame", () => {
    expect(csp["script-src"]).toContain("https://apis.google.com");
    // The helper iframe lives on the Firebase auth domain the app is
    // configured with — read from the config, so the two can't drift.
    const authDomain = /authDomain:\s*"([^"]+)"/.exec(
      root("src/firebase.ts"),
    )?.[1];
    expect(authDomain).toBeTruthy();
    expect(csp["frame-src"]).toEqual([`https://${authDomain}`]);
  });

  it("allows every host the app calls, and nothing broader", () => {
    const connect = csp["connect-src"];
    expect(connect).toContain("'self'"); // /api/*, Vercel speed insights
    expect(connect).toContain("https://*.googleapis.com"); // Firestore + Auth
    expect(connect).toContain("https://*.sentry.io"); // only with a DSN set
    // Weather: whatever hosts src/utils/weather.ts fetches from.
    const weatherHosts = [
      ...new Set(
        [
          ...root("src/utils/weather.ts").matchAll(/https:\/\/[a-z0-9.-]+/g),
        ].map((m) => m[0]),
      ),
    ];
    expect(weatherHosts.length).toBeGreaterThan(0);
    for (const host of weatherHosts) expect(connect).toContain(host);
    for (const banned of ["*", "https:", "http:", "data:"])
      expect(connect).not.toContain(banned);
  });

  it("covers the app's styles, fonts and images", () => {
    // Inline style attributes are everywhere (team colors), so this is the
    // one place 'unsafe-inline' is expected.
    expect(csp["style-src"]).toEqual(["'self'", "'unsafe-inline'"]);
    // Fonts are self-hosted (@fontsource), never inlined into the CSS.
    expect(csp["font-src"]).toEqual(["'self'"]);
    // Logos are data: URLs; older teams still point at Firebase Storage.
    for (const src of [
      "'self'",
      "data:",
      "blob:",
      "https://firebasestorage.googleapis.com",
    ])
      expect(csp["img-src"]).toContain(src);
    expect(csp["img-src"]).not.toContain("*");
    expect(csp["worker-src"]).toEqual(["'self'"]);
    expect(csp["manifest-src"]).toEqual(["'self'"]);
  });
});
