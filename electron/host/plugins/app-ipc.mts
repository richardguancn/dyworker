// IPC 域插件：应用初始状态（app:initial-state）。
// 聚合会话、设置与置顶路径；工作区文件树在界面恢复后单独读取。

export function appIpcPlugin(deps) {
  return {
    name: "ipc:app",
    inject: ["sessions"],
    apply(ctx) {
      const { trustedHandle, readAllSessions, readJson, dataFile, readSettings, getMainWindow } = deps;

      trustedHandle("app:initial-state", async () => {
        // 无存档时由界面展示未发送的新任务，不生成欢迎对话占用任务列表。
        const [storedSessions, pinnedWorkspacePaths, settings] = await Promise.all([
          readAllSessions(),
          readJson(dataFile("workspace-pins.json"), []),
          readSettings(),
        ]);
        const sessions: any[] = storedSessions || [];
        const workspacePath = sessions.find((session) => session.workspacePath)?.workspacePath || "";
        return {
          sessions,
          activeSessionId: await ctx.sessions.getActiveId(),
          workspacePath,
          settings,
          pinnedWorkspacePaths: Array.isArray(pinnedWorkspacePaths)
            ? pinnedWorkspacePaths.filter((item) => typeof item === "string" && item.trim())
            : [],
          platform: process.platform,
          windowShadow: false, // 兼容旧界面字段；系统阴影无需透明留白
          windowMaximized: getMainWindow()?.isMaximized() ?? false,
        };
      });
    },
  };
}
