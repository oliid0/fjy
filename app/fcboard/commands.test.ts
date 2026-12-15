import {
  CommandRouter,
  commandObjectIds,
  directCommand,
  explicitBoardOperation,
  verifyBoardCommandResult,
} from "./commands";

describe("component commands", () => {
  it("rejects deleted targets and permits only an explicit empty selection", () => {
    const objects = [{ id: "visible" }, { id: "deleted", isDeleted: true }];
    expect(() => commandObjectIds(["deleted"], objects)).toThrow("deleted");
    expect(() => commandObjectIds([], objects)).toThrow();
    expect([...commandObjectIds([], objects, true)]).toEqual([]);
    expect([...commandObjectIds(["visible", "visible"], objects)]).toEqual([
      "visible",
    ]);
  });
  it("does not remove a replacement command or context during an old cleanup", async () => {
    const router = new CommandRouter();
    const old = router.register("board.new", "new board", () => "old");
    router.register("board.new", "new board", () => "new");
    old();
    expect(await router.execute({ name: "board.new" })).toBe("new");
    const oldContext = router.context("page", () => 1);
    router.context("page", () => 2);
    oldContext();
    expect(router.read("page")).toBe(2);
    router.register("private", "@internal", () => {});
    expect(router.describe()).not.toContain("private");
    expect(router.isPublic("private")).toBe(false);
    expect(router.isPublic("board.new")).toBe(true);
  });
  it("routes common speech to the same controls without model calls", () => {
    expect(directCommand("下一页")).toEqual({ name: "document.next" });
    expect(directCommand("打开菜单")?.name).toBe("board.menu");
    expect(directCommand("打开白板设置")?.name).toBe("board.settings");
    expect(directCommand("打开便签")?.name).toBe("tools.sticky");
    expect(directCommand("关闭浏览器")).toEqual({
      name: "web.action",
      args: { action: "close" },
    });
    expect(directCommand("关闭点名")?.args).toEqual({ open: false });
    expect(directCommand("关闭投票")?.args).toEqual({ action: "close" });
    expect(directCommand("关闭计时器")?.args).toEqual({ action: "close" });
    expect(directCommand("帮我清空白板。")?.name).toBe("canvas.clear");
    expect(directCommand("打开板擦")?.args?.tool).toBe("eraser");
    expect(directCommand("打开工具箱")?.name).toBe("tools.open");
    expect(directCommand("打开一键投屏")?.name).toBe("projection.start");
    expect(directCommand("打开文件快传")?.name).toBe("files.receive");
    expect(directCommand("扫码分享")?.name).toBe("board.share");
    expect(directCommand("保存文件")?.name).toBe("board.saveFile");
    expect(directCommand("暂停讲解")).toBeNull();
    expect(directCommand("帮我新建白板")?.name).toBe("board.new");
    expect(directCommand("帮我画一条经过这些点的抛物线")).toBeNull();
  });
  it("routes timer, split and export requests offline with the component's actual arguments", () => {
    expect(directCommand("开始计时三分钟")).toEqual({
      name: "tools.timer",
      args: { action: "start", seconds: 180 },
    });
    expect(directCommand("切到三分屏")).toEqual({
      name: "tools.split",
      args: { open: true, count: 3 },
    });
    expect(directCommand("保存当前页为 paf")).toEqual({
      name: "board.saveFile",
      args: { format: "pdf" },
    });
    expect(directCommand("写一个标题")).toBeNull();
    expect(directCommand("write a title")).toBeNull();
    expect(directCommand("写下水循环然后打开计时器")).toBeNull();
    expect(explicitBoardOperation("在空白处画三角形")).toBe(true);
    expect(explicitBoardOperation("在白板空白处画三角形")).toBe(true);
    expect(
      explicitBoardOperation(
        "现在帮我在左上角写牛顿定律，在居中位置写第一节课，在第一节课下面写牛顿定律的概念。",
      ),
    ).toBe(true);
    expect(explicitBoardOperation("为什么会下雨？")).toBe(false);
  });
  it.each([
    ["设置10分钟计时器", { action: "start", seconds: 600 }],
    [
      "set a timer for two hours and twenty minutes",
      { action: "start", seconds: 8400 },
    ],
    ["timer for half an hour", { action: "start", seconds: 1800 }],
    ["设置1小时10分钟30秒计时器", { action: "start", seconds: 4230 }],
    ["把倒计时暂停", { action: "pause" }],
    ["continue my timer", { action: "start" }],
    ["取消定时", { action: "close" }],
  ])("maps imported sentence %s to the board timer", (text, args) => {
    expect(directCommand(text)).toEqual({ name: "tools.timer", args });
  });
  it("recognizes an explicit interruption without confusing it with a recording or lesson action", () => {
    for (const text of [
      "停止",
      "别说了！",
      "请停一下",
      "Stop.",
      "please stop talking",
      "cancel",
    ]) {
      expect(directCommand(text)).toEqual({ name: "voice.interrupt" });
    }
    expect(directCommand("停止录制")).toEqual({ name: "record.stop" });
    expect(directCommand("停止讲解")).toBeNull();
    expect(directCommand("写下 stop")).toMatchObject({
      name: "canvas.text",
      args: { text: "stop" },
    });
  });
  it("preserves literal writing instead of solving or stripping its punctuation", () => {
    expect(directCommand("写一个1+1=2")).toEqual({
      name: "canvas.text",
      args: { text: "1+1=2", presentation: "handwritten", placement: "center" },
    });
    expect(directCommand("请写下 Hello, world! 3.14")).toMatchObject({
      args: { text: "Hello, world! 3.14" },
    });
    expect(directCommand("写下")).toBeNull();
    expect(directCommand("教我写一个函数")).toBeNull();
  });

  it.each([
    ["换成钢笔", { name: "canvas.style", args: { pen: "brush" } }],
    ["使用语言笔", { name: "canvas.style", args: { pen: "language" } }],
    ["选择", { name: "canvas.tool", args: { tool: "lasso" } }],
    [
      "对象橡皮擦",
      { name: "canvas.tool", args: { tool: "eraser", eraserMode: "object" } },
    ],
    [
      "局部擦除",
      { name: "canvas.tool", args: { tool: "eraser", eraserMode: "stroke" } },
    ],
    ["清屏", { name: "canvas.clear" }],
    ["全选", { name: "canvas.action", args: { action: "selectAll" } }],
    ["取消圈选", { name: "canvas.select", args: { ids: [] } }],
    [
      "复制选中的对象",
      { name: "canvas.action", args: { action: "duplicateSelection" } },
    ],
    ["打开课件", { name: "files.open" }],
    [
      "打开课件 牛顿定律.pptx",
      { name: "files.open", args: { name: "牛顿定律.pptx" } },
    ],
    ["开始录制", { name: "record.start" }],
    ["打开录制", { name: "record.open" }],
    ["关闭录制", { name: "record.close" }],
    ["退出白板", { name: "app.exit" }],
    ["Please exit this whiteboard", { name: "app.exit" }],
    ["暂停录制", { name: "record.pause" }],
    ["继续录制", { name: "record.resume" }],
    ["使用聚光灯", { name: "tools.spotlight", args: { open: true } }],
    ["使用直尺", { name: "tools.insert", args: { kind: "ruler" } }],
    ["帮我画个立方体", { name: "tools.insert", args: { kind: "cube" } }],
    ["请插入一个正方体", { name: "tools.insert", args: { kind: "cube" } }],
    ["插入思维图", { name: "insert.object", args: { kind: "mindmap" } }],
    [
      "插入三行四列表格",
      { name: "insert.object", args: { kind: "table", rows: 3, columns: 4 } },
    ],
    [
      "生成一个牛顿定律动画",
      { name: "resources.generate", args: { prompt: "生成一个牛顿定律动画" } },
    ],
    [
      "生成一个牛顿定律教学动画html",
      {
        name: "resources.generate",
        args: { prompt: "生成一个牛顿定律教学动画html" },
      },
    ],
    [
      "板书标题：牛顿定律",
      {
        name: "canvas.text",
        args: {
          text: "牛顿定律",
          role: "title",
          presentation: "handwritten",
          placement: "center",
          sourceIds: [],
        },
      },
    ],
  ])(
    "routes the complete unambiguous request %s into its actual component",
    (text, expected) => {
      expect(directCommand(text as string)).toEqual(expected);
    },
  );

  it("preserves compound tasks for planning and never guesses invalid table dimensions", () => {
    for (const text of [
      "打开课件牛顿定律，然后翻到第二页并开始录制",
      "生成一个教学动画然后讲解",
      "板书标题牛顿定律，接着插入一个表格",
      "请手写标题牛顿第二定律，然后讲课并生成加速动画",
      "插入二十一行四列表格",
      "插入十一二行四列表格",
      "画一个立方体，然后解释它的体积",
      "用彩虹笔画一个立方体",
    ]) {
      expect(directCommand(text)).toBeNull();
    }
  });

  it.each(["请手写标题牛顿第二定律", "下节课上“牛顿第二定律”。"])(
    "routes %s into centered, handwritten title layout",
    (command) => {
      expect(directCommand(command)).toEqual({
        name: "canvas.text",
        args: {
          text: "牛顿第二定律",
          role: "title",
          presentation: "handwritten",
          placement: "center",
          sourceIds: [],
        },
      });
    },
  );

  it("adopts only contiguous target transitions owned by the exact active request", () => {
    const router = new CommandRouter();
    const owner = new AbortController();
    const other = new AbortController();
    const start = router.revision;
    router.invalidate(owner.signal);
    router.touch(owner.signal);
    expect(router.isCurrent(start, owner.signal)).toBe(true);
    expect(router.isCurrent(start, other.signal)).toBe(false);
    router.touch();
    expect(router.isExpectedTransition(owner.signal)).toBe(false);
    router.touch(owner.signal);
    expect(router.isCurrent(start, owner.signal)).toBe(false);
    const latest = router.revision;
    owner.abort();
    expect(router.isCurrent(latest, owner.signal)).toBe(false);
    expect(() => router.touch(owner.signal)).toThrow();
  });

  it("exposes an interaction owner only during synchronous dispatch, including exceptions and nested dispatch", async () => {
    const router = new CommandRouter();
    const owner = new AbortController().signal;
    let afterAwait: AbortSignal | undefined;
    const dispatch = router.withInteraction(owner, async () => {
      expect(router.interactionSource).toBe(owner);
      expect(() =>
        router.withInteraction(undefined, () => {
          expect(router.interactionSource).toBeUndefined();
          throw new Error("handler");
        }),
      ).toThrow("handler");
      expect(router.interactionSource).toBe(owner);
      await Promise.resolve();
      afterAwait = router.interactionSource;
    });
    expect(router.interactionSource).toBeUndefined();
    await dispatch;
    expect(afterAwait).toBeUndefined();
  });

  it("propagates only explicitly registered nested task transitions to active ancestors", () => {
    const router = new CommandRouter();
    const voice = new AbortController();
    const assistant = new AbortController();
    const teacher = new AbortController();
    const sibling = new AbortController();
    const releases = [
      router.registerOwner(assistant.signal, voice.signal),
      router.registerOwner(teacher.signal, assistant.signal),
      router.registerOwner(sibling.signal, assistant.signal),
    ];
    const start = router.revision;
    try {
      router.invalidate(teacher.signal);
      expect(router.isOwnedBy(teacher.signal, voice.signal)).toBe(true);
      expect(router.isOwnedBy(teacher.signal, sibling.signal)).toBe(false);
      expect(router.isCurrent(start, assistant.signal)).toBe(true);
      expect(router.isCurrent(start, voice.signal)).toBe(true);
      expect(router.isCurrent(start, sibling.signal)).toBe(false);
      expect(() => router.registerOwner(voice.signal, teacher.signal)).toThrow(
        "COMMAND_OWNER_CONFLICT",
      );
      router.touch();
      router.touch(teacher.signal);
      expect(router.isCurrent(start, assistant.signal)).toBe(false);
      expect(router.isExpectedTransition(assistant.signal)).toBe(true);
      teacher.abort();
      expect(router.isOwnedBy(teacher.signal, assistant.signal)).toBe(false);
      releases[2]();
      expect(router.isOwnedBy(sibling.signal, assistant.signal)).toBe(false);
      assistant.abort();
      expect(router.isOwnedBy(sibling.signal, voice.signal)).toBe(false);
    } finally {
      releases.forEach((release) => release());
    }
  });
});

it.each([
  ["next slide", { name: "document.next" }],
  [
    "please use language pen",
    { name: "canvas.style", args: { pen: "language" } },
  ],
  [
    "write Hello, world! 3.14",
    {
      name: "canvas.text",
      args: {
        text: "Hello, world! 3.14",
        presentation: "handwritten",
        placement: "center",
      },
    },
  ],
  [
    "insert a table with 3 rows and 4 columns",
    { name: "insert.object", args: { kind: "table", rows: 3, columns: 4 } },
  ],
  ["start recording", { name: "record.start" }],
  ["open the recording panel", { name: "record.open" }],
  ["close the recording panel", { name: "record.close" }],
  [
    "open the document Mechanics.pptx",
    { name: "files.open", args: { name: "Mechanics.pptx" } },
  ],
])(
  "routes the English shortcut %s through its actual component",
  (text, expected) => {
    expect(directCommand(text as string)).toEqual(expected);
  },
);

it.each([
  { ok: false, error: "device failed" },
  { state: "failed", error: "device failed" },
])(
  "rejects an explicit failure receipt instead of letting voice claim success",
  (receipt) => {
    expect(() =>
      verifyBoardCommandResult({ name: "experiment.run" }, receipt),
    ).toThrow("device failed");
  },
);
