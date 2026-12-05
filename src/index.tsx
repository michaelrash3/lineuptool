import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "./fonts";
import "./styles.css";
import App from "./App";
import { initErrorReporting } from "./utils/errorReporter";
import { initSentry } from "./utils/sentry";
import { registerServiceWorkerOnLoad } from "./utils/serviceWorker";

// Capture errors thrown outside React's render path (async, promise rejections).
initErrorReporting();
// Forward reported errors to Sentry when VITE_SENTRY_DSN is configured
// (no-ops and pulls in no SDK otherwise).
initSentry();

// Recover from stale lazy-chunk loads after a deploy. The PDF/Directory exports
// (and other code-split screens) pull their dependencies in with dynamic
// `import()`. When a new build ships while this tab stays open, the old hashed
// chunk it asks for no longer exists on the server, so the import 404s with
// "Failed to fetch dynamically imported module." Vite raises `vite:preloadError`
// for exactly this; reload once to pull the fresh build (the network-first shell
// serves the new index.html and its new chunk hashes). The timestamp guard keeps
// a genuinely-missing chunk from triggering a reload loop.
window.addEventListener("vite:preloadError", () => {
  const KEY = "vite-preload-reloaded-at";
  let last = 0;
  try {
    last = Number(sessionStorage.getItem(KEY) || 0);
  } catch {
    // sessionStorage can throw in private mode — fall through and reload.
  }
  if (Date.now() - last < 10_000) return;
  try {
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    // ignore — reloading without the guard is still better than a dead button.
  }
  window.location.reload();
});

const rootElement = document.getElementById("root")!;
const root = ReactDOM.createRoot(rootElement);

root.render(
  <React.StrictMode>
    {/* useTransitions={false}: navigations update the URL in the same render
        pass they were asked for, as they did before React Router 7. The
        shell's URL-and-state mirroring (useMainShellRouting) depends on that
        ordering; with the v7 default a redirect lands a render late and the
        shell pushes an extra history entry. */}
    <BrowserRouter useTransitions={false}>
      <App />
    </BrowserRouter>
  </React.StrictMode>,
);

// Register the offline-shell service worker in production builds only.
// Development bundles change with every HMR push, so caching them just gets in
// the way. This is the app's ONLY registration call — see
// src/utils/serviceWorker.ts for why that matters, and src/service-worker.js
// for the caching strategy it installs.
if (import.meta.env.PROD) registerServiceWorkerOnLoad();
