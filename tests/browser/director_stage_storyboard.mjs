/** Ticket-02 Director Stage acceptance: the continuous Storyboard and the first add.
 *
 * Runs only against an isolated creation server with real project storage and model
 * stubs (no real model is called). One project is created through the isolated API.
 * It covers the camera chooser above `+`, the add through the shared
 * `director.storyboard.append` command, block selection, the playhead, undo and redo,
 * save and reopen, and the same inputs through the HTTP command endpoint.
 * DIRECTOR_STAGE_LOCALE reruns the flow in another UI language (default en-US). */
import assert from "node:assert/strict";
const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULE ?? "playwright-core"
);

const locale = process.env.DIRECTOR_STAGE_LOCALE ?? "en-US";
const L = {
  "en-US": {
    saved: "Saved on this device",
    addStage: "Add Director Stage",
    apply: "Apply edits",
    closeEditor: "Close editor",
    timeline: "Director Stage timeline tracks",
    previewMode: "Preview mode",
    dynamicPreview: "Dynamic",
    playhead: "Stage playhead",
    stageDuration: "Stage duration",
    cameraName: "Camera name",
    defaultCamera: "Camera 1",
    secondCamera: "Camera 2",
    renamedCamera: "Wide",
    camerasTab: "Cameras",
    addCamera: "Add camera",
    openStage: "Open Director Stage",
    undo: "Undo",
    redo: "Redo",
    storyboardAdd: "Add camera to Storyboard",
    storyboardChooser: "Choose a camera for the Storyboard",
    storyboardSearch: "Search cameras",
    storyboardSearchEmpty: "No camera matches this search.",
    storyboardAdding: "Adding a Storyboard block…",
    storyboardBlock: "Storyboard block {name} from {start} to {end} seconds",
    reasonExhausted:
      "No main-timeline time remains for another Storyboard block.",
    reasonLeadingGap:
      "The Storyboard must start at 0; the first block cannot begin later.",
    reasonInternalGap:
      "Storyboard blocks cannot leave gaps; start each block where the previous one ends.",
    revisionConflict:
      "This item changed since it was loaded. Reload it and try again.",
  },
  "zh-CN": {
    saved: "已保存到本机",
    addStage: "添加导演台",
    apply: "应用编辑",
    closeEditor: "关闭编辑器",
    timeline: "导演舞台时间线轨道",
    previewMode: "预演模式",
    dynamicPreview: "动态",
    playhead: "舞台播放位置",
    stageDuration: "舞台总时长",
    cameraName: "机位名称",
    defaultCamera: "摄像机 1",
    secondCamera: "摄像机 2",
    renamedCamera: "广角",
    camerasTab: "机位",
    addCamera: "添加机位",
    openStage: "打开导演台",
    undo: "撤销",
    redo: "重做",
    storyboardAdd: "向分镜添加机位",
    storyboardChooser: "选择要添加到分镜的机位",
    storyboardSearch: "搜索机位",
    storyboardSearchEmpty: "没有匹配的机位。",
    storyboardAdding: "正在添加分镜块…",
    storyboardBlock: "分镜块 {name}，{start} 秒到 {end} 秒",
    reasonExhausted: "主时间轴已没有可用时长，无法再添加分镜块。",
    reasonLeadingGap: "分镜必须从 0 秒开始，第一个分镜块之前不能留空。",
    reasonInternalGap: "分镜块之间不能留有空隙，请让每个分镜块从前一个分镜块结束的位置开始。",
    // The backend raises this conflict with an English sentence as its Chinese copy
    // (validate_command); the journey asserts what the page shows today.
    revisionConflict: "Object changed; reread before modifying",
  },
}[locale];
assert.ok(L, `Unsupported DIRECTOR_STAGE_LOCALE: ${locale}`);

const base = process.env.CREATION_WEB_URL ?? "http://127.0.0.1:5179";
const api = process.env.CREATION_API_URL ?? "http://127.0.0.1:8019";
const headers = {
  "X-OpenDirector-Request": "1",
  "Content-Type": "application/json",
};

/** Fill a catalog sentence's `{name}` placeholders. */
const text = (template, values) =>
  template.replace(/\{(\w+)\}/g, (_, key) => values[key]);

async function call(path, body) {
  const response = await fetch(api + path, {
    headers,
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  });
  assert.ok(
    response.ok,
    `${path}: ${response.status}: ${await response.clone().text()}`,
  );
  return response.json();
}

assert.equal((await call("/api/creation-test-health")).isolated, true);

