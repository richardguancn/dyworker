// 创造模式、卡片、插件页和开机装载共用同一个 Cordis 容器及全局模块加载器。
// 把「读当前清单 → 装依赖 → 换界面」串行化，不在队列外保留过期请求的 enable 状态。
import { clientRuntime, loadBundleScript, loadedBundle } from "./index.ts";
import type { ClientPluginHost } from "./clientHost.ts";

export interface HotMountResult {
  id: string;
  name?: string;
  ok: boolean;
  hasClient: boolean;
  slots: string[];
  error?: string;
}

type Active = { signature: string; slots: string[]; owners: Set<string> };
const queues = new WeakMap<ClientPluginHost, Promise<unknown>>();
const sessions = new WeakMap<ClientPluginHost, Map<string, Active>>();
const versions = new WeakMap<ClientPluginHost, Map<string, string>>();

export function serializeClients<T>(host: ClientPluginHost, job: () => Promise<T>): Promise<T> {
  const result = (queues.get(host) ?? Promise.resolve()).catch(() => {}).then(job);
  queues.set(host, result);
  const done = () => { if (queues.get(host) === result) queues.delete(host); };
  void result.then(done, done);
  return result;
}

async function detach(host: ClientPluginHost, id: string, name: string) {
  const active = sessions.get(host);
  const owners = new Set([id, name, ...(active?.get(id)?.owners ?? [])]);
  await host.unload(id);
  active?.delete(id);
  for (const owner of owners) if (owner) {
    clientRuntime().loader.invalidate(owner);
    versions.get(host)?.delete(owner);
  }
}

export function removeClient(host: ClientPluginHost, id: string, name = "") {
  return serializeClients(host, () => detach(host, id, name));
}

const signature = (info: any) => JSON.stringify([info.id, info.name, info.version, info.entries, info.modules]);
let sequence = 0;
function fresh(url: string) {
  const target = new URL(url);
  target.searchParams.set("hot", String(++sequence));
  return target.href;
}

export function syncClient(host: ClientPluginHost, bridge: any, target: string): Promise<HotMountResult> {
  return serializeClients(host, async () => {
    let id = target;
    let name = target;
    const active = sessions.get(host) ?? new Map<string, Active>();
    sessions.set(host, active);
    const deps = versions.get(host) ?? new Map<string, string>();
    versions.set(host, deps);
    const installed = async () => {
      const list = await bridge.listPlugins();
      const rows = Array.isArray(list) ? list : list?.entries;
      if (!Array.isArray(rows)) throw new Error("未能读取当前插件清单");
      return rows.find((item: any) => item.id === id) || rows.find((item: any) => item.name === id);
    };
    try {
      const entry = await installed();
      if (entry) { id = entry.id; name = entry.name || id; }
      const empty = { id, name, hasClient: false, slots: [] };
      if (!entry || entry.disabled) {
        await detach(host, id, name);
        return { ...empty, ok: Boolean(entry), ...(!entry ? { error: "插件已不在清单中" } : {}) };
      }
      if (entry.state === "failed") throw new Error(entry.error || "插件宿主激活失败");
      const info = await bridge.pluginClientBundles(id);
      const entries = info?.entries || [];
      if (!info?.ok && /没有声明客户端半边/.test(info?.error)) {
        await detach(host, id, name);
        return { ...empty, ok: true };
      }
      const primary = entries.find((item: any) => item.primary) || entries[0];
      if (!info?.ok || !primary?.url) throw new Error(info?.error || "未能解析插件客户端入口");
      const revision = signature(info);
      const previous = active.get(id);
      if (previous?.signature === revision && host.records_().some(r => r.id === id && r.ok)) {
        return { id, name, ok: true, hasClient: true, slots: previous.slots };
      }

      // 与启动路径相同：先装声明和 require 推导出的依赖。不能把子入口当成模块依赖。
      const loader = clientRuntime().loader;
      for (const dep of info.modules || []) {
        if (dep.spec === name || dep.spec === id) continue;
        const existing = loadedBundle(dep.spec);
        if (!existing || existing.error || (deps.has(dep.spec) && deps.get(dep.spec) !== dep.url)) {
          if (existing) loader.invalidate(existing.id);
          const record = await loadBundleScript(fresh(dep.url));
          if (record.error) throw new Error(`${dep.spec}：${record.error}`);
        }
        deps.set(dep.spec, dep.url);
      }

      // 先取到本次脚本自己的有效导出，再卸载旧 fiber。语法/网络错误不能当成旧版成功。
      const owners = new Set([id, name, ...(previous?.owners ?? [])]);
      for (const owner of owners) loader.invalidate(owner);
      for (const item of entries) {
        if (item === primary || !item.url) continue;
        const record = await loadBundleScript(fresh(item.url));
        owners.add(record.id);
        if (record.error) throw new Error(record.error);
      }
      const record = await loadBundleScript(fresh(primary.url));
      owners.add(record.id);
      const plugin = record.exports;
      if (record.error || !plugin) throw new Error(record.error || "插件客户端未导出有效对象");
      const latest = await installed();
      if (!latest || latest.disabled || latest.name !== entry.name) {
        for (const owner of owners) loader.invalidate(owner);
        await detach(host, id, name);
        return { ...empty, ok: false, error: "装载期间插件已卸载、停用或替换" };
      }
      if (signature(await bridge.pluginClientBundles(id)) !== revision) {
        for (const owner of owners) loader.invalidate(owner);
        throw new Error("装载期间插件版本已改变，已取消旧版挂载");
      }
      await host.unload(id);
      active.delete(id);
      const applied = await host.load(plugin, id);
      if (!applied.ok) {
        await host.unload(id);
        for (const owner of owners) loader.invalidate(owner);
        throw new Error(applied.error || "插件客户端挂载失败");
      }
      active.set(id, { signature: revision, slots: applied.slots, owners });
      return { id, name, ok: true, hasClient: true, slots: applied.slots };
    } catch (error: any) {
      return { id, name, ok: false, hasClient: false, slots: [], error: String(error?.message || error) };
    }
  });
}
