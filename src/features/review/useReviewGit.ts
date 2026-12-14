import { useState } from "react";
import { t } from "../../i18n";
import type { ReviewFile } from "./reviewModel";

export function useReviewGit(root: string, reload: () => void) {
  const [commitOpen, setCommitOpen] = useState(false);
  const [commitMessage, setCommitMessage] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  function reset() {
    setError("");
    setCommitOpen(false);
    setCommitMessage("");
  }

  async function run(kind: "stage" | "discard" | "commit" | "generate" | "push", file?: ReviewFile) {
    if (busy) return;
    const git = file?.git;
    if (kind === "discard" && !window.confirm(t("git.confirmDiscard", `放弃「${file?.path}」的全部改动？已跟踪文件将恢复到最近提交，未跟踪文件将被删除。此操作不可恢复。`, { path: file?.path || "" }))) return;
    if (kind === "push" && !window.confirm(`推送到远程仓库？「${root}」所有未推送的提交将上传到远端，请确认内容无误。`)) return;
    const failure = {
      commit: "提交失败", generate: t("git.suggestFailed", "生成提交信息失败"), push: "推送失败",
      stage: t("git.stageFailed", "暂存失败"), discard: t("git.discardFailed", "放弃失败"),
    }[kind];
    setBusy(kind);
    setError("");
    try {
      const api = window.dyworker;
      if (!api || !(git?.root || root)) return setError(t("git.noChannel", "当前环境没有连接 Git 通道"));
      if (kind === "generate") {
        const result = await api.gitSuggestCommitMessage(root);
        if (result.ok && result.message) setCommitMessage(result.message);
        else setError(result.error || failure);
        return;
      }
      const result = kind === "commit" ? await api.gitCommit({ workspacePath: root, message: commitMessage.trim(), includeUnstaged: true })
        : kind === "push" ? await api.gitPush(root)
        : git && (kind === "stage" ? await api.gitStage(git.root, [git.path]) : await api.gitDiscard(git.root, [git.path]));
      if (!result?.ok) setError(result?.error || failure);
      else {
        if (kind === "commit") reset();
        reload();
      }
    } catch {
      setError(failure);
    } finally {
      setBusy("");
    }
  }
  return { commitOpen, setCommitOpen, commitMessage, setCommitMessage, busy, error, run, reset };
}