const projectId = crypto.randomUUID();
await call(`/api/creation/projects/${projectId}/commands`, {
  commandId: crypto.randomUUID(),
  projectId,
  type: "project.create",
  payload: { name: `Director Stage storyboard ${projectId.slice(0, 8)}` },
});

const state = () => call(`/api/creation/projects/${projectId}`);

/** Send one command the way an external caller does; a rejection is a result, not a failure. */
async function send(type, payload, expectedVersions) {
  const response = await fetch(
    `${api}/api/creation/projects/${projectId}/commands`,
    {
      method: "POST",
      headers: {
        ...headers,
        ...(browserSession ? { "X-OpenDirector-Session": browserSession } : {}),
      },
      body: JSON.stringify({
        commandId: crypto.randomUUID(),
        projectId,
        type,
        payload,
        ...(expectedVersions ? { expectedVersions } : {}),
      }),
    },
  );
  assert.ok(
    response.ok,
    `${type}: ${response.status}: ${await response.clone().text()}`,
  );
  return response.json();
}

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
});
await page.addInitScript((value) => {
  localStorage.setItem("opendirector.modelSetup.v1", "dismissed");
  localStorage.setItem("opendirector.locale.v1", value);
}, locale);
page.setDefaultTimeout(20000);
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
/** The session the page holds the project with. A command sent while the page is
 * open must name that same session: a project is open in one session at a time. */
let browserSession;
page.on("request", (request) => {
  browserSession = request.headers()["x-opendirector-session"] ?? browserSession;
});

const until = async (predicate, label) => {
  const deadline = Date.now() + 20000;
  let snapshot;
  while (Date.now() < deadline) {
    snapshot = await state();
    if (predicate(snapshot)) return snapshot;
    await page.waitForTimeout(100);
  }
  const stored = snapshot.editorDocuments
    .filter((document) => document.kind === "director")
    .map((document) => storedBlocks(document));
  throw new Error(`Timeout: ${label}; stored Storyboards: ${JSON.stringify(stored)}`);
};

/** The Director Stage bound to one canvas item: the item and its stored document. */
const director = (snapshot, itemId) => {
  const item = snapshot.canvasItems.find(
    (candidate) =>
      candidate.id === itemId ||
      (itemId === undefined &&
        candidate.visible &&
        candidate.kind === "external"),
  );
  const document = item
    ? snapshot.editorDocuments.find(
        (candidate) => candidate.id === item.binding?.objectRef?.id,
      )
    : undefined;
  return { item, document };
};

/** (camera, start, duration) per block: what a reader of the stored Storyboard sees. */
const storedBlocks = (document) =>
  (document.data.shots ?? []).map((shot) => [
    shot.cameraId,
    shot.start,
    shot.duration,
  ]);
const storedIds = (document) => (document.data.shots ?? []).map((shot) => shot.id);
/** The version a command must name for a stored document. */
const version = (document) => ({
  objectType: "editor_document",
  id: document.id,
  revision: document.revision,
});
/** A stored document as a command payload: the same content without output-only fields. */
const payloadOf = (document) => {
  const { schemaVersion, ...payload } = structuredClone(document);
  return payload;
};

