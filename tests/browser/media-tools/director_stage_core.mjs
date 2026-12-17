import { observeStageRender, makeGlb, makePng } from "./director_stage_fixture.mjs";
import assert from "node:assert/strict";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright-core"
);
const base = process.env.CREATION_WEB_URL ?? "http://127.0.0.1:5179";
const messages = {
  "en-US": {
    add: "Add Director Stage",
    preset: "Environment preset",
    light: "Key light",
    intensity: "Key light intensity",
    assetRole: "Imported asset role",
    background: "Background image",
    apply: "Apply edits",
    close: "Close editor",
    camera: "Camera name",
    person: "+ Person",
    duration: "Stage duration",
    render: "Render preview MP4",
    publish: "Add preview video to canvas",
    published: "Added to canvas",
    saved: "Saved on this device",
    open: "Open Director Stage",
  },
  "zh-CN": {
    add: "添加导演台",
    preset: "环境预设",
    light: "主光",
    intensity: "主光强度",
    assetRole: "导入素材角色",
    background: "背景图片",
    apply: "应用编辑",
    close: "关闭编辑器",
    camera: "机位名称",
    person: "+ 人物",
    duration: "舞台总时长",
    render: "合成预演 MP4",
    publish: "将预演视频加入画布",
    published: "已加入画布",
    saved: "已保存到本机",
    open: "打开导演台",
  },
};

