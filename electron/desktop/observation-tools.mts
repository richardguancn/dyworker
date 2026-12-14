// 只在同一 run 的相同窗口、相同可见范围内比较。差分只影响模型展示；
// 预检、控件定位和执行始终使用完整的最新原生观察，绝不重编号。
export function desktopDiff(previous: string | undefined, latest: string) {
  if (!previous) return latest;
  const current = latest.split("\n");
  const before = previous.split("\n");
  if (!current[1]?.startsWith("Window:") || before[0] !== current[0] || before[1] !== current[1]) return latest;
  const count = new Map<string, number>();
  for (const row of before.slice(2)) count.set(row, (count.get(row) ?? 0) + 1);
  const keep = new Set<number>();
  const stack: number[] = [];
  let changed = 0;
  for (let i = 2; i < current.length; ++i) {
    const row = current[i];
    const match = /^(\t*)\d+ /.exec(row);
    if (match) {
      stack.length = Math.min(stack.length, match[1].length);
      stack.push(i);
    }
    if (count.get(row)) { count.set(row, count.get(row)! - 1); continue; }
    changed++;
    if (match) stack.forEach(index => keep.add(index));
    keep.add(i);
  }
  const removed = before.length - current.length + changed;
  const report = changed || removed
    ? `变化或新增 ${changed} 行，旧内容减少 ${removed} 行。仅列出变化及父级，未显示不等于不存在。`
    : "窗口文字与控件无变化；仅凭此不能证明操作成功。";
  const delta = [...current.slice(0, 2), report, ...[...keep].sort((a,b) => a-b).map(i => current[i])].join("\n");
  return changed && delta.length >= latest.length ? latest : delta;
}

// 字面量匹配而不是动态正则，不把用户偏好的目标文字直接拼接为执行依据。
export function validateDesktopWait(args: Record<string, any>) {
  if (args.wait_for === undefined && args.timeout_ms === undefined) return null;
  if (typeof args.wait_for !== "string" || !args.wait_for.trim() || args.wait_for.length > 180 || /[\r\n]/.test(args.wait_for)) {
    return "wait_for 应为 1 到 180 字的单行窗口文字。";
  }
  if (args.timeout_ms !== undefined && (!Number.isInteger(args.timeout_ms) || args.timeout_ms < 100 || args.timeout_ms > 5000)) {
    return "timeout_ms 应为 100 到 5000 的整数。";
  }
  if (args.include_ax === false || args.controls_only || args.form_only || args.changes_only) {
    return "等待文字需要普通的完整控件观察，不能与裁剪观察或关闭控件树同时使用。";
  }
  return null;
}