try {
  await page.goto(`${base}/ai-tool/ai-canvas/${projectId}?creation=unified`);
  await page.getByText(L.saved, { exact: true }).waitFor();

  const addStage = page.getByRole("button", { name: L.addStage, exact: true });
  await addStage.waitFor();
  await addStage.click();
  const apply = page.getByRole("button", { name: L.apply, exact: true });
  await apply.waitFor();
  const created = director(
    await until(
      (snapshot) => director(snapshot).document?.kind === "director",
      "created Director Stage",
    ),
  );
  const itemId = created.item.id;
  const documentId = created.document.id;
  assert.deepEqual(
    created.document.data.shots ?? [],
    [],
    "a new stage has an empty Storyboard",
  );
  const [firstCamera, ...rest] = created.document.data.cameras;
  assert.equal(rest.length, 0, "a new stage holds exactly the default camera");
  assert.equal(firstCamera.name, L.defaultCamera);

  // A second camera exists through the ordinary editor; applying it makes the
  // persisted active camera the second one, so a later block click on the first
  // camera can be told apart from a write of the active camera.
  await page.getByRole("tab", { name: L.camerasTab, exact: true }).click();
  await page.getByRole("button", { name: L.addCamera, exact: true }).click();
  await apply.click();
  await apply.waitFor({ state: "detached" });
  const withCameras = director(
    await until(
      (snapshot) => director(snapshot, itemId).document?.data.cameras.length === 2,
      "second camera persisted",
    ),
    itemId,
  );
  const secondCamera = withCameras.document.data.cameras[1];
  assert.equal(secondCamera.name, L.secondCamera);
  const activeCameraId = withCameras.document.data.activeCameraId;
  const cameraSource = withCameras.document.data.cameraSource;
  assert.equal(activeCameraId, secondCamera.id);
  assert.equal(cameraSource, "camera");

  await page.locator(`.react-flow__node[data-id="${itemId}"]`).click();
  await page.getByRole("button", { name: L.openStage, exact: true }).click();
  await apply.waitFor();
  const previewMode = page.getByRole("group", {
    name: L.previewMode,
    exact: true,
  });
  const dynamicPreview = previewMode.getByRole("button", {
    name: L.dynamicPreview,
    exact: true,
  });
  await dynamicPreview.click();
  const timeline = page.getByTestId("director-stage-timeline");
  await timeline.waitFor();
  assert.equal(await timeline.getAttribute("aria-label"), L.timeline);

  const shotsRow = timeline.locator(
    '.cw-stage-track-row[data-track-kind="shots"]',
  );
  const add = shotsRow.getByRole("button", { name: L.storyboardAdd, exact: true });
  const chooser = page.getByRole("dialog", {
    name: L.storyboardChooser,
    exact: true,
  });
  const search = chooser.getByLabel(L.storyboardSearch, { exact: true });
  const options = chooser.getByRole("button");
  const blocks = shotsRow.getByTestId("director-stage-storyboard-block");
  const playhead = () =>
    page.getByRole("slider", { name: L.playhead, exact: true }).inputValue();
  const inspectorCamera = () =>
    page.getByLabel(L.cameraName, { exact: true }).inputValue();
  /** What the timeline shows for each Storyboard block. */
  const blockStates = () =>
    blocks.evaluateAll((elements) =>
      elements.map((element) => ({
        id: element.dataset.blockId,
        name: element.textContent,
        selected: element.getAttribute("aria-pressed"),
        label: element.getAttribute("aria-label"),
      })),
    );
  const openChooser = async () => {
    await add.click();
    await chooser.waitFor();
  };
  const assertChooserClosed = async (how) => {
    await chooser.waitFor({ state: "detached" });
    assert.equal(await add.getAttribute("aria-expanded"), "false", how);
    await apply.waitFor();
  };

  // The chooser opens above `+`, left edges aligned, with a small vertical gap.
  assert.equal(await add.isEnabled(), true);
  assert.equal(await blocks.count(), 0);
  await openChooser();
  assert.equal(await add.getAttribute("aria-expanded"), "true");
  const addBox = await add.boundingBox();
  const chooserBox = await chooser.boundingBox();
  assert.ok(addBox && chooserBox);
  assert.ok(
    Math.abs(chooserBox.x - addBox.x) <= 1,
    `left edges aligned: chooser ${chooserBox.x}, + ${addBox.x}`,
  );
  const gap = addBox.y - (chooserBox.y + chooserBox.height);
  assert.ok(gap >= 1 && gap <= 12, `a small vertical gap above +: ${gap}`);
  // Nothing clips or covers it: the chooser itself is what the pointer would hit.
  assert.equal(
    await chooser.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return [
        [bounds.left + 2, bounds.top + 2],
        [bounds.left + bounds.width - 2, bounds.top + 2],
        [bounds.left + 2, bounds.bottom - 2],
        [bounds.left + bounds.width / 2, bounds.top + bounds.height / 2],
      ].every(([x, y]) => element.contains(document.elementFromPoint(x, y)));
    }),
    true,
    "the chooser is neither clipped nor covered",
  );
  // Every existing camera, the default one first.
  assert.deepEqual(await options.allTextContents(), [
    L.defaultCamera,
    L.secondCamera,
  ]);

  // Name search narrows the list and says when nothing matches.
  await search.fill("2");
  assert.deepEqual(await options.allTextContents(), [L.secondCamera]);
  await search.fill("no-such-camera");
  assert.equal(await options.count(), 0);
  await chooser.getByText(L.storyboardSearchEmpty, { exact: true }).waitFor();
  await search.fill("");
  assert.deepEqual(await options.allTextContents(), [
    L.defaultCamera,
    L.secondCamera,
  ]);

  // Escape closes the chooser and leaves the editor open.
  await search.press("Escape");
  await assertChooserClosed("Escape");

  // A pointer-down outside closes it.
  await openChooser();
  await page.mouse.click(700, 420);
  await assertChooserClosed("outside pointer-down");

  // Pressing `+` again closes it; it still opens afterwards.
  await openChooser();
  await add.click();
  await assertChooserClosed("`+` pressed again");
  await openChooser();
  await add.click();
  await assertChooserClosed("`+` pressed again");

  const playheadSlider = page.getByRole("slider", {
    name: L.playhead,
    exact: true,
  });
  /** Wait until the project holds `count` Storyboard blocks and return the document. */
  const persisted = async (count, label) =>
    director(
      await until(
        (snapshot) =>
          (director(snapshot, itemId).document?.data.shots ?? []).length === count,
        label,
      ),
      itemId,
    ).document;
  /** The persisted document, once the timeline also shows the blocks. */
  const stored = async (count, label) => {
    const document = await persisted(count, label);
    await blocks.nth(count - 1).waitFor();
    return document;
  };

  // First add. The chosen camera becomes a block through the shared command while
  // the editor stays open and "Apply edits" is never pressed. The block is selected,
  // the playhead jumps to its start, its camera is the selected camera, and neither
  // the persisted active camera nor the preview source is written.
  await playheadSlider.fill("1.5");
  assert.equal(await playhead(), "1.5");
  const beforeFirst = director(await state(), itemId).document;
  await openChooser();
  await chooser.getByRole("button", { name: L.defaultCamera, exact: true }).click();
  const first = await stored(1, "first Storyboard block persisted");
  assert.deepEqual(
    storedBlocks(first),
    [[firstCamera.id, 0, 2]],
    "a new block lasts two seconds",
  );
  assert.ok(
    first.revision > beforeFirst.revision,
    "the document moved to a new revision",
  );
  assert.deepEqual(await blockStates(), [
    {
      id: storedIds(first)[0],
      name: L.defaultCamera,
      selected: "true",
      label: text(L.storyboardBlock, {
        name: L.defaultCamera,
        start: "0.00",
        end: "2.00",
      }),
    },
  ]);
  assert.equal(
    await playhead(),
    "0",
    "the playhead moves to the new block's start",
  );
  assert.equal(await inspectorCamera(), L.defaultCamera);
  assert.equal(first.data.activeCameraId, activeCameraId);
  assert.equal(
    first.data.cameraSource,
    cameraSource,
    "the add does not write the active camera or the preview source",
  );

  // The same camera again is another block with its own identity, not a longer one.
  // The append's reply is held back once to see the state while the command is in
  // flight: `+` is disabled, names why, and a press opens no chooser.
  let releaseAppend, reportHeld, reportReleased;
  const released = new Promise((resolve) => {
    releaseAppend = resolve;
  });
  const held = new Promise((resolve) => {
    reportHeld = resolve;
  });
  const letGo = new Promise((resolve) => {
    reportReleased = resolve;
  });
  await page.route("**/commands", async (route) => {
    const type = route.request().postDataJSON()?.type;
    if (type !== "director.storyboard.append") return route.continue();
    reportHeld();
    await released;
    await route.continue();
    reportReleased();
  });
  await openChooser();
  await chooser
    .getByRole("button", { name: L.defaultCamera, exact: true })
    .click();
  await held;
  await page.waitForFunction(
    () =>
      document.querySelector(".cw-stage-storyboard-add")?.disabled === true,
  );
  assert.equal(await add.getAttribute("title"), L.storyboardAdding);
  const busyBox = await add.boundingBox();
  await page.mouse.click(
    busyBox.x + busyBox.width / 2,
    busyBox.y + busyBox.height / 2,
  );
  assert.equal(await chooser.count(), 0, "no second command starts");
  releaseAppend();
  await letGo;
  await page.unroute("**/commands");
  const second = await stored(2, "second Storyboard block persisted");
  assert.equal(await add.isEnabled(), true, "`+` is usable again once the command landed");
  const [firstId, secondId] = storedIds(second);
  assert.notEqual(secondId, firstId);
  assert.deepEqual(
    storedBlocks(second),
    [
      [firstCamera.id, 0, 2],
      [firstCamera.id, 2, 2],
    ],
  );
  assert.deepEqual(
    (await blockStates()).map((block) => [block.name, block.selected]),
    [
      [L.defaultCamera, "false"],
      [L.defaultCamera, "true"],
    ],
    "the new block is the selected one",
  );
  assert.equal(await playhead(), "2");
  assert.equal(await inspectorCamera(), L.defaultCamera);
  assert.equal(second.data.activeCameraId, activeCameraId);
  assert.equal(second.data.cameraSource, cameraSource);

  // An ordinary click selects the block and its camera only: the playhead keeps its
  // time, nothing is written, and the persisted active camera stays the second one.
  await playheadSlider.fill("1");
  await blocks.nth(0).click();
  assert.deepEqual(
    (await blockStates()).map((block) => block.selected),
    ["true", "false"],
  );
  assert.equal(await inspectorCamera(), L.defaultCamera);
  assert.equal(
    await playhead(),
    "1",
    "an ordinary click does not move the playhead",
  );
  const afterClick = director(await state(), itemId).document;
  assert.equal(
    afterClick.revision,
    second.revision,
    "an ordinary click writes nothing",
  );
  assert.equal(afterClick.data.activeCameraId, activeCameraId);
  assert.equal(afterClick.data.cameraSource, cameraSource);

  // A rejection leaves the draft as it is and names the reason. While the editor is
  // open, the same document is changed through the HTTP command endpoint, as an Agent
  // would change it. The next add from the timeline carries the version the editor
  // knows and is refused as a conflict instead of overwriting that change.
  const reopenEditor = async () => {
    await page.locator(`.react-flow__node[data-id="${itemId}"]`).click();
    await page.getByRole("button", { name: L.openStage, exact: true }).click();
    await apply.waitFor();
    await dynamicPreview.click();
    await timeline.waitFor();
  };
  const beforeConflict = director(await state(), itemId).document;
  assert.equal(
    (
      await send(
        "director.apply",
        {
          document: {
            ...payloadOf(beforeConflict),
            data: { ...beforeConflict.data, duration: 8 },
          },
        },
        [version(beforeConflict)],
      )
    ).status,
    "applied",
  );
  await openChooser();
  await chooser.getByRole("button", { name: L.defaultCamera, exact: true }).click();
  await page.locator(".cw-stage-error").filter({ hasText: L.revisionConflict }).waitFor();
  assert.equal(await chooser.count(), 0, "the chooser closed on the choice");
  assert.equal(await blocks.count(), 2, "the refused add leaves the draft as it is");
  assert.equal(await add.isEnabled(), true, "`+` is usable again after the refusal");
  const afterConflict = director(await state(), itemId).document;
  assert.equal(afterConflict.data.duration, 8, "the external change stays");
  assert.deepEqual(
    storedIds(afterConflict),
    [firstId, secondId],
    "nothing was written by the refused add",
  );
  // The editor still holds the version from before that change, so it is reopened to
  // read the document again.
  await page.getByRole("button", { name: L.closeEditor, exact: true }).click();
  await apply.waitFor({ state: "detached" });
  await reopenEditor();
  assert.equal(await blocks.count(), 2);

  // A draft with unsaved changes is committed before the add. The unsaved draft also
  // shortens the main timeline to leave one second, so the same add shows the tail
  // fill: the new block takes what is left instead of two seconds.
  // Both blocks reference the first camera, so the second camera is picked in the tree.
  await page
    .locator(".cw-stage-right-tree")
    .getByRole("button", { name: L.secondCamera, exact: true })
    .click();
  assert.equal(await inspectorCamera(), L.secondCamera);
  const cameraNameInput = page.getByLabel(L.cameraName, { exact: true });
  const durationInput = page.getByLabel(L.stageDuration, { exact: true });
  await cameraNameInput.fill(L.renamedCamera);
  await durationInput.fill("5");
  const unsaved = director(await state(), itemId).document;
  assert.equal(
    unsaved.data.cameras[1].name,
    L.secondCamera,
    "the draft edit is not saved yet",
  );
  assert.equal(unsaved.data.duration, 8);
  await openChooser();
  await chooser
    .getByRole("button", { name: L.renamedCamera, exact: true })
    .click();
  const third = await stored(3, "third Storyboard block persisted");
  assert.equal(
    third.data.cameras[1].name,
    L.renamedCamera,
    "the unsaved draft was committed first",
  );
  assert.equal(third.data.duration, 5);
  assert.deepEqual(
    storedBlocks(third),
    [
      [firstCamera.id, 0, 2],
      [firstCamera.id, 2, 2],
      [secondCamera.id, 4, 1],
    ],
    "with one second left the new block lasts one second",
  );
  const thirdId = storedIds(third)[2];
  assert.equal(third.data.activeCameraId, activeCameraId);
  assert.equal(third.data.cameraSource, cameraSource);
  assert.deepEqual(
    (await blockStates()).map((block) => [block.id, block.name, block.selected]),
    [
      [firstId, L.defaultCamera, "false"],
      [secondId, L.defaultCamera, "false"],
      [thirdId, L.renamedCamera, "true"],
    ],
  );
  assert.equal(await playhead(), "4");
  assert.equal(await inspectorCamera(), L.renamedCamera);

  // No positive time remains: `+` is disabled and names the reason where a pointer
  // can read it and where assistive technology reads it, and a press opens nothing.
  assert.equal(await add.isEnabled(), false);
  assert.equal(await add.getAttribute("title"), L.reasonExhausted);
  const reasonId = await add.getAttribute("aria-describedby");
  assert.ok(reasonId, "the disabled `+` points at its reason");
  assert.equal(
    (await page.locator(`[id="${reasonId}"]`).textContent()).trim(),
    L.reasonExhausted,
  );
  const disabledBox = await add.boundingBox();
  await page.mouse.click(
    disabledBox.x + disabledBox.width / 2,
    disabledBox.y + disabledBox.height / 2,
  );
  assert.equal(await chooser.count(), 0);

  // In the editor the add is one local history step on top of the unsaved edits: one
  // undo removes only the block and keeps those edits, one redo brings the same block back.
  const consoleRoot = page.locator(".cw-stage-console");
  const stageUndo = consoleRoot.getByRole("button", { name: L.undo, exact: true });
  const stageRedo = consoleRoot.getByRole("button", { name: L.redo, exact: true });
  await stageUndo.click();
  await blocks.nth(2).waitFor({ state: "detached" });
  assert.deepEqual(
    (await blockStates()).map((block) => block.id),
    [firstId, secondId],
    "one undo removes the added block and nothing else",
  );
  assert.equal(await durationInput.inputValue(), "5", "the undo keeps the duration edit");
  assert.equal(await inspectorCamera(), L.renamedCamera, "the undo keeps the rename");
  await stageRedo.click();
  await blocks.nth(2).waitFor();
  assert.deepEqual(
    (await blockStates()).map((block) => block.id),
    [firstId, secondId, thirdId],
    "redo restores the same block",
  );
  // The undone step removed the selected block, so its selection went with it. The
  // block that redo brings back is not selected again without the user's action, and
  // nothing else is selected in its place.
  assert.deepEqual(
    (await blockStates()).map((block) => block.selected),
    ["false", "false", "false"],
    "a block restored by redo is not selected again",
  );
  assert.equal(
    director(await state(), itemId).document.revision,
    third.revision,
    "a local undo and redo write nothing",
  );

  // The same add is one step in the project's history: undo removes exactly that
  // block and keeps the edits saved before it; redo restores identity, order and times.
  await page.getByRole("button", { name: L.closeEditor, exact: true }).click();
  await apply.waitFor({ state: "detached" });
  const toolbarUndo = page
    .locator(".cw-undo-controls")
    .getByRole("button", { name: L.undo, exact: true });
  const toolbarRedo = page
    .locator(".cw-undo-controls")
    .getByRole("button", { name: L.redo, exact: true });
  await toolbarUndo.click();
  const undone = await persisted(2, "history undo removes the appended block");
  assert.deepEqual(storedIds(undone), [firstId, secondId]);
  assert.equal(
    undone.data.cameras[1].name,
    L.renamedCamera,
    "history undo keeps the edits saved before the add",
  );
  assert.equal(undone.data.duration, 5);
  await toolbarRedo.click();
  const redone = await persisted(3, "history redo restores the appended block");
  assert.deepEqual(storedIds(redone), [firstId, secondId, thirdId]);
  assert.deepEqual(storedBlocks(redone), storedBlocks(third));

  // Reopening shows the saved Storyboard exactly as it is stored.
  await reopenEditor();
  await blocks.nth(2).waitFor();
  const shown = (id, name, start, end) => ({
    id,
    name,
    selected: "false",
    label: text(L.storyboardBlock, { name, start, end }),
  });
  assert.deepEqual(await blockStates(), [
    shown(firstId, L.defaultCamera, "0.00", "2.00"),
    shown(secondId, L.defaultCamera, "2.00", "4.00"),
    shown(thirdId, L.renamedCamera, "4.00", "5.00"),
  ]);
  assert.equal(await add.isEnabled(), false, "the reopened track is still full");
  assert.equal(
    director(await state(), itemId).document.revision,
    redone.revision,
    "reopening writes nothing",
  );

  // A stage file whose Storyboard has a gap is refused with the localized reason and
  // leaves the draft as it is.
  const importInput = page.locator(
    'input[type="file"][accept^="application/json"]',
  );
  for (const [shots, reason] of [
    // A gap before the first block, then a gap between two blocks.
    [[["gap-a", firstCamera.id, 1, 1], ["gap-b", secondCamera.id, 2, 1]], L.reasonLeadingGap],
    [[["gap-a", firstCamera.id, 0, 1], ["gap-b", secondCamera.id, 2, 1]], L.reasonInternalGap],
  ]) {
    const gapped = {
      format: "opendirector-local-stage",
      version: 2,
      ...redone.data,
      shots: shots.map(([id, cameraId, start, duration]) => ({
        id,
        cameraId,
        start,
        duration,
      })),
    };
    await importInput.setInputFiles({
      name: "gapped.stage.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(gapped)),
    });
    await page.locator(".cw-stage-error").filter({ hasText: reason }).waitFor();
    assert.deepEqual(
      (await blockStates()).map((block) => block.id),
      [firstId, secondId, thirdId],
      "a refused import leaves the draft as it is",
    );
    assert.equal(await durationInput.inputValue(), "5");
  }
  assert.equal(
    director(await state(), itemId).document.revision,
    redone.revision,
    "a refused import writes nothing",
  );
  // The draft is still the saved one, so the editor closes without asking to apply.
  await page.getByRole("button", { name: L.closeEditor, exact: true }).click();
  await apply.waitFor({ state: "detached" });

  // The same inputs through the HTTP command endpoint, the adapter an external caller
  // uses, store the same blocks. The Agent's execute_command reaches the same
  // application service in process; tests/test_creation_director.py covers that path.
  assert.ok(browserSession, "the page holds the project's session");
  const source = director(await state(), itemId).document;
  const agentDocumentId = crypto.randomUUID();
  const agentItemId = crypto.randomUUID();
  const agentDocument = {
    ...payloadOf(source),
    id: agentDocumentId,
    revision: 1,
    inputConnections: [],
    data: { ...source.data, shots: [] },
  };
  assert.equal(
    (await send("editor.create", { document: agentDocument })).status,
    "applied",
  );
  // A second Director Stage on the canvas, bound to that document.
  assert.equal(
    (
      await send("canvas.show", {
        item: {
          id: agentItemId,
          projectId,
          kind: "external",
          title: "Agent stage",
          position: { x: 1040, y: 262 },
          width: 340,
          height: 180,
          zIndex: 0,
          locked: false,
          parentId: null,
          binding: {
            role: "editor",
            objectRef: {
              objectType: "editor_document",
              id: agentDocumentId,
              kind: "director",
            },
          },
        },
      })
    ).status,
    "applied",
  );
  // The same cameras, in the order the three choices made through the timeline.
  for (const [blockId, cameraId] of [
    ["ui-first", firstCamera.id],
    ["ui-second", firstCamera.id],
    ["ui-third", secondCamera.id],
  ]) {
    const current = (await state()).editorDocuments.find(
      (document) => document.id === agentDocumentId,
    );
    const receipt = await send(
      "director.storyboard.append",
      { documentId: agentDocumentId, cameraId, blockId },
      [version(current)],
    );
    assert.equal(receipt.status, "applied", JSON.stringify(receipt));
    assert.deepEqual(
      receipt.changed.map((change) => [
        change.objectType,
        change.id,
        change.revision,
      ]),
      [["editor_document", agentDocumentId, current.revision + 1]],
      "the receipt names the stored revision",
    );
  }
  const agentStored = (await state()).editorDocuments.find(
    (document) => document.id === agentDocumentId,
  );
  assert.deepEqual(storedIds(agentStored), ["ui-first", "ui-second", "ui-third"]);
  assert.deepEqual(
    storedBlocks(agentStored),
    storedBlocks(source),
    "the same inputs store the same blocks",
  );
  // No time is left here either; the rejection carries the stable code.
  const exhausted = await send(
    "director.storyboard.append",
    {
      documentId: agentDocumentId,
      cameraId: firstCamera.id,
      blockId: "ui-fourth",
    },
    [version(agentStored)],
  );
  assert.equal(exhausted.status, "rejected");
  assert.deepEqual(
    exhausted.issues.map((issue) => issue.code),
    ["storyboard_exhausted"],
  );
  // The Storyboard query reports each stored document as it is.
  const storyboardOf = async (document) =>
    call(`/api/creation/projects/${projectId}/queries`, {
      queryId: crypto.randomUUID(),
      projectId,
      type: "director.storyboard.get",
      objectId: document.id,
    });
  for (const document of [source, agentStored]) {
    assert.deepEqual(await storyboardOf(document), {
      documentId: document.id,
      version: document.revision,
      storyboardEnd: 5,
      canAppend: false,
      cannotAppendReason: "storyboard_exhausted",
      blocks: document.data.shots.map((shot, order) => ({
        id: shot.id,
        cameraId: shot.cameraId,
        order,
        start: shot.start,
        duration: shot.duration,
      })),
    });
  }

  // A Director Stage whose stored Storyboard is not continuous is refused when it is
  // opened, with the reason, while the canvas stays usable. No write accepts such a
  // document any more, so the isolated fixture stores it as an older build did.
  await call("/api/creation-test-legacy-storyboard", {
    projectId,
    documentId: agentDocumentId,
    itemId: agentItemId,
    shots: [
      { id: "old-a", cameraId: firstCamera.id, start: 1, duration: 1 },
      { id: "old-b", cameraId: secondCamera.id, start: 4, duration: 0.5 },
    ],
  });
  const legacy = (await state()).editorDocuments.find(
    (document) => document.id === agentDocumentId,
  );
  assert.deepEqual(
    storedBlocks(legacy),
    [
      [firstCamera.id, 1, 1],
      [secondCamera.id, 4, 0.5],
    ],
    "the gaps are stored as they were written",
  );
  assert.deepEqual(await storyboardOf(legacy), {
    documentId: agentDocumentId,
    version: legacy.revision,
    storyboardEnd: 4.5,
    canAppend: false,
    cannotAppendReason: "storyboard_leading_gap",
    blocks: [
      { id: "old-a", cameraId: firstCamera.id, order: 0, start: 1, duration: 1 },
      { id: "old-b", cameraId: secondCamera.id, order: 1, start: 4, duration: 0.5 },
    ],
  });
  const refused = await send(
    "director.storyboard.append",
    { documentId: agentDocumentId, cameraId: firstCamera.id, blockId: "old-c" },
    [version(legacy)],
  );
  assert.equal(refused.status, "rejected");
  assert.deepEqual(
    refused.issues.map((issue) => issue.code),
    ["storyboard_leading_gap"],
  );

  await page.reload();
  await page.getByText(L.saved, { exact: true }).waitFor();
  await page.locator(`.react-flow__node[data-id="${agentItemId}"]`).click();
  await page.getByRole("button", { name: L.openStage, exact: true }).click();
  await page.getByRole("status").filter({ hasText: L.reasonLeadingGap }).waitFor();
  assert.equal(await apply.count(), 0, "the editor never mounts");
  assert.equal(
    director(await state(), agentItemId).document.revision,
    legacy.revision,
    "the refusal writes nothing",
  );
  assert.equal(await addStage.count(), 1, "the canvas keeps its creation entry");
  // The continuous stage beside it still opens.
  await page.locator(`.react-flow__node[data-id="${itemId}"]`).click();
  await page.getByRole("button", { name: L.openStage, exact: true }).click();
  await apply.waitFor();
  await page.getByRole("button", { name: L.closeEditor, exact: true }).click();
  await apply.waitFor({ state: "detached" });

  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      passed: true,
      projectId,
      itemId,
      documentId,
      agentDocumentId,
      checks: [
    "chooser geometry, list, search and every way it closes",
    "first add through the shared command without Apply edits",
    "the same camera again is a new block identity",
    "a command in flight disables `+` and names why",
    "two-second default and the tail fill",
    "disabled `+` names its reason",
    "new block selected, playhead at its start, camera selected, preview source untouched",
    "ordinary block click selects block and camera only",
    "a conflicting add is refused with its reason and writes nothing",
    "a dirty draft is committed before the add",
    "one local undo step and one project history step, with redo",
    "save and reopen",
    "stage JSON with gaps is refused and leaves the draft",
    "the same inputs through the HTTP command endpoint and the Storyboard query",
        "a stored discontinuous track is refused on open while the canvas stays usable",
        "no page errors",
      ],
    }),
  );
} catch (error) {
  console.error((await page.locator("body").innerText()).slice(-2500));
  throw error;
} finally {
  await browser.close();
}
