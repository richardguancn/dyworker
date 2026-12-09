// 免模型配置时的交互式演示模式（Demonstration Mode）：
// 展示多步骤工作计划、安全沙箱目录只读扫描、进度活动卡片与结构化 Markdown 报告流式输出。
import fs from "node:fs/promises";
import path from "node:path";

export interface DemoTurnParams {
  emit: (event: Record<string, any>) => void;
  workspacePath: string;
  latestUserText: string;
  locale?: string;
  signal?: AbortSignal;
}

interface WorkspaceInspection {
  accessible: boolean;
  totalEntries: number;
  directories: number;
  files: number;
  topExtensions: Array<[string, number]>;
  sampleNames: string[];
}

async function inspectWorkspace(workspacePath: string): Promise<WorkspaceInspection> {
  if (!workspacePath) {
    return { accessible: false, totalEntries: 0, directories: 0, files: 0, topExtensions: [], sampleNames: [] };
  }
  try {
    const dirents = await fs.readdir(workspacePath, { withFileTypes: true });
    let directories = 0;
    let files = 0;
    const extCounts = new Map<string, number>();
    for (const entry of dirents) {
      if (entry.isDirectory()) {
        directories += 1;
      } else {
        files += 1;
        const ext = path.extname(entry.name).toLowerCase() || "(no ext)";
        extCounts.set(ext, (extCounts.get(ext) || 0) + 1);
      }
    }
    const topExtensions = [...extCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
    const sampleNames = dirents.slice(0, 8).map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name));
    return { accessible: true, totalEntries: dirents.length, directories, files, topExtensions, sampleNames };
  } catch {
    return { accessible: false, totalEntries: 0, directories: 0, files: 0, topExtensions: [], sampleNames: [] };
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

function buildDemoMarkdown({
  isZh,
  latestUserText,
  workspacePath,
  stats,
}: {
  isZh: boolean;
  latestUserText: string;
  workspacePath: string;
  stats: WorkspaceInspection;
}): string {
  const promptPreview = (latestUserText || (isZh ? "工作区整理与综合分析" : "Workspace Summary & Structured Analysis"))
    .replace(/\s+/g, " ")
    .slice(0, 120);

  if (isZh) {
    const extSummary = stats.topExtensions.length
      ? stats.topExtensions.map(([ext, count]) => `\`${ext}\` (${count})`).join("、")
      : "暂无文件";
    const sampleText = stats.sampleNames.length ? stats.sampleNames.map((n) => `\`${n}\``).join(" · ") : "尚未授权本地目录";
    const workspaceBlock = stats.accessible
      ? [
          `已通过 macOS 安全沙箱授权读取工作区：\`${workspacePath}\``,
          "",
          "| 检查项 | 扫描结果 |",
          "| :--- | :--- |",
          `| 总条目数 | ${stats.totalEntries} 项（文件夹 ${stats.directories} / 文件 ${stats.files}） |`,
          `| 主要文件类型 | ${extSummary} |`,
          `| 目录样本 | ${sampleText} |`,
        ].join("\n")
      : [
          "当前未绑定本地工作文件夹（或暂不可读取）。点击左侧边栏 **「选择文件夹」**，即可通过 macOS 原生授权只读分析本地文件。",
          "",
          "| 示例维度 | 演示指标 | 状态 |",
          "| :--- | :--- | :--- |",
          "| 任务规划与拆解 | 3 阶段自动化流水线 | 已完成 |",
          "| 工作区沙箱校验 | Security-Scoped Bookmarks | 就绪 |",
          "| 协同报告交付 | 结构化 Markdown & 表格 | 已生成 |",
        ].join("\n");

    return [
      `### 演示模式交付报告（Demonstration Mode）`,
      "",
      `> **收到指令**：${promptPreview}`,
      "",
      `#### 1. 工作区沙箱分析`,
      workspaceBlock,
      "",
      `#### 2. 演示执行摘要`,
      `- **任务规划**：已完成任务拆解（读取上下文 → 结构化分析 → 报告输出）。`,
      `- **功能体验**：你现在可以直接在右上角切换「文件 / 浏览器 / 终端」面板、在左下角「设置」体验 8 种语言与浅深色外观，或在右侧内置浏览器访问任意网页。`,
      "",
      `---`,
      `*提示：当前正在运行免密钥的 **演示模式**。如需连接真实云端大模型或兼容服务，请点击底部 **「演示模式」** 按钮或左下角 **「设置 → AI模型」** 填写服务地址、模型名与 API 密钥。*`,
    ].join("\n");
  }

  const extSummary = stats.topExtensions.length
    ? stats.topExtensions.map(([ext, count]) => `\`${ext}\` (${count})`).join(", ")
    : "None";
  const sampleText = stats.sampleNames.length ? stats.sampleNames.map((n) => `\`${n}\``).join(" · ") : "No folder selected yet";
  const workspaceBlock = stats.accessible
    ? [
        `Safely scanned the user-selected sandbox folder: \`${workspacePath}\``,
        "",
        "| Metric | Observed Value |",
        "| :--- | :--- |",
        `| Total Items | ${stats.totalEntries} (${stats.directories} folders / ${stats.files} files) |`,
        `| Top File Types | ${extSummary} |`,
        `| Sample Entries | ${sampleText} |`,
      ].join("\n")
    : [
        "No local workspace folder is currently selected. Click **Choose Folder** in the sidebar to grant sandboxed read/write access via macOS Open Panel.",
        "",
        "| Workflow Stage | Capability Demonstrated | Status |",
        "| :--- | :--- | :--- |",
        "| Task Decomposition | 3-step live execution plan | Completed |",
        "| Sandbox Isolation | Security-Scoped Bookmarks | Ready |",
        "| Report Synthesis | Structured Markdown & Data Table | Generated |",
      ].join("\n");

  return [
    `### Demonstration Mode Report`,
    "",
    `> **Task Received**: ${promptPreview}`,
    "",
    `#### 1. Workspace Inspection`,
    workspaceBlock,
    "",
    `#### 2. Interactive Features Ready to Explore`,
    `- **Structured Workflow**: Real-time multi-step plan tracking and execution progress cards.`,
    `- **Side Panels**: Switch between **Files**, **Browser** (built-in multi-tab webview), and **Terminal** from the top-right toolbar.`,
    `- **Localization & Appearance**: Open **Settings** in the bottom-left to switch across 8 languages and Dark/Light themes.`,
    "",
    `---`,
    `*Note: You are currently using **Demonstration Mode** (no API key or login required). To run live AI model inference with your own provider, click **Demo Mode** below or open **Settings → AI Models** to enter your endpoint and API key.*`,
  ].join("\n");
}

export async function runDemonstrationTurn({
  emit,
  workspacePath,
  latestUserText,
  locale = "",
  signal,
}: DemoTurnParams) {
  const isZh = String(locale || "").toLowerCase().startsWith("zh") || /[\u4e00-\u9fa5]/.test(latestUserText);
  const steps = isZh
    ? [
        { id: "demo-plan-1", title: "解析任务并检查工作区沙箱状态", status: "in_progress" },
        { id: "demo-plan-2", title: "汇总文件统计与结构化分析指标", status: "pending" },
        { id: "demo-plan-3", title: "生成 Markdown 协同演示报告", status: "pending" },
      ]
    : [
        { id: "demo-plan-1", title: "Parse request & inspect sandbox workspace", status: "in_progress" },
        { id: "demo-plan-2", title: "Aggregate workspace & structured metrics", status: "pending" },
        { id: "demo-plan-3", title: "Synthesize Markdown demonstration report", status: "pending" },
      ];

  const pushPlan = (statuses: Array<"pending" | "in_progress" | "completed">) => {
    emit({
      type: "plan-update",
      steps: steps.map((step, index) => ({ ...step, status: statuses[index] })),
    });
  };

  pushPlan(["in_progress", "pending", "pending"]);
  emit({
    type: "activity",
    activity: {
      id: "demo-act-1",
      kind: "list_files",
      title: isZh ? "检查沙箱工作区目录" : "Inspect workspace directory",
      detail: workspacePath || (isZh ? "使用示例工作区视图" : "Using sample workspace profile"),
      status: "running",
      stepId: "demo-plan-1",
      phase: "read",
    },
  });

  const stats = await inspectWorkspace(workspacePath);
  await sleep(120, signal);
  if (signal?.aborted) {
    const cancelled = { status: "cancelled", finalText: "" };
    emit({ type: "agent-finished", result: cancelled });
    return { ok: true, result: cancelled };
  }

  emit({
    type: "activity-update",
    id: "demo-act-1",
    status: "success",
    detail: stats.accessible
      ? (isZh ? `已读取 ${stats.totalEntries} 个项目` : `Scanned ${stats.totalEntries} items`)
      : (isZh ? "就绪（示例模式）" : "Ready (sample profile)"),
    durationMs: 120,
  });

  pushPlan(["completed", "in_progress", "pending"]);
  emit({
    type: "activity",
    activity: {
      id: "demo-act-2",
      kind: "analyze",
      title: isZh ? "构建结构化分析视图" : "Build structured summary",
      detail: isZh ? "整理汇报表格与建议条目" : "Preparing Markdown tables and highlights",
      status: "running",
      stepId: "demo-plan-2",
      phase: "execute",
    },
  });

  await sleep(140, signal);
  if (signal?.aborted) {
    const cancelled = { status: "cancelled", finalText: "" };
    emit({ type: "agent-finished", result: cancelled });
    return { ok: true, result: cancelled };
  }

  emit({
    type: "activity-update",
    id: "demo-act-2",
    status: "success",
    detail: isZh ? "已完成结构化汇总" : "Summary prepared",
    durationMs: 140,
  });

  pushPlan(["completed", "completed", "in_progress"]);
  const finalText = buildDemoMarkdown({ isZh, latestUserText, workspacePath, stats });
  const chunks = finalText.split("\n\n");
  let accumulated = "";
  for (let i = 0; i < chunks.length; i += 2) {
    if (signal?.aborted) {
      const cancelled = { status: "cancelled", finalText: accumulated };
      emit({ type: "agent-finished", result: cancelled });
      return { ok: true, result: cancelled };
    }
    const piece = chunks.slice(i, i + 2).join("\n\n");
    accumulated = accumulated ? `${accumulated}\n\n${piece}` : piece;
    emit({ type: "assistant-text", text: accumulated });
    if (i + 2 < chunks.length) await sleep(90, signal);
  }

  pushPlan(["completed", "completed", "completed"]);
  const demoResult = {
    status: "done",
    demo: true,
    finalText,
  };
  emit({ type: "agent-finished", result: demoResult });
  return { ok: true, result: demoResult };
}
