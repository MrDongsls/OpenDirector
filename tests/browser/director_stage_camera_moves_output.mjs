/** Production-only camera movement journey, decoded MP4 landmarks and raw latency.
 * No in-page source imports, paid providers or background renderer. */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import * as THREE from "three";
import { makePanelGlb, probeMp4 } from "./director_stage_fixture.mjs";
import {
  parseLocalStageValue,
  sampleStageCamera,
  sampleStageCameraUp,
} from "../../src/canvas/stageDocument.ts";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright-core"
);
const locale = process.env.DIRECTOR_STAGE_LOCALE ?? "en-US";
const zh = locale === "zh-CN";
const L = zh
  ? {
      open: "进入导演台",
      cameras: "机位",
      dynamic: "动态",
      spiral: "螺旋上升",
      dialog: "相机运镜",
      next: "下一步",
      cancel: "取消",
      apply: "应用运镜",
      edits: "应用编辑",
      path: "运动路径",
      composition: "起始构图",
      timing: "时间与预览",
      duration: "时长（秒）",
      start: "开始（秒）",
      time: "预览时间（秒）",
      convert: "将已保存运镜转换为关键帧",
      render: "合成预演 MP4",
      exportDialog: "导出视频",
      source: "机位来源",
      fps: "帧率",
      export: "导出",
      download: "下载预演 MP4",
      publish: "将预演视频加入画布",
      saved: "已保存到本机",
    }
  : {
      open: "Open director stage",
      cameras: "Cameras",
      dynamic: "Dynamic",
      spiral: "Spiral rise",
      dialog: "Camera movement",
      next: "Next",
      cancel: "Cancel",
      apply: "Apply movement",
      edits: "Apply edits",
      path: "Movement path",
      composition: "Starting composition",
      timing: "Timing and preview",
      duration: "Duration (s)",
      start: "Start (s)",
      time: "Preview time (s)",
      convert: "Convert saved movement to keyframes",
      render: "Render preview MP4",
      exportDialog: "Export video",
      source: "Camera source",
      fps: "Frame rate",
      export: "Export",
      download: "Download preview MP4",
      publish: "Add preview video to canvas",
      saved: "Saved on this device",
    };
const api = process.env.CREATION_API_URL ?? "http://127.0.0.1:8065";
const base = process.env.CREATION_WEB_URL ?? "http://127.0.0.1:5265";
const out =
  process.env.CREATION_SCREENSHOTS ??
  `/tmp/opendirector-camera15-output-${locale}`;
mkdirSync(out, { recursive: true });
const pid = crypto.randomUUID(),
  did = crypto.randomUUID(),
  item = crypto.randomUUID(),
  setup = crypto.randomUUID();
