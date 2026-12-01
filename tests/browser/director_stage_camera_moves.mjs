/** Minimal durable push/pull flow. No model service; real shared renderer and storage. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright-core"
);
const locale = process.env.DIRECTOR_STAGE_LOCALE ?? "en-US";
const L =
  locale === "zh-CN"
    ? {
        open: "进入导演台",
        cameras: "机位",
        target: "目标相机",
        push: "推近",
        pull: "拉远",
        dialog: "相机运镜",
        distance: "移动距离（米）",
        apply: "应用运镜",
        cancel: "取消",
        dynamic: "动态",
        delete: "删除运镜",
        time: "预览时间（秒）",
        preview: "导演预览来源",
        saved: "已应用",
        applyEdits: "应用编辑",
      }
    : {
        open: "Open director stage",
        cameras: "Cameras",
        target: "Destination camera",
        push: "Push in",
        pull: "Pull out",
        dialog: "Camera movement",
        distance: "Travel distance (m)",
        apply: "Apply movement",
        cancel: "Cancel",
        dynamic: "Dynamic",
        delete: "Delete movement",
        time: "Preview time (s)",
        preview: "Director preview source",
        saved: "applied",
        applyEdits: "Apply edits",
      };
const api = process.env.CREATION_API_URL ?? "http://127.0.0.1:8051";
const base = process.env.CREATION_WEB_URL ?? "http://127.0.0.1:5251";
const headers = {
  "X-OpenDirector-Request": "1",
  "Content-Type": "application/json",
};
async function call(path, body) {
  const response = await fetch(api + path, {
    headers,
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
  assert.ok(response.ok, await response.clone().text());
  return response.json();
}
assert.equal((await call("/api/creation-test-health")).isolated, true);
const pid = crypto.randomUUID(),
  did = crypto.randomUUID(),
  itemId = crypto.randomUUID();
async function command(type, payload) {
  const receipt = await call(`/api/creation/projects/${pid}/commands`, {
    commandId: crypto.randomUUID(),
    projectId: pid,
    type,
    payload,
  });
  assert.equal(receipt.status, "applied", JSON.stringify(receipt));
  return receipt;
}
await command("project.create", {
  name: `Movement ${locale} ${pid.slice(0, 8)}`,
});
const pose = {
  position: { x: 5, y: 3.5, z: 7 },
  target: { x: 0, y: 1, z: 0 },
  fov: 45,
};
const setupSession = crypto.randomUUID();
headers["X-OpenDirector-Session"] = setupSession;
await call(`/api/creation/projects/${pid}/open`, {});
await command("creation.batch", {
  operations: [
    {
      type: "editor.create",
      payload: {
        document: {
          id: did,
          projectId: pid,
          kind: "director",
          inputConnections: [],
          data: {
            background: "#151923",
            duration: 6,
            fps: 30,
            aspectRatio: "16:9",
            activeCameraId: "camera-1",
            cameraSource: "camera",
            shots: [],
            cameras: [
              { id: "camera-1", name: "A", pose, keyframes: [] },
              { id: "camera-2", name: "B", pose, keyframes: [] },
            ],
            objects: [
              {
                id: "box",
                kind: "box",
                name: "Cube",
                color: "#ea9650",
                position: { x: 0, y: 1, z: 0 },
                rotation: { x: 0, y: 0, z: 0 },
                scale: { x: 1, y: 1, z: 1 },
                keyframes: [],
                motionClips: [],
              },
            ],
          },
        },
      },
    },
    {
      type: "canvas.show",
      payload: {
        item: {
          id: itemId,
          projectId: pid,
          kind: "external",
          title: "Stage",
          binding: { role: "editor", objectRef: { id: did, kind: "director" } },
        },
      },
    },
  ],
});
await fetch(`${api}/api/creation/sessions/${setupSession}`, {
  method: "DELETE",
  headers,
});
delete headers["X-OpenDirector-Session"];
const state = () => call(`/api/creation/projects/${pid}`);
const doc = (s) => s.editorDocuments.find((d) => d.id === did);
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_PATH
    ? { executablePath: process.env.CHROMIUM_PATH }
    : {}),
  args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({
  locale,
  viewport: { width: 1700, height: 1100 },
  deviceScaleFactor: 2,
});
page.setDefaultTimeout(20000);
await page.addInitScript((value) => {
  localStorage.setItem("opendirector.locale.v1", value);
  localStorage.setItem("opendirector.modelSetup.v1", "dismissed");
}, locale);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const out =
  process.env.CREATION_SCREENSHOTS ??
  `output/playwright/camera-moves/${locale}`;
mkdirSync(out, { recursive: true });
async function until(predicate) {
  for (let n = 0; n < 200; n++) {
    const value = await state();
    if (predicate(value)) return value;
    await page.waitForTimeout(50);
  }
  throw new Error("Stored state did not settle");
}
async function open() {
  await page.getByRole("button", { name: L.open, exact: true }).click();
  await page.getByRole("tab", { name: L.cameras, exact: true }).click();
}
try {
  await page.goto(`${base}/ai-tool/ai-canvas/${pid}?creation=unified`);
  await open();
  await page.getByRole("button", { name: L.push, exact: true }).waitFor();
  assert.ok(
    await page.getByRole("button", { name: L.push, exact: true }).isDisabled(),
    "no camera is guessed from preview source",
  );
  await page.getByLabel(L.target, { exact: true }).selectOption("camera-1");
  const before = await state();
  await page.getByRole("button", { name: L.push, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: L.dialog, exact: true });
  await dialog.waitFor();
  await dialog.getByLabel(L.distance, { exact: true }).fill("2");
  await page.waitForFunction(
    () => document.querySelector(".cw-stage-move-editor img")?.naturalWidth > 0,
  );
  const first = await dialog.locator("img").getAttribute("src");
  await dialog.getByLabel(L.time, { exact: true }).fill("2");
  await page.waitForFunction(
    (value) =>
      document
        .querySelector(".cw-stage-move-editor img")
        ?.getAttribute("src") !== value,
    first,
  );
  assert.deepEqual(
    doc(await state()),
    doc(before),
    "parameter scrubbing does not persist",
  );
  await dialog.getByRole("button", { name: L.cancel, exact: true }).click();
  assert.deepEqual(doc(await state()), doc(before));
  // Changing Director preview source cannot redirect the explicit destination.
  await page
    .getByLabel(L.preview, { exact: true })
    .first()
    .selectOption("camera:camera-2")
    .catch(async () => {
      const select = page.getByLabel(L.preview, { exact: true }).first();
      const value = await select
        .locator("option")
        .filter({ hasText: "B" })
        .getAttribute("value");
      await select.selectOption(value);
    });
  await page.getByRole("button", { name: L.push, exact: true }).click();
  await dialog.getByLabel(L.distance, { exact: true }).fill("2");
  await page.screenshot({ path: `${out}/preview.png` });
  await dialog.getByRole("button", { name: L.apply, exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  let saved = doc(
    await until((s) => doc(s).data.cameras[0].moveClips?.length === 1),
  );
  const clip = saved.data.cameras[0].moveClips[0];
  assert.equal(saved.data.cameras[1].moveClips?.length ?? 0, 0);
  assert.equal(saved.data.cameras.length, 2);
  assert.equal(saved.data.shots.length, 0);
  assert.equal(clip.parameters.distance, 2);
  await page.getByRole("button", { name: L.dynamic, exact: true }).click();
  const interval = page.locator(`[data-camera-move-id="${clip.id}"]`);
  await interval.waitFor();
  await interval.click();
  await dialog.getByLabel(L.distance, { exact: true }).fill("3");
  await dialog.getByRole("button", { name: L.apply, exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  saved = doc(
    await until(
      (s) => doc(s).data.cameras[0].moveClips?.[0]?.parameters.distance === 3,
    ),
  );
  assert.equal(saved.data.cameras[0].moveClips[0].id, clip.id);
  await page.reload();
  await open();
  await page.getByRole("button", { name: L.dynamic, exact: true }).click();
  await page.locator(`[data-camera-move-id="${clip.id}"]`).click();
  await dialog.getByLabel(L.distance, { exact: true }).waitFor();
  assert.equal(
    await dialog.getByLabel(L.distance, { exact: true }).inputValue(),
    "3",
  );
  await dialog.getByRole("button", { name: L.delete, exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await until((s) => !doc(s).data.cameras[0].moveClips?.length);
  assert.deepEqual(errors, []);
  writeFileSync(
    `${out}/evidence.json`,
    JSON.stringify(
      {
        locale,
        projectId: pid,
        clipId: clip.id,
        savedRecipe: saved.data.cameras[0].moveClips[0],
        errors,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      locale,
      projectId: pid,
      clipId: clip.id,
      output: out,
      status: "passed",
    }),
  );
} catch (error) {
  await page.screenshot({ path: `${out}/failure.png` });
  writeFileSync(`${out}/failure.txt`, await page.locator("body").innerText());
  throw error;
} finally {
  await browser.close();
}
