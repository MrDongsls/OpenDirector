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
        start: "开始（秒）",
        position: "起始位置",
        lookAt: "固定目标",
        fov: "起始视野（度）",
        pick: "捕获对象位置",
        resample: "重新采样起始构图",
        review: "检查构图替换",
        replace: "替换构图",
        play: "播放预览",
        pause: "暂停预览",
        close: "关闭运镜预览",
        undo: "撤销",
        playhead: "舞台播放位置",
        next: "下一步",
        back: "上一步",
        composition: "起始构图",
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
        start: "Start (s)",
        position: "Starting position",
        lookAt: "Fixed target",
        fov: "Starting field of view (deg)",
        pick: "Capture object position",
        resample: "Resample starting composition",
        review: "Review composition replacement",
        replace: "Replace composition",
        play: "Play preview",
        pause: "Pause preview",
        close: "Close movement preview",
        undo: "Undo",
        playhead: "Stage playhead",
        next: "Next",
        back: "Back",
        composition: "Starting composition",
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
              {
                id: "camera-1",
                name: "A",
                aspectRatio: "4:3",
                pose,
                keyframes: [],
              },
              {
                id: "camera-2",
                name: "B",
                pose,
                keyframes: [],
                channels: {
                  position: [],
                  target: [],
                  up: [],
                  focalLength: [
                    { id: "wide", time: 0, value: 45 },
                    { id: "tight", time: 4, value: 65 },
                  ],
                },
              },
            ],
            objects: [
              {
                id: "person",
                kind: "person",
                name: "Performer",
                color: "#7ee7f0",
                position: { x: -1.2, y: 0, z: 0 },
                rotation: { x: 0, y: 0, z: 0 },
                scale: { x: 1, y: 1, z: 1 },
                keyframes: [],
                motionClips: [
                  {
                    id: "wave",
                    start: 0,
                    duration: 6,
                    motion: { preset: "wave", speed: 1, amount: 1 },
                  },
                ],
              },
              {
                id: "box",
                kind: "box",
                name: "Cube",
                color: "#ea9650",
                position: { x: 0, y: 1, z: 0 },
                rotation: { x: 0, y: 0, z: 0 },
                scale: { x: 1, y: 1, z: 1 },
                keyframes: [0, 4].map((time) => ({
                  id: `box-${time}`,
                  time,
                  value: {
                    position: { x: time, y: 1, z: 0 },
                    rotation: { x: 0, y: 0, z: 0 },
                    scale: { x: 1, y: 1, z: 1 },
                  },
                })),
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
  await page.getByRole("button", { name: L.dynamic, exact: true }).click();
  const playhead = page.getByRole("slider", { name: L.playhead, exact: true });
  await playhead.fill("1");
  const mainAt = await playhead.inputValue();
  const undo = page
    .locator(".cw-stage-console")
    .getByRole("button", { name: L.undo, exact: true });
  const undoBefore = await undo.isDisabled();
  const viewBefore = await page.locator(".cw-stage-viewinfo").innerText();
  const selectionBefore = await page
    .locator('.cw-stage-tree-row button[aria-selected="true"]')
    .allTextContents();
  const sourceBefore = await page
    .getByLabel(L.preview, { exact: true })
    .first()
    .inputValue();
  const assertContext = async () => {
    assert.equal(await playhead.inputValue(), mainAt);
    assert.equal(
      await page.locator(".cw-stage-viewinfo").innerText(),
      viewBefore,
    );
    assert.deepEqual(
      await page
        .locator('.cw-stage-tree-row button[aria-selected="true"]')
        .allTextContents(),
      selectionBefore,
    );
    assert.equal(
      await page.getByLabel(L.preview, { exact: true }).first().inputValue(),
      sourceBefore,
    );
  };
  const before = await state();
  await page.getByRole("button", { name: L.push, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: L.dialog, exact: true });
  await dialog.waitFor();
  await dialog.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("w");
  await page.keyboard.press("Shift+Tab");
  assert.ok(
    await dialog
      .getByRole("button", { name: L.next, exact: true })
      .evaluate((button) => button === document.activeElement),
    "reverse Tab stays in dialog",
  );
  await page.keyboard.press("Tab");
  assert.ok(
    await dialog
      .getByRole("button", { name: L.close, exact: true })
      .evaluate((button) => button === document.activeElement),
    "Tab wraps to first dialog action",
  );
  await dialog
    .getByRole("button", { name: L.composition, exact: true })
    .waitFor();
  assert.equal(
    await dialog.getByLabel(`${L.position} X`, { exact: true }).inputValue(),
    "5",
  );
  assert.equal(
    await dialog.getByLabel(L.fov, { exact: true }).inputValue(),
    "45",
  );
  await dialog.getByLabel(`${L.position} X`, { exact: true }).fill("6");
  await dialog.getByLabel(L.fov, { exact: true }).fill("60");
  await dialog.getByRole("button", { name: L.next, exact: true }).click();
  await dialog.getByLabel(L.distance, { exact: true }).fill("2");
  await dialog.getByRole("button", { name: L.next, exact: true }).click();
  await dialog.getByLabel(L.start, { exact: true }).fill("2");
  await dialog.getByRole("button", { name: L.back, exact: true }).click();
  assert.equal(
    await dialog.getByLabel(L.distance, { exact: true }).inputValue(),
    "2",
  );
  await dialog.getByRole("button", { name: L.back, exact: true }).click();
  assert.equal(
    await dialog.getByLabel(`${L.position} X`, { exact: true }).inputValue(),
    "6",
  );
  assert.equal(
    await dialog.getByLabel(L.fov, { exact: true }).inputValue(),
    "60",
  );
  await dialog.getByRole("button", { name: L.next, exact: true }).click();
  await dialog.getByRole("button", { name: L.next, exact: true }).click();
  await dialog.getByRole("button", { name: L.resample, exact: true }).click();
  const review = dialog.getByRole("region", { name: L.review, exact: true });
  assert.match(await review.textContent(), /6.00/);
  assert.match(await review.textContent(), /60.00/);
  assert.match(await review.textContent(), /45.00/);
  await review.getByRole("button", { name: L.replace, exact: true }).click();
  await dialog
    .getByRole("button", { name: L.composition, exact: true })
    .click();
  assert.equal(
    await dialog.getByLabel(`${L.position} X`, { exact: true }).inputValue(),
    "5",
  );
  assert.equal(
    await dialog.getByLabel(L.fov, { exact: true }).inputValue(),
    "45",
  );
  await dialog.getByLabel(L.pick, { exact: true }).selectOption("box");
  assert.equal(
    await dialog.getByLabel(`${L.lookAt} X`, { exact: true }).inputValue(),
    "2",
  );
  await dialog.getByLabel(L.time, { exact: true }).fill("3");
  assert.equal(
    await dialog.getByLabel(`${L.lookAt} X`, { exact: true }).inputValue(),
    "2",
    "object pick is a captured world point, not a live follow link",
  );
  await dialog.getByRole("button", { name: L.next, exact: true }).click();
  await dialog.getByRole("button", { name: L.next, exact: true }).click();
  await page.waitForFunction(
    () =>
      document.querySelector(
        '.cw-stage-move-editor img[data-move-view="camera"]',
      )?.naturalWidth > 0,
  );
  const first = await dialog
    .locator('img[data-move-view="camera"]')
    .getAttribute("src");
  await dialog.getByLabel(L.time, { exact: true }).fill("4");
  await page.waitForFunction(
    (value) =>
      document
        .querySelector('.cw-stage-move-editor img[data-move-view="camera"]')
        ?.getAttribute("src") !== value,
    first,
  );
  for (const view of ["scene", "camera"]) {
    assert.ok(
      await dialog
        .locator(`img[data-move-view="${view}"]`)
        .evaluate((image) => image.naturalWidth > 0),
    );
  }
  const aspect = await dialog
    .locator('img[data-move-view="camera"]')
    .evaluate((image) => image.naturalWidth / image.naturalHeight);
  assert.ok(
    Math.abs(aspect - 4 / 3) < 0.01,
    "target camera output aspect is used",
  );
  await dialog.getByLabel(L.time, { exact: true }).fill("2");
  const priorAt = Number(await dialog.locator("output").textContent());
  await dialog.getByRole("button", { name: L.play, exact: true }).focus();
  await page.keyboard.press("Space");
  await page.waitForFunction(
    (time) =>
      Number(
        document.querySelector(".cw-stage-move-editor output")?.textContent,
      ) >
      time + 0.1,
    priorAt,
  );
  await dialog.getByRole("button", { name: L.pause, exact: true }).click();
  assert.equal(
    await playhead.inputValue(),
    mainAt,
    "preview clock never moves main playhead",
  );
  assert.deepEqual(
    doc(await state()),
    doc(before),
    "parameter scrubbing does not persist",
  );
  await dialog.getByRole("button", { name: L.cancel, exact: true }).click();
  assert.deepEqual(doc(await state()), doc(before));
  await assertContext();
  assert.equal(
    await undo.isDisabled(),
    undoBefore,
    "cancel creates no local undo entry",
  );
  assert.equal(await playhead.inputValue(), mainAt);
  assert.ok(
    await page
      .getByRole("button", { name: L.push, exact: true })
      .evaluate((button) => button === document.activeElement),
  );
  // Escape and explicit close have the same no-write contract.
  for (const close of ["escape", "close"]) {
    await page.getByRole("button", { name: L.push, exact: true }).click();
    await dialog.getByLabel(`${L.position} X`, { exact: true }).fill("8");
    if (close === "escape") await page.keyboard.press("Escape");
    else
      await dialog.getByRole("button", { name: L.close, exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(doc(await state()), doc(before));
    assert.equal(await undo.isDisabled(), undoBefore);
    await assertContext();
  }
  // Initialization samples the destination lens at the intended absolute time,
  // and does not offer a control that would overwrite existing lens animation.
  await page.getByLabel(L.target, { exact: true }).selectOption("camera-2");
  await page.getByRole("button", { name: L.push, exact: true }).click();
  assert.equal(
    await dialog.getByLabel(L.fov, { exact: true }).inputValue(),
    "50",
  );
  assert.ok(await dialog.getByLabel(L.fov, { exact: true }).isDisabled());
  await dialog.getByRole("button", { name: L.cancel, exact: true }).click();
  await page.getByLabel(L.target, { exact: true }).selectOption("camera-1");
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
  await dialog.getByLabel(`${L.position} Z`, { exact: true }).fill("8");
  await dialog.getByLabel(L.fov, { exact: true }).fill("55");
  await dialog.getByRole("button", { name: L.next, exact: true }).click();
  await dialog.getByLabel(L.distance, { exact: true }).fill("2");
  await dialog.getByRole("button", { name: L.next, exact: true }).click();
  // Beyond the movement endpoint the camera is stationary. Changes in BOTH
  // images here are actual scene/character animation, not camera movement.
  await dialog.getByLabel(L.time, { exact: true }).fill("3.25");
  const heldImages = await dialog
    .locator("img")
    .evaluateAll((images) => images.map((image) => image.src));
  await dialog.getByLabel(L.time, { exact: true }).fill("3.75");
  await page.waitForFunction(
    (previous) =>
      [...document.querySelectorAll(".cw-stage-move-editor img")].every(
        (image, index) => image.src !== previous[index],
      ),
    heldImages,
  );
  const laterImages = await dialog
    .locator("img")
    .evaluateAll((images) => images.map((image) => image.src));
  await dialog.getByLabel(L.time, { exact: true }).fill("3.25");
  await page.waitForFunction(
    (previous) =>
      [...document.querySelectorAll(".cw-stage-move-editor img")].every(
        (image, index) => image.src === previous[index],
      ),
    heldImages,
  );
  assert.notDeepEqual(heldImages, laterImages);
  assert.equal(await playhead.inputValue(), mainAt);
  await page.screenshot({ path: `${out}/preview.png` });
  for (const view of ["scene", "camera"]) {
    const source = await dialog
      .locator(`img[data-move-view="${view}"]`)
      .getAttribute("src");
    writeFileSync(
      `${out}/${view}.png`,
      Buffer.from(source.split(",")[1], "base64"),
    );
  }
  let releaseApply;
  let reachedApply;
  const applyGate = new Promise((resolve) => {
    releaseApply = resolve;
  });
  const applyReached = new Promise((resolve) => {
    reachedApply = resolve;
  });
  let heldApply = false;
  await page.route("**/commands", async (route) => {
    const body = route.request().postDataJSON();
    if (!heldApply && JSON.stringify(body).includes("director.apply")) {
      heldApply = true;
      reachedApply();
      await applyGate;
    }
    await route.continue();
  });
  await dialog.getByRole("button", { name: L.apply, exact: true }).click();
  let applyTimeout;
  await Promise.race([
    applyReached,
    new Promise((_, reject) => {
      applyTimeout = setTimeout(
        () => reject(new Error("Apply request was not observed")),
        20000,
      );
    }),
  ]);
  clearTimeout(applyTimeout);
  const newerFocus = page.getByLabel(L.preview, { exact: true }).first();
  await newerFocus.focus();
  releaseApply();
  await dialog.waitFor({ state: "detached" });
  await page.unroute("**/commands");
  assert.ok(
    await newerFocus.evaluate((control) => control === document.activeElement),
    "completion respects newer focus",
  );
  let saved = doc(
    await until((s) => doc(s).data.cameras[0].moveClips?.length === 1),
  );
  const clip = saved.data.cameras[0].moveClips[0];
  assert.equal(saved.data.cameras[1].moveClips?.length ?? 0, 0);
  assert.equal(saved.data.cameras.length, 2);
  assert.equal(saved.data.shots.length, 0);
  assert.equal(clip.parameters.distance, 2);
  assert.equal(clip.startingPose.position.z, 8);
  assert.equal(clip.startingPose.fov, 55);
  assert.equal(saved.data.cameras[0].pose.position.z, 8);
  assert.equal(saved.data.cameras[0].pose.fov, 55);
  assert.equal(
    saved.revision,
    doc(before).revision + 1,
    "one Apply is one logical document mutation",
  );
  await page.getByRole("button", { name: L.dynamic, exact: true }).click();
  const interval = page.locator(`[data-camera-move-id="${clip.id}"]`);
  await interval.waitFor();
  await interval.click();
  await dialog.getByRole("button", { name: L.next, exact: true }).click();
  await dialog.getByLabel(L.distance, { exact: true }).fill("3");
  await dialog.getByRole("button", { name: L.next, exact: true }).click();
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
  await dialog.getByRole("button", { name: L.next, exact: true }).click();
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
