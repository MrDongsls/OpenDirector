import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright-core"
);

export const base = process.env.CREATION_WEB_URL ?? "http://127.0.0.1:5179";
export const api = process.env.CREATION_API_URL ?? "http://127.0.0.1:8019";
export const headers = {
  "X-OpenDirector-Request": "1",
  "Content-Type": "application/json",
};

export async function call(path, body, extra = {}) {
  const response = await fetch(api + path, {
    headers: { ...headers, ...extra },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
  assert.ok(response.ok, `${response.status}: ${await response.clone().text()}`);
  return response.json();
}

export async function createStageProject(name) {
  assert.equal((await call("/api/creation-test-health")).isolated, true);
  const projectId = crypto.randomUUID();
  const path = `/api/creation/projects/${projectId}`;
  await call(`${path}/commands`, {
    commandId: crypto.randomUUID(),
    projectId,
    type: "project.create",
    payload: { name: `${name} ${projectId.slice(0, 8)}` },
  });
  return { projectId, state: () => call(path) };
}

export function launchStageBrowser() {
  return chromium.launch({
    headless: true,
    ...(process.env.CHROMIUM_PATH
      ? { executablePath: process.env.CHROMIUM_PATH }
      : {}),
    args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
  });
}

export function pollStageState(state, { page, includeSnapshot = true } = {}) {
  return async (predicate, label) => {
    const deadline = Date.now() + 20_000;
    let snapshot;
    while (Date.now() < deadline) {
      snapshot = await state();
      if (predicate(snapshot)) return snapshot;
      if (page) await page.waitForTimeout(100);
      else await sleep(100);
    }
    const detail = includeSnapshot ? `; snapshot: ${JSON.stringify(snapshot)}` : "";
    throw new Error(`Timeout: ${label}${detail}`);
  };
}

/** Match the full accessible name within the supplied page, panel, or dialog. */
export function buttonNamed(root, name) {
  return root.getByRole("button", { name, exact: true });
}
