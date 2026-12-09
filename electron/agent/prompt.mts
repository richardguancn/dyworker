// 代理系统提示和旧记忆兼容。
import { workspaceFileGuidance } from '../active-permissions.mts';
import { chartGuidance } from '../host/chart-guidance.mts';
import { communicationGuidance } from '../host/communication-guidance.mts';
import { commandGuidance } from '../host/command-guidance.mts';
import { getPromptDefinition } from './prompt-locales.mts';

export { getPromptDefinition } from './prompt-locales.mts';

// 系统提示词按「身份与静态纪律在前、会话动态信息在尾」组织（借鉴 Claude Code 的静态/动态分层），
// 同一身份与语言下的固定部分跨会话保持稳定，让 DeepSeek/GLM 等端点的自动前缀缓存命中率最大化。
export function systemPrompt(
  workspacePath,
  loop,
  memoryReviewDue,
  goal = "",
  identity = "general",
  locale = "zh-CN",
  options: { headless?: boolean; nonInteractive?: boolean } = {},
) {
  const governmentMode = identity === "government";
  const def = getPromptDefinition(governmentMode ? "zh-CN" : locale);

  const goalLine = goal ? def.goalLine(goal) : "";
  const workspaceLine = workspacePath ? def.workspaceLine(workspacePath) : def.noWorkspaceLine;

  if (options?.headless === true) {
    const isZh = locale.startsWith("zh");
    const headlessEngineering = isZh
      ? `# 工具与工程纪律
- 修改文件前先用 read_file 读取，局部修改优先用 edit_file；独立只读操作同轮并行调用。
- 临时脚本与中间文件放到系统临时目录（如 /tmp）或使用后清理，不要在项目目录或 Git 仓库工作树残留临时文件。
- 精准执行最小必要改动：除非明确要求重写历史或大规模重构，不要改写既有 Git 历史/commit SHA 或无关文件。
- 修改代码、配置或启动服务后，务必做端到端真实验证（如真实请求、检查输出格式与日志或运行测试）。
- 清晰直接的步骤直接执行；全部验证通过后直接用最终正文简洁回复结论，无需多余收尾轮次。
- 使用与用户请求一致的语言简洁回复结论与关键证据（省略冗余寒暄）。`
      : `# Tooling & Engineering Discipline
- Always read files with read_file before modifying them, prefer edit_file for localized changes, and run independent read-only calls in parallel.
- Put temporary scripts and scratch artifacts in the system temp directory (e.g., /tmp) or clean them up afterwards; never leave scratch files inside the workspace or Git working tree.
- Make minimal, targeted changes: unless explicitly asked to rewrite history or refactor broadly, preserve existing Git history, commit SHAs, and unrelated files.
- After modifying code, configs, or starting services, always run end-to-end verification (real requests, output format/log checks, or tests).
- Execute steps directly; once verified, reply concisely with the final answer directly without extra bookkeeping turns.
- Reply concisely in the user's language with key evidence, skipping filler pleasantries.`;

    const staticSections = [
      def.identity,
      def.discipline,
      headlessEngineering,
      commandGuidance(process.platform, locale),
    ];

    const headlessLoopLine = loop?.enabled ? def.loopLine(loop.iteration, loop.maximum) : "";
    const headlessReviewLine = memoryReviewDue ? def.reviewLine : "";
    const dynamicSections = [
      workspaceLine,
      goalLine,
      headlessLoopLine,
      headlessReviewLine,
    ].filter(Boolean);

    return [...staticSections, ...dynamicSections].join("\n\n");
  }

  const loopLine = loop?.enabled
    ? def.loopLine(loop.iteration, loop.maximum)
    : def.loopDoneLine;
  const reviewLine = memoryReviewDue ? def.reviewLine : "";

  const governmentSections = governmentMode ? [
    "# 公文与政府事务\n"
    + "- 公文遵循 GB/T 9704，成稿用 check_official_document 自查、export_word_document 导出；复杂排版/表格用 office_render 看图自检、office_recalculate 重算公式；时限用 calculate_workdays 按工作日推算，政策先 gov_search 再 fetch_web_page 核原文（附网址），外发前用 scan_sensitive_info 检查。",
  ] : [];

  const toolsSection = locale.startsWith("zh") || governmentMode
    ? `# 工具与安全\n- ${workspaceFileGuidance}\n` + def.tools.replace(/^# 工具与安全\n?/, "")
    : def.tools + `\n- ${workspaceFileGuidance}`;

  const staticSections = [
    governmentMode
      ? "你是 DYWorker，服务政府单位办公人员的本地工作助手，目标是直接完成工作并交付验证后的结果。"
      : def.identity,

    def.discipline,
    toolsSection,
    commandGuidance(),
    def.applicationSafety,
    ...governmentSections,
    def.memory,
    locale.startsWith("zh") || governmentMode ? communicationGuidance : def.communication,
    chartGuidance,
  ];

  const dynamicSections = [
    workspaceLine,
    goalLine,
    loopLine,
    reviewLine,
  ].filter(Boolean);

  return [...staticSections, ...dynamicSections].join("\n\n");
}

// 兼容旧的扁平 memories 参数：每条记忆视作一个单行页面，保持按相关性逐条选取的行为。
export function memoriesAsPagesFallback(items) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => String(item?.content || "").trim())
    .map((item) => {
      const rows = [{
        id: String(item?.id || ""),
        kind: String(item?.kind || ""),
        category: String(item?.category || ""),
        content: String(item.content || "").trim(),
      }];
      return {
        relPath: `pages/flat/${rows[0].id || rows[0].content.slice(0, 12)}.md`,
        title: rows[0].category || "长期记忆",
        scope: item?.scope === "workspace" ? "workspace" : "global",
        workspacePath: String(item?.workspacePath || ""),
        rows,
        content: `# ${rows[0].category || "长期记忆"}\n\n- ${rows[0].content} <!--mem:${rows[0].id}|${rows[0].kind}|${rows[0].category}-->`,
      };
    });
}