const headers = {
  "X-OpenDirector-Request": "1",
  "Content-Type": "application/json",
  "Accept-Language": locale,
};
async function call(path, body, session = setup) {
  const r = await fetch(api + path, {
    headers: {
      ...headers,
      ...(session ? { "X-OpenDirector-Session": session } : {}),
    },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
  assert.ok(r.ok, await r.clone().text());
  return r.json();
}
async function send(type, payload, session = setup, expectedVersions = []) {
  const r = await call(
    `/api/creation/projects/${pid}/commands`,
    {
      projectId: pid,
      commandId: crypto.randomUUID(),
      type,
      payload,
      expectedVersions,
    },
    session,
  );
  assert.equal(r.status, "applied", JSON.stringify(r));
  return r;
}
const state = () => call(`/api/creation/projects/${pid}`, null, null),
  doc = (s) => s.editorDocuments.find((d) => d.id === did);
const v = (x, y, z) => ({ x, y, z }),
  pose = { position: v(0, 2, 10), target: v(0, 2, 0), fov: 45, roll: 0 };
const recipe = (id, presetId, parameters) => ({
  id,
  name: id,
  presetId,
  algorithmVersion: 1,
  start: 0,
  duration: 2.4,
  startingPose: structuredClone(pose),
  parameters,
  easing: { kind: "linear" },
});
const dolly = recipe("dolly", "dolly-zoom", {
    distance: 3,
    anchor: v(0, 2, 0),
  }),
  roll = recipe("roll", "roll", { angle: 70, baselineUp: v(0, 1, 0) });
const rig = (id, moves = []) => ({
  id,
  name: id,
  aspectRatio: "16:9",
  pose: structuredClone(pose),
  keyframes: [],
  moveClips: moves,
});
const object = (id, kind, color, position, scale) => ({
  id,
  name: id,
  kind,
  color,
  position,
  scale,
  rotation: v(0, 0, 0),
  visible: true,
  locked: false,
  opacity: 1,
  keyframes: [],
  motionClips: [],
});
assert.equal(
  (await call("/api/creation-test-health", null, null)).isolated,
  true,
);
await send(
  "project.create",
  { name: `Camera delivery ${locale} ${pid.slice(0, 8)}` },
  null,
);
await call(`/api/creation/projects/${pid}/open`, {});
const handle = crypto.randomUUID();
const upload = await fetch(
  `${api}/api/creation/projects/${pid}/uploads/${handle}`,
  {
    method: "PUT",
    headers: {
      ...headers,
      "X-OpenDirector-Session": setup,
      "Content-Type": "application/octet-stream",
      "X-Asset-Name": "registered-stage.glb",
      "X-Asset-Kind": "file",
    },
    body: makePanelGlb(1, [0.6, 0.15, 0.6]),
  },
);
assert.ok(upload.ok, await upload.text());
await send("asset.import", {
  uploadHandle: handle,
  name: "registered-stage.glb",
  expectedKind: "file",
});
const model = (await state()).assets.find(
  (a) => a.name === "registered-stage.glb",
);
const imported = {
  ...object("Registered model", "gltf", "#888888", v(3, 1, -2), v(1, 1, 1)),
  asset: {
    assetId: model.id,
    revision: model.revision,
    fingerprint: model.fingerprint,
    kind: model.kind,
  },
  role: "scene",
  format: "glb",
  animationNames: [],
  hasAnimation: false,
};
const performer = {
  ...object("Moving performer", "person", "#eac080", v(-0.8, 0, 0), v(1, 1, 1)),
  motionClips: [
    {
      id: "wave",
      start: 0,
      duration: 2.4,
      motion: { preset: "wave", amount: 1, speed: 1 },
    },
  ],
};
const mover = {
  ...object(
    "Moving blue sphere",
    "sphere",
    "#0000ff",
    v(0, 3, -2),
    v(0.3, 0.3, 0.3),
  ),
  keyframes: [0, 2.4].map((t) => ({
    id: `moving-${t}`,
    time: t,
    value: {
      position: v(t / 2.4 - 0.5, 3, -2),
      scale: v(0.3, 0.3, 0.3),
      rotation: v(0, 0, 0),
    },
  })),
};
await send("creation.batch", {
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
            grid: false,
            duration: 2.4,
            fps: 25,
            aspectRatio: "16:9",
            activeCameraId: "spiral",
            cameraSource: "camera",
            cameras: [
              rig("spiral"),
              rig("dolly", [dolly]),
              rig("roll", [roll]),
            ],
            shots: [
              { id: "arc-cut", cameraId: "spiral", start: 0, duration: 0.8 },
              { id: "dolly-cut", cameraId: "dolly", start: 0.8, duration: 0.8 },
              { id: "roll-cut", cameraId: "roll", start: 1.6, duration: 0.8 },
            ],
            objects: [
              performer,
              mover,
              object(
                "red",
                "sphere",
                "#ff0000",
                v(-2, 2, 0),
                v(0.35, 0.35, 0.35),
              ),
              object(
                "green",
                "sphere",
                "#00ff00",
                v(2, 2, 0),
                v(0.35, 0.35, 0.35),
              ),
              imported,
            ],
          },
        },
      },
    },
    {
      type: "canvas.show",
      payload: {
        item: {
          id: item,
          projectId: pid,
          kind: "external",
          title: "Camera output",
          binding: { role: "editor", objectRef: { id: did, kind: "director" } },
        },
      },
    },
  ],
});
await fetch(`${api}/api/creation/sessions/${setup}`, {
  method: "DELETE",
  headers,
});
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({
  locale,
  viewport: { width: 1700, height: 1100 },
  deviceScaleFactor: 1,
});
page.setDefaultTimeout(20000);
const errors = [],
  requests = [],
  samples = [];