const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_PATH
    ? { executablePath: process.env.CHROMIUM_PATH }
    : {}),
  args: ["--no-sandbox", "--enable-unsafe-swiftshader"],
});
try {
  for (const locale of ["en-US", "zh-CN"]) {
    const m = messages[locale];
    const context = await browser.newContext({ locale });
    const page = await context.newPage();
    page.on("pageerror", (error) => console.log(error.message));
    page.setDefaultTimeout(30000);
    await page.addInitScript((value) => {
      localStorage.setItem("opendirector.modelSetup.v1", "dismissed");
      localStorage.setItem("opendirector.locale.v1", value);
    }, locale);
    const headers = { "X-OpenDirector-Request": "1" };
    const get = async (url) => {
      const response = await page.request.get(base + url, { headers });
      assert.ok(response.ok(), await response.text());
      return response.json();
    };
    assert.equal((await get("/api/creation-test-health")).isolated, true);
    const projectId = crypto.randomUUID();
    const api = `/api/creation/projects/${projectId}`;
    const create = await page.request.post(base + api + "/commands", {
      headers,
      data: {
        type: "project.create",
        projectId,
        commandId: crypto.randomUUID(),
        payload: { name: `Stage core ${locale} ${projectId.slice(0, 8)}` },
      },
    });
    assert.ok(create.ok(), await create.text());
    const url = base + `/ai-tool/ai-canvas/${projectId}`;
    const button = (name) => page.getByRole("button", { name, exact: true });
    const saved = () => page.getByText(m.saved, { exact: true }).waitFor();
    const open = async (id) => {
      await page.locator(`.react-flow__node[data-id="${id}"]`).click();
      await button(m.open).click();
      await button(m.apply).waitFor();
    };
    await page.goto(url);
    await saved();
    await button(m.add).click();
    await button(m.apply).waitFor();
    const consoleRoot = page.locator(".cw-stage-console");
    const bounds = await consoleRoot.boundingBox();
    assert.equal(bounds.width, page.viewportSize().width);
    assert.equal(bounds.height, page.viewportSize().height);
    const panel = (name) => consoleRoot.locator(".cw-stage-" + name).boundingBox();
    const [left, scene, right, bottom, top] = await Promise.all(
      ["left", "scene", "right", "bottom", "topbar"].map(panel),
    );
    assert.ok(left.x + left.width <= scene.x + 1 && scene.x + scene.width <= right.x + 1);
    assert.ok(top.y + top.height <= scene.y && scene.y + scene.height <= bottom.y + 1);
    assert.ok(scene.width > bounds.width / 2 && scene.height > bounds.height / 2);
    await button(m.person).click();
    const position = page
      .locator(".cw-stage-inspector .cw-stage-vector")
      .first()
      .getByRole("spinbutton")
      .first();
    await position.fill("1.25");
    await position.press("Tab");
    await page.getByLabel(m.camera, { exact: true }).fill("Acceptance camera");
    await page.getByLabel(m.duration, { exact: true }).fill("0.5");
    const field = (label) => page.getByLabel(label, { exact: true });
    await field(m.assetRole).selectOption("scene");
    await page.locator('input[accept*=".glb"]').setInputFiles({
      name: "StageProp.glb", mimeType: "model/gltf-binary", buffer: makeGlb(),
    });
    await button("StageProp").waitFor();
    await field(m.preset).selectOption("moonlit");
    await button(m.light).click();
    await field(m.intensity).fill("4.2");
    await field(m.intensity).press("Tab");
    await page.locator('.cw-stage-objects input[accept="image/*"]').setInputFiles({
      name: "Sky.png", mimeType: "image/png", buffer: makePng(64, 32, [20, 120, 210]),
    });
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".cw-stage-objects select")].some(
        (select) => select.selectedOptions[0]?.textContent === "Sky.png",
      ),
    );
    await button(m.apply).click();
    await button(m.apply).waitFor({ state: "detached" });
    const edited = await get(api);
    const item = edited.canvasItems.find((entry) => entry.kind === "external");
    assert.ok(item);
    const stage = edited.editorDocuments.find(
      (entry) => entry.id === item.binding.objectRef.id,
    );
    assert.equal(stage.data.objects.length, 2);
    const model = stage.data.objects[1];
    assert.equal(model.role, "scene");
    assert.equal(model.format, "glb");
    assert.equal(model.source, undefined);
    const pinned = (ref) => edited.assets.find((asset) => asset.id === ref.assetId);
    assert.equal(pinned(model.asset).metadata.selfContained, true);
    assert.equal(pinned(model.thumbnailAsset).kind, "image");
    assert.equal(stage.data.environment.preset, "moonlit");
    assert.equal(pinned(stage.data.environment.backgroundAsset).name, "Sky.png");
    assert.equal(stage.data.lights.find((light) => light.id === "key").intensity, 4.2);
    assert.equal(stage.data.objects[0].position.x, 1.25);
    assert.equal(stage.data.cameras[0].name, "Acceptance camera");
    assert.equal(stage.data.duration, 0.5);
    await open(item.id);
    const busy = await observeStageRender(page);
    await button(m.render).click();
    assert.equal(await busy.evaluate((state) => state.result), true);
    await button(m.publish).click();
    await button(m.published).waitFor();
    const published = await get(api);
    const output = published.assets.find(
      (asset) =>
        asset.provenance.sourceItemId === item.id && asset.kind === "video",
    );
    assert.ok(output);
    assert.equal(output.provenance.source, "rendered");
    assert.ok(Math.abs(output.metadata.durationSeconds - 0.5) < 0.15);
    const frozen = published.editorDocuments.find(
      (entry) => entry.id === output.provenance.editorDocumentId,
    );
    assert.deepEqual(frozen.data, stage.data);
    const video = published.canvasItems.find((entry) => entry.kind === "video");
    assert.equal(video.binding.objectRef.assetId, output.id);
    await page.reload();
    await saved();
    const after = await get(api);
    assert.deepEqual(
      after.assets.find((asset) => asset.id === output.id),
      output,
    );
    await page.evaluate(async (assetUrl) => {
      const response = await fetch(assetUrl, {
        headers: { "X-OpenDirector-Request": "1" },
      });
      if (!response.ok) throw new Error(`Preview download failed: ${response.status}`);
      const probe = document.createElement("video");
      probe.muted = true;
      const src = URL.createObjectURL(await response.blob());
      try {
        probe.src = src;
        await probe.play();
        if (!probe.videoWidth || !probe.videoHeight)
          throw new Error("Preview video has no decoded dimensions");
      } finally {
        probe.pause();
        URL.revokeObjectURL(src);
      }
    }, `${api}/assets/${output.id}/content`);
    await open(item.id);
    assert.equal(
      await page.getByLabel(m.camera, { exact: true }).inputValue(),
      "Acceptance camera",
    );
    assert.equal(await position.inputValue(), "1.25");
    await button("StageProp").waitFor();
    assert.equal(await field(m.background).inputValue(), stage.data.environment.backgroundAsset.assetId);
    await button(m.light).click();
    assert.equal(await field(m.intensity).inputValue(), "4.2");
    await context.close();
    console.log(
      `PASS Director Stage core (${locale}): save, publish playable MP4, reload, reopen`,
    );
  }
} finally {
  await browser.close();
}
