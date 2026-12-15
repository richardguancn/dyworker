import { CLI_VERSION } from "../version.mts";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { Workspace } from "../../../../electron/agent.mts";
import { checkOfficialDocument, scanSensitiveInfo } from "../../../../electron/agent/office-tools.mts";
import { EXIT_CODES, type ParsedCliArgs } from "../args.mts";
import type { HeadlessHost } from "../headless-host.mts";
import { executeAgentTurn, resolveOrCreateSession } from "../session-runner.mts";

export function createDyworkerMcpServer(
  host: HeadlessHost,
  defaultWorkspacePath: string,
  options: { fetchImpl?: typeof fetch } = {},
) {
  const server = new McpServer({
    name: "dyworker",
    version: CLI_VERSION,
  });

  server.registerTool(
    "dyw_run_task",
    {
      description: "在指定工作区运行 DYWorker 代理任务（支持办公文档处理、工作模板、记忆库与代码操作）。",
      inputSchema: {
        prompt: z.string().describe("要执行的任务目标"),
        workspacePath: z.string().optional().describe("工作区目录，默认使用服务启动工作区"),
        skill: z.string().optional().describe("可选工作模板/技能名称或 ID"),
        approvalMode: z
          .enum(["interactive", "reviewer", "auto", "full-access", "deny-changes"])
          .optional()
          .describe("审批模式（默认 reviewer）"),
        sessionId: z.string().optional().describe("可选历史会话 ID，用于接续上下文"),
      },
    },
    async ({ prompt, workspacePath, skill, approvalMode, sessionId }) => {
      const ws = path.resolve(String(workspacePath || defaultWorkspacePath));
      const { session } = await resolveOrCreateSession(host.ctx, ws, {
        resumeId: sessionId,
        runtime: host.runtimeConfig.runtime,
        settings: host.runtimeConfig.settings,
      });
      // MCP stdio 传输占用 stdout，任务过程输出不可写到 stdout
      const sink: any = { write: () => true, isTTY: false };
      const outcome = await executeAgentTurn({
        host,
        workspacePath: ws,
        session,
        prompt,
        skillName: skill,
        approvalMode: approvalMode || "reviewer",
        outputFormat: "json",
        color: false,
        nonInteractive: true,
        isTTY: false,
        stdout: sink,
        stderr: process.stderr,
        fetchImpl: options.fetchImpl,
      });
      return {
        isError: outcome.exitCode !== EXIT_CODES.OK,
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                status: outcome.status,
                sessionId: outcome.session.id,
                finalText: outcome.finalText,
                changes: outcome.changes,
                ...(outcome.error ? { error: outcome.error } : {}),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.registerTool(
    "dyw_list_skills",
    {
      description: "列出当前 DYWorker 可用的全部工作模板与技能。",
      inputSchema: {
        workspacePath: z.string().optional().describe("工作区目录，用于发现项目内 SKILL.md"),
      },
    },
    async ({ workspacePath }) => {
      const ws = path.resolve(String(workspacePath || defaultWorkspacePath));
      const skills = await host.ctx.skills.read(ws);
      const compact = (Array.isArray(skills) ? skills : []).map((s: any) => ({
        id: s.id,
        name: s.name,
        description: s.description || "",
        enabled: s.enabled !== false,
      }));
      return {
        content: [{ type: "text", text: JSON.stringify(compact, null, 2) }],
      };
    },
  );

  server.registerTool(
    "dyw_search_memory",
    {
      description: "在 DYWorker 长期记忆库中检索偏好、规则、禁忌、事实或经验。",
      inputSchema: {
        query: z.string().describe("检索关键词"),
      },
    },
    async ({ query }) => {
      const needle = query.trim().toLowerCase();
      const items = await host.ctx.memory.knowledgeRows({ allWorkspaces: true });
      const hits = items.filter(
        (m: any) =>
          String(m?.content || "").toLowerCase().includes(needle)
          || String(m?.category || "").toLowerCase().includes(needle),
      );
      return {
        content: [{ type: "text", text: JSON.stringify(hits, null, 2) }],
      };
    },
  );

  server.registerTool(
    "dyw_add_memory",
    {
      description: "向 DYWorker 长期记忆库写入一条长期规范或事实。",
      inputSchema: {
        content: z.string().describe("记忆内容"),
        category: z.enum(["preference", "rule", "taboo", "fact", "experience"]).optional(),
        scope: z.enum(["global", "workspace"]).optional(),
        workspacePath: z.string().optional(),
      },
    },
    async ({ content, category = "fact", scope = "workspace", workspacePath }) => {
      const ws = scope === "global" ? "" : path.resolve(String(workspacePath || defaultWorkspacePath));
      const item = await host.ctx.memory.append({ category, scope, content }, ws, "");
      return {
        content: [{ type: "text", text: JSON.stringify({ ok: true, item }, null, 2) }],
      };
    },
  );

  server.registerTool(
    "dyw_list_sessions",
    {
      description: "列出 DYWorker 的最近历史会话摘要。",
      inputSchema: {
        limit: z.number().int().positive().max(50).optional(),
      },
    },
    async ({ limit = 20 }) => {
      const all = await host.ctx.sessions.loadAll();
      const sorted = [...(Array.isArray(all) ? all : [])]
        .sort((a: any, b: any) => String(b?.updatedAt || "").localeCompare(String(a?.updatedAt || "")))
        .slice(0, limit)
        .map((s: any) => ({
          id: s.id,
          title: s.title || "",
          workspacePath: s.workspacePath || "",
          updatedAt: s.updatedAt || "",
          messageCount: Array.isArray(s.messages) ? s.messages.length : 0,
        }));
      return {
        content: [{ type: "text", text: JSON.stringify(sorted, null, 2) }],
      };
    },
  );

  server.registerTool(
    "dyw_office_check",
    {
      description: "执行敏感信息扫描（身份证/手机号/银行卡/邮箱）或 GB/T 9704 公文结构检查。",
      inputSchema: {
        mode: z.enum(["sensitive", "official"]).describe("检查模式：sensitive 或 official"),
        relativePath: z.string().optional().describe("工作区相对路径（official 必填；sensitive 可空扫描文本目录）"),
        workspacePath: z.string().optional().describe("工作区目录"),
      },
    },
    async ({ mode, relativePath = "", workspacePath }) => {
      const wsRoot = path.resolve(String(workspacePath || defaultWorkspacePath));
      const workspace = new Workspace(wsRoot);
      const output = mode === "official"
        ? await checkOfficialDocument(workspace, relativePath)
        : await scanSensitiveInfo(workspace, relativePath);
      return {
        content: [{ type: "text", text: String(output) }],
      };
    },
  );

  return server;
}

export async function runMcpServeCommand(
  _parsed: ParsedCliArgs,
  host: HeadlessHost,
  workspacePath: string,
): Promise<number> {
  // 保护 stdio JSON-RPC 信道：将 console.log 重定向到 stderr，绝不污染 stdout
  const origConsoleLog = console.log;
  console.log = (...args: any[]) => {
    console.error(...args);
  };

  const server = createDyworkerMcpServer(host, workspacePath);
  const transport = new StdioServerTransport();

  try {
    await server.connect(transport);
    await new Promise<void>((resolve) => {
      const stop = () => {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
        resolve();
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      process.stdin.once("end", stop);
    });
  } finally {
    await server.close().catch(() => {});
    console.log = origConsoleLog;
  }

  return EXIT_CODES.OK;
}
