import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Writable } from "node:stream";
import { channelIds, fingerprint, type Channel } from "./state.mts";

const id = /^[a-z][a-z0-9_-]{0,31}$/;
const name = "[a-z][a-z0-9_-]{0,31}";
const BWRAP = "/usr/bin/bwrap";
type Task = { argv: string[]; timeoutSeconds: number; shareOutput?: boolean };
type Project = { root: string; tasks: Record<string, Task> };
type Policy = { projects: Record<string, Project>; modelProfile?: string };
type Owner = { channel: Channel; bot: string; session: string; peer: string; epoch: string };
type TaskResult = { code: number | null; output: string };
export type TaskRunner = (project: Project, task: Task, signal: AbortSignal) => Promise<TaskResult>;
const plain = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === "object" && !Array.isArray(v));
const owns = (o: object, k: string) => Object.hasOwn(o, k);
const field = (o: Record<string, unknown>, k: string) => owns(o, k) ? o[k] : undefined;
const subset = (o: object, keys: string[]) => Object.keys(o).every((k) => keys.includes(k));
const under = (p: string, child: string) => child === p || child.startsWith(p + path.sep);

export function policyFile(home: string) {
  return path.join(home, "cli-private", "workspaces.json");
}

function checkedRoot(root: string, home: string) {
  if (!path.isAbsolute(root) || path.normalize(root) !== root || root === "/") throw new Error("项目路径必须是独立的绝对目录。");
  const actual = realpathSync(root);
  const userHome = os.homedir();
  const base = realpathSync(home);
  if (actual !== root || !lstatSync(actual).isDirectory() ||
      under(root, base) || under(base, root) || under(root, userHome) ||
      ["/etc", "/root", "/proc", "/sys", "/dev", "/run", "/usr", "/bin", "/sbin", "/lib", "/lib64"].some((dir) => under(dir, root) || under(root, dir))) {
    throw new Error("项目目录不能是符号链接、用户主目录、CLI 数据或系统目录。");
  }
  return actual;
}