let session;
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  session = r.headers()["x-opendirector-session"] ?? session;
  if (/^\/(src|tests)\//.test(new URL(r.url()).pathname))
    requests.push(r.url());
});
await page.addInitScript((locale) => {
  localStorage.setItem("opendirector.modelSetup.v1", "dismissed");
  localStorage.setItem("opendirector.locale.v1", locale);
  const original = VideoEncoder.isConfigSupported.bind(VideoEncoder);
  VideoEncoder.isConfigSupported = async (config) => {
    if (window.__holdCameraRender) {
      window.__cameraRenderGate = true;
      await new Promise((resolve) => (window.__releaseCameraRender = resolve));
      window.__holdCameraRender = false;
    }
    return original(config);
  };
}, locale);
const dialog = page.getByRole("dialog", { name: L.dialog, exact: true });
async function until(predicate) {
  for (let i = 0; i < 200; i++) {
    const s = await state();
    if (predicate(s)) return s;
    await page.waitForTimeout(50);
  }
  throw Error("Stored state did not settle");
}
async function open() {
  await page.getByRole("button", { name: L.open, exact: true }).click();
  await page.getByRole("tab", { name: L.cameras, exact: true }).click();
  await page.getByRole("button", { name: L.dynamic, exact: true }).click();
}
async function agent(type, payload) {
  const current = doc(await state());
  const r = await call(
    "/api/creation-test-agent-storyboard",
    {
      projectId: pid,
      tool: "execute_command",
      input: {
        type,
        payload,
        expectedVersions: [
          {
            objectType: "editor_document",
            id: did,
            revision: current.revision,
          },
        ],
      },
    },
    session,
  );
  assert.equal(r.status, "applied", JSON.stringify(r));
  return r;
}
async function apply() {
  await page.getByRole("button", { name: L.edits, exact: true }).click();
  await page.locator(".cw-stage-console").waitFor({ state: "detached" });
}
// Start at trusted browser pointer/input event; second rAF observes its painted
// state. Readiness also waits for both current dual-preview PNGs to decode.
async function measure(action, kind, { changed = false } = {}) {
  await page.evaluate(
    ({ kind, changed }) => {
      const images = () => [
        ...document.querySelectorAll(".cw-stage-move-previews img"),
      ];
      const old = images()
        .map((i) => i.src)
        .join();
      window.__latency = null;
      const start = (event) => {
        if (!event.isTrusted) return;
        removeEventListener(
          kind === "numeric" ? "input" : "pointerdown",
          start,
          true,
        );
        const began = performance.now();
        let feedback;
        const tick = () => {
          requestAnimationFrame(() => {
            const now = performance.now();
            const dialog = document.querySelector(
              '[role="dialog"].cw-stage-move-editor',
            );
            const imgs = dialog ? [...dialog.querySelectorAll("img")] : [];
            const control = dialog?.querySelector("input[type=range]");
            const valuePainted =
              kind === "open" ||
              Number(dialog?.querySelector("output")?.textContent) ===
                Number(control?.value);
            if (dialog && valuePainted) feedback ??= now;
            if (
              dialog &&
              feedback !== undefined &&
              dialog
                .querySelector(".cw-stage-move-previews")
                ?.getAttribute("aria-busy") !== "true" &&
              imgs.length >= 2 &&
              imgs.every((i) => i.complete && i.naturalWidth > 0) &&
              (!changed || imgs.map((i) => i.src).join() !== old) &&
              (!dialog
                .querySelector(".cw-stage-move-previews")
                ?.hasAttribute("data-preview-time") ||
                Number(
                  dialog.querySelector(".cw-stage-move-previews").dataset
                    .previewTime,
                ) === Number(control.value))
            ) {
              window.__latency = {
                feedbackMs: feedback - began,
                readyMs: now - began,
              };
            } else tick();
          });
        };
        requestAnimationFrame(tick);
      };
      addEventListener(
        kind === "numeric" ? "input" : "pointerdown",
        start,
        true,
      );
    },
    { kind, changed },
  );
  await action();
  await page.waitForFunction(() => window.__latency);
  const s = await page.evaluate(() => window.__latency);
  samples.push({ kind, ...s });
  return s;
}
function project(stage, cameraId, at, point) {
  const p = sampleStageCamera(stage, cameraId, at),
    up = sampleStageCameraUp(stage, cameraId, at);
  const camera = new THREE.PerspectiveCamera(p.fov, 16 / 9, 0.05, 1000);
  camera.position.set(p.position.x, p.position.y, p.position.z);
  camera.up.set(up.x, up.y, up.z).normalize();
  camera.lookAt(p.target.x, p.target.y, p.target.z);
  camera.rotateZ(p.roll ?? 0);
  camera.updateMatrixWorld();
  const s = new THREE.Vector3(point.x, point.y, point.z).project(camera);
  return { x: (s.x + 1) * 160, y: (1 - s.y) * 90 };
}
function decoded(path, stage, source) {
  const probe = probeMp4(path);
  assert.ok(Math.abs(probe.duration - 2.4) < 0.00002);
  assert.equal(probe.stream.r_frame_rate, "25/1");
  assert.equal(Number(probe.stream.nb_read_frames), 60);
  const rgb = execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      path,
      "-vf",
      "scale=320:180",
      "-fps_mode",
      "passthrough",
      "-pix_fmt",
      "rgb24",
      "-f",
      "rawvideo",
      "-",
    ],
    { maxBuffer: 20 * 1024 * 1024 },
  );
  const observations = [];
  for (const frame of [0, 5, 10, 19, 20, 25, 30, 39, 40, 45, 50, 59]) {
    const at = frame / 25,
      cameraId =
        source === "storyboard"
          ? at < 0.8
            ? "spiral"
            : at < 1.6
              ? "dolly"
              : "roll"
          : "spiral";
    const pixels = rgb.subarray(
      frame * 320 * 180 * 3,
      (frame + 1) * 320 * 180 * 3,
    );
    for (const [color, point, channel] of [
      ["red", v(-2, 2.21, 0), 0],
      ["green", v(2, 2.21, 0), 1],
      ["blue", v(at / 2.4 - 0.5, 3.18, -2), 2],
      ["registered-magenta-model", v(3, 1, -2), 3],
    ]) {
      // The imported flat panel intentionally becomes edge-on during the
      // orbit. Its front-facing first frame proves registered model pixels;
      // the three spherical landmarks remain observable at every timestamp.
      if (channel === 3 && frame !== 0) continue;
      let x = 0,
        y = 0,
        count = 0;
      for (let i = 0; i < pixels.length; i += 3) {
        if (
          channel === 3
            ? pixels[i] > 65 &&
              pixels[i + 2] > 65 &&
              Math.min(pixels[i], pixels[i + 2]) > pixels[i + 1] * 1.6
            : pixels[i + channel] > 65 &&
              pixels[i + channel] > pixels[i + ((channel + 1) % 3)] * 2 &&
              pixels[i + channel] > pixels[i + ((channel + 2) % 3)] * 2
        ) {
          x += (i / 3) % 320;
          y += Math.floor(i / 3 / 320);
          count++;
        }
      }
      assert.ok(count > 3, `${source} ${at} ${color} marker visible`);
      const actual = { x: x / count, y: y / count },
        expected = project(stage, cameraId, at, point),
        error = Math.hypot(actual.x - expected.x, actual.y - expected.y);
      observations.push({
        frame,
        at,
        cameraId,
        color,
        count,
        actual,
        expected,
        error,
      });
      assert.ok(
        error < 3,
        `${source} frame${frame} ${color} displacement${error}`,
      );
    }
  }
  return { probe, observations };
}
try {
  await page.goto(`${base}/ai-tool/ai-canvas/${pid}?creation=unified`);
  await page.getByText(L.saved, { exact: true }).waitFor();
  await page.locator(`.react-flow__node[data-id="${item}"]`).click();
  await open();
  await page
    .locator(".cw-stage-camera-tree-row")
    .getByRole("button", { name: "spiral", exact: true })
    .click();
  const before = doc(await state());
  for (let i = 0; i < 12; i++) {
    await measure(
      () => page.getByRole("button", { name: L.spiral, exact: true }).click(),
      "open",
    );
    await dialog.getByRole("button", { name: L.cancel, exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(
      await page
        .getByRole("button", { name: L.spiral, exact: true })
        .evaluate((e) => e === document.activeElement),
      true,
    );
  }
  assert.deepEqual(
    doc(await state()),
    before,
    "cancelled wizards save no content",
  );
  await page.getByRole("button", { name: L.spiral, exact: true }).click();
  await dialog.getByRole("button", { name: L.next, exact: true }).click();
  await dialog.getByRole("button", { name: L.next, exact: true }).click();
  const duration = dialog.getByLabel(L.duration, { exact: true });
  await duration.fill("2.4");
  await duration.press("Tab");
  for (let i = 0; i < 12; i++) {
    await measure(
      async () => {
        const control = dialog.getByLabel(L.time, { exact: true });
        await control.focus();
        await control.press(i % 2 ? "ArrowLeft" : "ArrowRight");
      },
      "numeric",
      { changed: true },
    );
    assert.equal(
      await dialog
        .getByLabel(L.time, { exact: true })
        .evaluate((e) => e === document.activeElement),
      true,
    );
  }

  const slider = dialog.getByLabel(L.time, { exact: true });
  const sliderBox = await slider.boundingBox();
  assert.ok(sliderBox);
  for (let i = 0; i < 12; i++) {
    await measure(
      () =>
        page.mouse.click(
          sliderBox.x + sliderBox.width * (i % 2 ? 0.7 : 0.3),
          sliderBox.y + sliderBox.height / 2,
        ),
      "pointer",
      { changed: true },
    );
  }
  await page.screenshot({ path: `${out}/wizard.png` });
  const metric = (kind) => {
    const raw = samples.filter((s) => s.kind === kind).slice(2),
      sorted = (key) => raw.map((s) => s[key]).sort((a, b) => a - b),
      p = (key, q) => sorted(key)[Math.ceil(raw.length * q) - 1];
    return {
      raw,
      feedbackP90: p("feedbackMs", 0.9),
      readyMedian: p("readyMs", 0.5),
      readyP90: p("readyMs", 0.9),
    };
  };
  const performanceEvidence = {
    locale,
    viewport: page.viewportSize(),
    dpr: 1,
    browser: browser.version(),
    samples,
    open: metric("open"),
    numeric: metric("numeric"),
    pointer: metric("pointer"),
  };
  writeFileSync(
    `${out}/performance.json`,
    JSON.stringify(performanceEvidence, null, 2),
  );
  if (process.env.DIRECTOR_STAGE_PERF_ONLY === "1") {
    console.log(JSON.stringify(performanceEvidence));
    process.exitCode = 0;
  } else {
    const invalid = await call(
      `/api/creation/projects/${pid}/commands`,
      {
        projectId: pid,
        commandId: crypto.randomUUID(),
        type: "director.cameraMove.retime",
        payload: {
          documentId: did,
          cameraId: "dolly",
          clipId: "dolly",
          edge: "right",
          time: 3,
        },
        expectedVersions: [
          {
            objectType: "editor_document",
            id: did,
            revision: doc(await state()).revision,
          },
        ],
      },
      session,
    );
    assert.equal(invalid.status, "rejected");
    assert.equal(invalid.issues[0].code, "camera_move_timing");
    assert.equal(/[\u3400-\u9fff]/.test(invalid.issues[0].message), zh);
    writeFileSync(
      `${out}/backend-error.json`,
      JSON.stringify(invalid, null, 2),
    );
    const preview = dialog.locator(".cw-stage-move-previews");
    const playback = [];
    await dialog
      .getByRole("button", {
        name: zh ? "播放预览" : "Play preview",
        exact: true,
      })
      .click();
    for (let i = 0; i < 2; i++) {
      const prior = Number(await preview.getAttribute("data-preview-time"));
      await page.waitForFunction(
        (prior) =>
          Number(
            document
              .querySelector(".cw-stage-move-previews")
              ?.getAttribute("data-preview-time"),
          ) >
          prior + 0.05,
        prior,
      );
      playback.push({
        at: Number(await preview.getAttribute("data-preview-time")),
        images: await preview
          .locator("img")
          .evaluateAll((imgs) => imgs.map((img) => img.src)),
      });
    }
    await dialog
      .getByRole("button", {
        name: zh ? "暂停预览" : "Pause preview",
        exact: true,
      })
      .click();
    assert.notDeepEqual(playback[1].images, playback[0].images);
    writeFileSync(`${out}/playback.json`, JSON.stringify(playback, null, 2));
    await dialog.getByRole("button", { name: L.apply, exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    await until((s) => doc(s).data.cameras[0].moveClips?.length === 1);
    await apply();
    const saved = doc(await state());
    assert.equal(saved.data.cameras[0].moveClips[0].duration, 2.4);
    await page.reload();
    await open();
    const clip = saved.data.cameras[0].moveClips[0];
    await page.locator(`[data-camera-move-id="${clip.id}"]`).click();
    await dialog.getByRole("button", { name: L.next, exact: true }).click();
    await dialog.getByRole("button", { name: L.next, exact: true }).click();
    await dialog.getByLabel(L.duration, { exact: true }).fill("2.2");
    await dialog.getByRole("button", { name: L.apply, exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    await until((s) => doc(s).data.cameras[0].moveClips[0].duration === 2.2);
    await apply();
    await open();
    // Reopen proves timing persisted. Restore full path length with shared Agent.
    const updated = doc(await state()).data.cameras[0].moveClips[0];
    await agent("director.cameraMove.retime", {
      documentId: did,
      cameraId: "spiral",
      clipId: updated.id,
      edge: "right",
      time: 2.4,
    });
    await page.reload();
    await open();
    const renders = [];
    for (const source of ["storyboard", "spiral"]) {
      let accepted = await state(),
        frozen = doc(accepted);
      let stage = parseLocalStageValue({
        format: "opendirector-local-stage",
        version: 2,
        ...frozen.data,
      });
      await page.evaluate(() => {
        window.__holdCameraRender = true;
        window.__cameraRenderGate = false;
      });
      await page.getByRole("button", { name: L.render, exact: true }).click();
      const exportDialog = page.getByRole("dialog", {
        name: L.exportDialog,
        exact: true,
      });
      await exportDialog.getByLabel(L.source).selectOption(source);
      await exportDialog.getByLabel(L.fps).selectOption("25");
      await exportDialog
        .getByRole("button", { name: L.export, exact: true })
        .click();
      await page.waitForFunction(() => window.__cameraRenderGate, {
        timeout: 30000,
      });
      accepted = await state();
      frozen = doc(accepted);
      stage = parseLocalStageValue({
        format: "opendirector-local-stage",
        version: 2,
        ...frozen.data,
      });
      const changed = structuredClone(frozen.data.cameras[0].moveClips[0]);
      changed.parameters.sweep = source === "storyboard" ? 120 : 90;
      changed.name = `Later ${source}`;
      await agent("director.cameraMove.put", {
        documentId: did,
        cameraId: "spiral",
        clip: changed,
      });
      await page.evaluate(() => window.__releaseCameraRender());
      const download = page.getByRole("button", {
        name: L.download,
        exact: true,
      });
      await download.waitFor({ timeout: 180000 });
      const pending = page.waitForEvent("download");
      await download.click();
      const path = `${out}/${source}.mp4`;
      await (await pending).saveAs(path);
      const motion = decoded(path, stage, source);
      await page.getByRole("button", { name: L.publish, exact: true }).click();
      const published = await until((s) =>
        s.assets.some(
          (a) =>
            a.provenance.directorRender?.acceptedProjectCursor ===
            accepted.eventCursor,
        ),
      );
      const asset = published.assets.find(
        (a) =>
          a.provenance.directorRender?.acceptedProjectCursor ===
          accepted.eventCursor,
      );
      const evidence = asset.provenance.directorRender;
      assert.equal(evidence.sourceEditorRevision, frozen.revision);
      const execution = published.editorDocuments.find(
        (d) => d.id === asset.provenance.editorDocumentId,
      );
      assert.deepEqual(execution.data, frozen.data);
      assert.notDeepEqual(
        doc(published).data.cameras[0].moveClips[0],
        frozen.data.cameras[0].moveClips[0],
      );
      renders.push({
        source,
        accepted,
        frozen,
        changed,
        evidence,
        asset,
        motion,
      });
      await page.screenshot({ path: `${out}/${source}-output.png` });
      await page.reload();
      await open();
    }
    // Finish the same project by converting the saved curved movement and
    // verifying its recipe disappears in favor of editable ordinary channels.
    const preconvert = doc(await state()),
      convertClip = preconvert.data.cameras[0].moveClips[0];
    await page.locator(`[data-camera-move-id="${convertClip.id}"]`).click();
    await dialog.getByRole("button", { name: L.convert, exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    const converted = doc(
      await until((s) => !doc(s).data.cameras[0].moveClips?.length),
    );
    assert.ok(converted.data.cameras[0].channels.position.length > 2);
    await apply();
    await page.reload();
    await open();
    assert.deepEqual(doc(await state()).data, converted.data);
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
    for (const m of [
      performanceEvidence.open,
      performanceEvidence.numeric,
      performanceEvidence.pointer,
    ]) {
      assert.ok(m.feedbackP90 <= 100, `feedback P90${m.feedbackP90}`);
      assert.ok(m.readyMedian <= 500, `readiness median${m.readyMedian}`);
      assert.ok(m.readyP90 <= 1000, `readiness P90${m.readyP90}`);
    }
    writeFileSync(
      `${out}/evidence.json`,
      JSON.stringify(
        {
          status: "passed",
          locale,
          projectId: pid,
          documentId: did,
          itemId: item,
          saved,
          preconvert,
          converted,
          renders,
          performanceEvidence,
          errors,
          sourceRequests: requests,
        },
        null,
        2,
      ),
    );
    console.log(
      JSON.stringify({
        status: "passed",
        locale,
        projectId: pid,
        performanceEvidence,
      }),
    );
  }
} catch (e) {
  writeFileSync(
    `${out}/failure.json`,
    JSON.stringify(
      { message: e.stack, errors, samples, requests, projectId: pid, session },
      null,
      2,
    ),
  );
  await page.screenshot({ path: `${out}/failure.png` }).catch(() => {});
  throw e;
} finally {
  await browser.close();
}
