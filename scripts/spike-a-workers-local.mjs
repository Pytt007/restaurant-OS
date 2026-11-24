#!/usr/bin/env node
/**
 * SPIKE A (Lot 0 — L00.5) : Exécution locale réelle Cloudflare Workers (workerd via wrangler dev --local)
 * Zéro compte Cloudflare, zéro déploiement, 100 % local.
 * Vérifie sur le Worker compilé (apps/web/dist/server/wrangler.json) :
 *   - GET /                 -> 200 + HTML SSR Design System V0.4 + en-têtes sécurité
 *   - GET /api/v1/health    -> 200 + enveloppe JSON /api/v1 + Cache-Control no-store + Referrer-Policy no-referrer
 *   - GET /sw.js            -> 200 + service worker PWA
 */
import { spawn } from "node:child_process";
import path from "node:path";

const WEB_DIR = path.resolve(process.cwd(), "apps", "web");
const PORT = 8788;
const BASE_URL = `http://127.0.0.1:${PORT}`;

const isWin = process.platform === "win32";
const child = spawn(
  isWin ? "cmd.exe" : "pnpm",
  isWin
    ? [
        "/c",
        "pnpm",
        "exec",
        "wrangler",
        "dev",
        "--local",
        "--config",
        "dist/server/wrangler.json",
        "--port",
        String(PORT),
        "--ip",
        "127.0.0.1",
      ]
    : [
        "exec",
        "wrangler",
        "dev",
        "--local",
        "--config",
        "dist/server/wrangler.json",
        "--port",
        String(PORT),
        "--ip",
        "127.0.0.1",
      ],
  {
    cwd: WEB_DIR,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  },
);

let logs = "";
child.stdout.on("data", (chunk) => {
  logs += chunk.toString();
});
child.stderr.on("data", (chunk) => {
  logs += chunk.toString();
});

async function waitForReady(timeoutMs = 25_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode !== null) {
      throw new Error(`wrangler dev s'est arrêté prématurément (code ${child.exitCode}).\n${logs}`);
    }
    try {
      const res = await fetch(`${BASE_URL}/api/v1/health`);
      if (res.status === 200) return;
    } catch {
      // pas encore prêt
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timeout attente worker local sur ${BASE_URL}.\n${logs}`);
}

function assert(cond, message) {
  if (!cond) throw new Error(`ÉCHEC SPIKE A : ${message}`);
}

try {
  await waitForReady();

  // 1. Test /api/v1/health dans workerd
  const healthRes = await fetch(`${BASE_URL}/api/v1/health`);
  assert(healthRes.status === 200, `/api/v1/health status=${healthRes.status}`);
  const healthJson = await healthRes.json();
  assert(healthJson.data?.status === "ok", "health data.status !== ok");
  assert(healthJson.data?.apiVersion === "v1", "health apiVersion !== v1");
  assert(healthJson.data?.pricingPublicEnabled === false, "pricingPublicEnabled doit être false");
  assert(healthJson.data?.realPaymentsEnabled === false, "realPaymentsEnabled doit être false");
  assert(Boolean(healthJson.meta?.requestId), "meta.requestId manquant");
  assert(
    (healthRes.headers.get("cache-control") ?? "").includes("no-store"),
    "Cache-Control no-store manquant sur /api/v1/health",
  );
  assert(
    healthRes.headers.get("referrer-policy") === "no-referrer",
    `Referrer-Policy attendu no-referrer, reçu ${healthRes.headers.get("referrer-policy")}`,
  );
  assert(
    healthRes.headers.get("x-content-type-options") === "nosniff",
    "X-Content-Type-Options nosniff manquant",
  );

  // 2. Test SSR / dans workerd
  const homeRes = await fetch(`${BASE_URL}/`);
  assert(homeRes.status === 200, `/ status=${homeRes.status}`);
  const homeHtml = await homeRes.text();
  assert(homeHtml.includes("Restaurant OS"), "HTML SSR / ne contient pas Restaurant OS");
  assert(
    homeRes.headers.get("x-frame-options") === "DENY",
    `X-Frame-Options attendu DENY, reçu ${homeRes.headers.get("x-frame-options")}`,
  );

  // 3. Test asset statique PWA /sw.js
  const swRes = await fetch(`${BASE_URL}/sw.js`);
  assert(swRes.status === 200, `/sw.js status=${swRes.status}`);
  const swText = await swRes.text();
  assert(swText.includes("NEVER_CACHE_PREFIXES"), "/sw.js ne contient pas NEVER_CACHE_PREFIXES");

  console.log(
    "OK — SPIKE A RÉELLEMENT EXÉCUTÉ DANS CLOUDFLARE WORKERS LOCAL (workerd) : /, /api/v1/health et /sw.js validés.",
  );
} finally {
  if (isWin && child.pid) {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
}