export function readWorkspace(home: string, channel: Channel) {
  const filename = policyFile(home);
  let fd: number;
  try { fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  let raw: unknown;
  try {
    const stat = fstatSync(fd);
    const dir = lstatSync(path.dirname(filename));
    const checkPosixMode = process.platform !== "win32";
    if (!dir.isDirectory() || (checkPosixMode && (dir.mode & 0o077)) || !stat.isFile() || stat.nlink !== 1 ||
        (checkPosixMode && (stat.mode & 0o077)) || (process.getuid && (stat.uid !== process.getuid() || dir.uid !== process.getuid())) ||
        stat.size > 64 * 1024) throw new Error("远程工作区配置须由当前用户独占（目录 0700、文件 0600，最多 64 KiB）。");
    const content = Buffer.alloc(64 * 1024 + 1);
    const bytes = readSync(fd, content);
    if (bytes === content.length) throw new Error("远程工作区配置超过 64 KiB。");
    raw = JSON.parse(content.subarray(0, bytes).toString("utf8"));
  } finally { closeSync(fd); }
  if (!plain(raw) || !subset(raw, [...channelIds])) throw new Error("远程工作区配置格式无效。");
  const value = field(raw, channel);
  if (!value) return null;
  if (!plain(value) || !subset(value, ["projects", "modelProfile"]) || !plain(value.projects)) {
    throw new Error("远程工作区须包含 projects。");
  }
  if (value.modelProfile !== undefined && (typeof value.modelProfile !== "string" ||
      !/^(?:@default|[\p{L}\p{N}_.-]{1,64})$/u.test(value.modelProfile))) throw new Error("modelProfile 无效。");
  const items = Object.entries(value.projects);
  if (items.length > 8 || (!items.length && !value.modelProfile)) throw new Error("请配置 1–8 个项目，或明确指定 modelProfile。");
  const policy: Policy = { projects: Object.create(null), ...(typeof value.modelProfile === "string" ? { modelProfile: value.modelProfile } : {}) };
  for (const [key, p] of items) {
    if (!id.test(key) || !plain(p) || !subset(p, ["root", "tasks"]) || typeof p.root !== "string" || !plain(p.tasks)) throw new Error("项目定义无效。");
    const tasks = Object.entries(p.tasks);
    if (tasks.length < 1 || tasks.length > 16) throw new Error("每个项目须有 1–16 项任务。");
    const project: Project = { root: checkedRoot(p.root, home), tasks: Object.create(null) };
    for (const [key, task] of tasks) {
      if (!id.test(key) || !plain(task) || !subset(task, ["argv", "timeoutSeconds", "shareOutput"]) ||
          !Array.isArray(task.argv) || task.argv.length < 1 || task.argv.length > 32 ||
          !task.argv.every((arg) => typeof arg === "string" && arg.length <= 1024 && !arg.includes("\0")) ||
          !/^\/(?:usr\/bin|bin|workspace)\/[\w./-]+$/.test(task.argv[0]) || task.argv[0].split("/").includes("..") ||
          (task.shareOutput !== undefined && typeof task.shareOutput !== "boolean")) throw new Error("任务定义无效；使用固定 argv，不接受聊天参数。");
      const timeoutSeconds = task.timeoutSeconds ?? 120;
      if (typeof timeoutSeconds !== "number" || !Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 600) throw new Error("任务限时须为 1–600 秒。");
      project.tasks[key] = { argv: task.argv as string[], timeoutSeconds, ...(task.shareOutput === true ? { shareOutput: true } : {}) };
    }
    policy.projects[key] = project;
  }
  return { policy, digest: fingerprint(JSON.stringify(policy)) };
}

export function sandboxArgs(project: Project, task: Task): string[] {
  const mounts = ["/usr", "/bin", "/lib", "/lib64"].flatMap((src) => ["--ro-bind-try", src, src]);
  return [
    "--unshare-all", "--unshare-user", "--disable-userns", "--cap-drop", "ALL", "--die-with-parent", "--new-session",
    ...mounts, "--dev", "/dev", "--proc", "/proc", "--size", "67108864", "--tmpfs", "/tmp",
    "--ro-bind", project.root, "/workspace", "--chdir", "/workspace", "--clearenv",
    "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "HOME", "/tmp",
    "--setenv", "LANG", "C.UTF-8", "--seccomp", "3", "--", ...task.argv,
  ];
}

// 即使项目目录内意外留有路径型 Unix socket，也不允许任务连接它。
// 禁止 io_uring_setup，避免通过 io_uring 间接使用被禁止的套接字操作。
export function socketFilter(arch: string) {
  const cpu = arch === "x64" ? [0xc000003e, 41, 42] : arch === "arm64" ? [0xc00000b7, 198, 203] : null;
  if (!cpu) throw new Error("暂不支持此 Linux 架构的远程工作区。");
  const [auditArch, socket, connect] = cpu;
  const ins = [
    [0x20, 0, 0, 4],                       // seccomp_data.arch
    [0x15, 1, 0, auditArch],
    [0x06, 0, 0, 0x80000000],              // KILL_PROCESS
    [0x20, 0, 0, 0],                       // seccomp_data.nr
    [0x45, 3, 0, 0x40000000],              // x32 位
    [0x15, 2, 0, socket],
    [0x15, 1, 0, connect],
    [0x15, 0, 1, 425],                     // io_uring_setup
    [0x06, 0, 0, 0x00050001],              // ERRNO | EPERM
    [0x06, 0, 0, 0x7fff0000],              // ALLOW
  ];
  const code = Buffer.alloc(ins.length * 8);
  ins.forEach(([op, jt, jf, k], n) => {
    code.writeUInt16LE(op, n * 8);
    code[n * 8 + 2] = jt;
    code[n * 8 + 3] = jf;
    code.writeUInt32LE(k, n * 8 + 4);
  });
  return code;
}

const runLinuxTask: TaskRunner = (project, task, signal) => {
  if (signal.aborted || process.platform !== "linux" || process.getuid?.() === 0) {
    return Promise.reject(new Error("需在 Linux 下使用非 root 服务账号和 bubblewrap；不降级为宿主机执行。"));
  }
  const filter = socketFilter(process.arch);
  return new Promise((resolve, reject) => {
    const child = spawn(BWRAP, sandboxArgs(project, task), {
      cwd: "/", env: {}, stdio: ["ignore", "pipe", "pipe", "pipe"], signal, killSignal: "SIGKILL",
    });
    const filterPipe = child.stdio[3] as Writable;
    filterPipe.on("error", () => {}); // 沙箱已退出或建立失败由 close/error 报告。
    filterPipe.end(filter);
    let total = 0;
    const chunks: Buffer[] = [];
    const collect = (chunk: Buffer) => {
      if (!task.shareOutput || total >= 8192) return;
      const remaining = chunk.subarray(0, 8192 - total);
      chunks.push(remaining); total += remaining.length;
    };
    // 不将 bubblewrap 或本地绝对路径的错误输出发到渠道。
    child.stdout.on("data", collect);
    child.stderr.resume();
    child.once("error", (error) => {
      if (!signal.aborted) reject(error);
    });
    child.once("close", (code) => resolve({ code, output: Buffer.concat(chunks).toString("utf8") }));
  });
};

function publicOutput(text: string) {
  return text.replace(/[\u0000-\u0009\u000b-\u001f\u007f\p{Cf}]/gu, "").trim().slice(0, 1050);
}

export function createWorkspaceJobs(home: string, verify: (owner: Owner, digest: string) => Promise<boolean>, audit: (event: string) => void, runner: TaskRunner = runLinuxTask) {
  type Job = { id: string; owner: Owner; digest: string; label: string; state: string; output?: string; control: AbortController; done?: Promise<void> };
  const jobs = new Map<string, Job>();
  const active = new Set<Job>();
  let stopped = false;
  const same = (a: Owner, b: Owner) => a.channel === b.channel && a.bot === b.bot && a.session === b.session && a.peer === b.peer && a.epoch === b.epoch;
  const valid = (owner: Owner, digest: string) => verify(owner, digest).catch(() => false);
  return {
    async stop() {
      stopped = true;
      for (const job of active) job.control.abort();
      await Promise.allSettled([...active].map((job) => job.done));
    },
    async handle(text: string, owner: Owner) {
      if (stopped) return "远程工作区正在停止。";
      let entry: ReturnType<typeof readWorkspace>;
      try { entry = readWorkspace(home, owner.channel); }
      catch { return "远程工作区配置无效，请在服务器终端检查。"; }
      if (!entry || !await valid(owner, entry.digest) || stopped) return "未授权远程工作区，请在服务器终端开启。";
      const { policy, digest } = entry;
      const list = (items: string[]) => items.join("、") || "暂无";
      if (text === "/projects") return "已授权项目：" + list(Object.keys(policy.projects)) + "。用 /tasks 项目 查看任务。";
      const tasks = new RegExp("^/tasks (" + name + ")$").exec(text);
      if (tasks) return "可派任务：" + list(Object.keys(policy.projects[tasks[1]]?.tasks || {})) + "。用 /run 项目 任务 派发。";
      const query = /^\/(job|cancel) ([0-9a-f]{12})$/.exec(text);
      if (query) {
        const job = jobs.get(query[2]);
        if (!job || job.digest !== digest || !same(job.owner, owner)) return "没有找到此任务。";
        if (query[1] === "cancel" && active.has(job) && !job.control.signal.aborted) {
          job.state = "取消中";
          job.control.abort();
        }
        return "任务 " + job.id + " · " + job.label + " · " + job.state + (job.output ? "\n" + job.output : "");
      }
      const run = new RegExp("^/run (" + name + ") (" + name + ")$").exec(text);
      if (!run) return "用法：/projects、/tasks 项目、/run 项目 任务、/job 编号、/cancel 编号。不能附加命令或参数。";
      const project = policy.projects[run[1]];
      const task = project?.tasks[run[2]];
      if (!task) return "此任务未授权。";
      if (!runnerAvailable(runner)) return "任务需要 Linux 非 root 服务账号和 /usr/bin/bwrap；不会改用宿主机直接执行。";
      if (active.size >= 2 || [...active].some((job) => same(job.owner, owner))) return "已有任务运行，请稍后再派发或先取消。";
      for (const [key, job] of jobs) {
        if (jobs.size < 64) break;
        if (!active.has(job)) jobs.delete(key);
      }
      const job: Job = {
        id: randomBytes(6).toString("hex"), owner, digest, label: run[1] + "/" + run[2],
        state: "运行中", control: new AbortController(),
      };
      jobs.set(job.id, job);
      active.add(job);
      audit(job.id + " " + owner.channel + " " + job.label + " started");
      job.done = (async () => {
        let timedOut = false;
        let checking = false;
        const timeout = setTimeout(() => { timedOut = true; job.control.abort(); }, task.timeoutSeconds * 1000);
        const monitor = setInterval(async () => {
          if (checking || job.control.signal.aborted) return;
          checking = true;
          try { if (!await valid(owner, digest)) job.control.abort(); } finally { checking = false; }
        }, 1000);
        try {
          if (!await valid(owner, digest)) job.control.abort();
          if (job.control.signal.aborted) return;
          // 在派发前复查绝对路径仍是已授权目录。
          checkedRoot(project.root, home);
          const result = await runner(project, task, job.control.signal);
          if (!await valid(owner, digest)) job.control.abort();
          if (!job.control.signal.aborted) {
            job.state = result.code === 0 ? "完成" : "失败（退出码 " + (result.code ?? "未知") + "）";
            if (task.shareOutput) job.output = publicOutput(result.output);
          }
        } catch {
          job.state = "启动或执行失败，请在服务器终端检查。";
        } finally {
          if (job.control.signal.aborted) job.state = timedOut ? "已超时" : "已取消";
          clearTimeout(timeout);
          clearInterval(monitor);
          active.delete(job);
          audit(job.id + " " + owner.channel + " " + job.state);
        }
      })();
      return "已派发 " + job.label + "。任务编号 " + job.id + "，用 /job " + job.id + " 查看。";
    },
  };
}

function runnerAvailable(runner: TaskRunner) {
  if (runner !== runLinuxTask) return true;
  try { return process.platform === "linux" && ["x64", "arm64"].includes(process.arch) && process.getuid?.() !== 0 && lstatSync(BWRAP).isFile(); }
  catch { return false; }
}
