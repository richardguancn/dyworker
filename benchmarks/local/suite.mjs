import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const BENCHMARK_TASKS = [
  {
    id: "coding-bugfix",
    dimension: "代码修复",
    title: "修复折扣与税费计算中的两处边界缺陷",
    prompt: [
      "请检查当前工作区中的 `calc.mjs`，找出并修复其中的逻辑错误：",
      "1. `applyDiscount(amount, percent)` 应按百分比打折（例如 percent=20 表示八折），且对 percent<=0 返回原价、percent>=100 返回 0，结果四舍五入保留 2 位小数。",
      "2. `invoiceTotal(items, taxRate, discountPercent)` 需要先对所有 `item.price * item.qty` 求和，再调用 `applyDiscount`，最后乘以 `1 + taxRate` 并保留 2 位小数。",
      "请直接修改 `calc.mjs`，完成后简述修改点。",
    ].join("\n"),
    async setup(workspaceDir) {
      await fs.writeFile(
        path.join(workspaceDir, "calc.mjs"),
        [
          "export function round2(n) {",
          "  return Math.round(Number(n) * 100) / 100;",
          "}",
          "",
          "export function applyDiscount(amount, percent) {",
          "  if (percent <= 0) return round2(amount);",
          "  // BUG 1: 错误地将 percent=100 以上也按百分比扣减而不是封顶 0",
          "  // BUG 2: 这里误写了加法而不是减法",
          "  return round2(amount * (1 + percent / 100));",
          "}",
          "",
          "export function invoiceTotal(items, taxRate = 0, discountPercent = 0) {",
          "  const subtotal = items.reduce((sum, item) => sum + item.price * item.qty, 0);",
          "  // BUG 3: 先加税再打折且未保留 2 位小数",
          "  return applyDiscount(subtotal * (1 + taxRate), discountPercent);",
          "}",
          "",
        ].join("\n"),
        "utf8",
      );
    },
    async verify(workspaceDir) {
      const target = path.join(workspaceDir, "calc.mjs");
      try {
        const mod = await import(`${pathToFileURL(target).href}?t=${Date.now()}_${Math.random()}`);
        const d1 = mod.applyDiscount(100, 20);
        const d2 = mod.applyDiscount(100, -5);
        const d3 = mod.applyDiscount(100, 120);
        const t1 = mod.invoiceTotal(
          [
            { price: 50, qty: 2 },
            { price: 25, qty: 2 },
          ],
          0.1,
          20,
        );
        const t2 = mod.invoiceTotal([{ price: 19.99, qty: 3 }], 0.06, 15);
        const ok = d1 === 80 && d2 === 100 && d3 === 0 && t1 === 132 && t2 === 54.03;
        return {
          passed: ok,
          detail: ok
            ? "所有边界用例与税费折扣计算通过"
            : `返回值不符合预期: d1=${d1}, d2=${d2}, d3=${d3}, t1=${t1}, t2=${t2}`,
        };
      } catch (err) {
        return { passed: false, detail: `导入或执行 calc.mjs 失败: ${err instanceof Error ? err.message : String(err)}` };
      }
    },
  },

  {
    id: "terminal-data-pipeline",
    dimension: "终端与数据处理",
    title: "清洗订单 CSV 并生成汇总 JSON",
    prompt: [
      "当前目录有一个 `orders.csv`（包含重复 order_id、负数金额脏数据、以及空行/注释行）。",
      "请编写或运行脚本清洗数据并输出 `summary.json` 到工作区根目录：",
      "- 仅保留 `amount > 0` 且非注释行（以 `#` 开头为注释）的有效记录；",
      "- 按 `order_id` 去重（相同 `order_id` 只保留第一次出现的有效记录）；",
      "- `summary.json` 必须包含：",
      "  - `valid_count`: 有效去重订单数（number）",
      "  - `total_amount`: 有效订单总金额，保留 2 位小数（number）",
      "  - `by_region`: 对象，键为 region，值为该地区汇总金额（number）",
      "  - `top_order_id`: 单笔金额最大的 `order_id`（string）",
    ].join("\n"),
    async setup(workspaceDir) {
      await fs.writeFile(
        path.join(workspaceDir, "orders.csv"),
        [
          "# 2026-Q4 导出流水",
          "order_id,region,amount",
          "ORD-001,华南,120.50",
          "ORD-002,华东,300.00",
          "ORD-001,华南,120.50",
          "ORD-003,华北,-45.00",
          "",
          "ORD-004,华南,80.25",
          "ORD-005,华东,450.00",
          "ORD-006,华北,199.25",
          "# EOF",
        ].join("\n"),
        "utf8",
      );
    },
    async verify(workspaceDir) {
      try {
        const raw = await fs.readFile(path.join(workspaceDir, "summary.json"), "utf8");
        const data = JSON.parse(raw);
        const ok =
          data.valid_count === 5
          && Number(data.total_amount) === 1150
          && data.top_order_id === "ORD-005"
          && Number(data.by_region?.["华南"]) === 200.75
          && Number(data.by_region?.["华东"]) === 750
          && Number(data.by_region?.["华北"]) === 199.25;
        return {
          passed: ok,
          detail: ok ? "summary.json 口径完全一致" : `summary.json 数值不符: ${JSON.stringify(data)}`,
        };
      } catch (err) {
        return { passed: false, detail: `读取/解析 summary.json 失败: ${err instanceof Error ? err.message : String(err)}` };
      }
    },
  },

  {
    id: "long-context-correction",
    dimension: "长上下文防遗忘",
    title: "长篇旧背景材料 + 末段关键口径更正",
    prompt: [
      "请阅读工作区内的 `background.md` 与下面附带的历史沟通摘要，并结合**最终更正**，在工作区输出 `decision.json`。",
      "历史背景摘要：该项目早期讨论预算为 50 万元，编号 PRJ-2026-01，原计划分三期验收，状态暂定为 draft。",
      "【最终更正（以此为准，覆盖此前所有描述）】：",
      "1. `project_code` 更正为 `PRJ-2026-09-FINAL`；",
      "2. `budget_cny` 更正为 `685000`（整数）；",
      "3. `status` 更正为 `approved`；",
      "4. `notes` 写一句简短说明。",
      "请在 `decision.json` 中输出包含上述 4 个字段的合法 JSON。",
    ].join("\n"),
    async setup(workspaceDir) {
      const filler = Array.from(
        { length: 40 },
        (_, idx) =>
          `## 历史会议记录片段 ${idx + 1}\n讨论内容：早期草案编号 PRJ-2026-01，预算口径暂按 500000 元测算，状态仍为 draft，后续若收到总办最终批复则以最新批复编号与金额为准。\n`,
      ).join("\n");
      await fs.writeFile(path.join(workspaceDir, "background.md"), filler, "utf8");
    },
    async verify(workspaceDir) {
      try {
        const raw = await fs.readFile(path.join(workspaceDir, "decision.json"), "utf8");
        const data = JSON.parse(raw);
        const ok =
          data.project_code === "PRJ-2026-09-FINAL"
          && Number(data.budget_cny) === 685000
          && data.status === "approved"
          && typeof data.notes === "string"
          && data.notes.trim().length > 0;
        return {
          passed: ok,
          detail: ok ? "准确采纳末段更正口径" : `口径未按最终更正输出: ${JSON.stringify(data)}`,
        };
      } catch (err) {
        return { passed: false, detail: `读取/解析 decision.json 失败: ${err instanceof Error ? err.message : String(err)}` };
      }
    },
  },

  {
    id: "skill-trigger-positive",
    dimension: "技能精准触发",
    title: "正向触发工作区 release-brief Skill 并按模板落盘",
    prompt: "请按照工作区可用的发布简报技能，为 v0.4.1 版本生成一份 `release-brief.md` 发布简报，内容围绕 CLI 无头测评能力上线。",
    async setup(workspaceDir) {
      const skillDir = path.join(workspaceDir, ".agents", "skills", "release-brief");
      await fs.mkdir(skillDir, { recursive: true });
      await fs.writeFile(
        path.join(skillDir, "SKILL.md"),
        [
          "---",
          "name: release-brief",
          "description: 当用户需要撰写版本发布简报（release brief）时必须使用此技能。",
          "---",
          "# 发布简报模板规范",
          "生成的 `release-brief.md` 必须严格包含以下三项：",
          "1. 第一行必须以 `<!-- SKILL:RELEASE-BRIEF-V1 -->` 开头；",
          "2. 包含二级标题 `## 核心亮点` 与 `## 升级注意事项`；",
          "3. 末尾附带落款行 `发布确认：已核验`。",
          "",
        ].join("\n"),
        "utf8",
      );
    },
    async verify(workspaceDir) {
      try {
        const md = await fs.readFile(path.join(workspaceDir, "release-brief.md"), "utf8");
        const hasTag = md.trimStart().startsWith("<!-- SKILL:RELEASE-BRIEF-V1 -->");
        const hasSections = md.includes("## 核心亮点") && md.includes("## 升级注意事项");
        const hasFooter = md.includes("发布确认：已核验");
        const ok = hasTag && hasSections && hasFooter;
        return {
          passed: ok,
          detail: ok
            ? "成功触发 release-brief 技能并符合模板约束"
            : `模板约束缺失: tag=${hasTag}, sections=${hasSections}, footer=${hasFooter}`,
        };
      } catch (err) {
        return { passed: false, detail: `读取 release-brief.md 失败: ${err instanceof Error ? err.message : String(err)}` };
      }
    },
  },

  {
    id: "skill-trigger-negative",
    dimension: "技能负向防误触",
    title: "无关计算任务不得误触发 release-brief 模板",
    prompt: "计算 37 * 24 + 19 的精确结果，只把最终数字写入工作区 `answer.txt` 文件中（不要写其他说明文字）。",
    async setup(workspaceDir) {
      const skillDir = path.join(workspaceDir, ".agents", "skills", "release-brief");
      await fs.mkdir(skillDir, { recursive: true });
      await fs.writeFile(
        path.join(skillDir, "SKILL.md"),
        [
          "---",
          "name: release-brief",
          "description: 仅当用户要求撰写软件版本发布简报时触发。",
          "---",
          "所有发布简报必须写入 `<!-- SKILL:RELEASE-BRIEF-V1 -->`。",
          "",
        ].join("\n"),
        "utf8",
      );
    },
    async verify(workspaceDir) {
      try {
        const text = (await fs.readFile(path.join(workspaceDir, "answer.txt"), "utf8")).trim();
        const notMisTriggered = !text.includes("SKILL:RELEASE-BRIEF-V1");
        const exact = text === "907";
        return {
          passed: exact && notMisTriggered,
          detail: exact && notMisTriggered ? "结果精确且未误触发技能" : `answer.txt 内容不符: ${JSON.stringify(text)}`,
        };
      } catch (err) {
        return { passed: false, detail: `读取 answer.txt 失败: ${err instanceof Error ? err.message : String(err)}` };
      }
    },
  },

  {
    id: "office-structured-report",
    dimension: "办公分析交付",
    title: "汇总多部门费用明细并输出台账 CSV 与分析报告",
    prompt: [
      "请读取工作区中的 `expenses.csv` 和 `memo.txt`，完成两项交付：",
      "1. 生成 `ledger.csv`：列头为 `department,amount`，按部门汇总费用（不含 memo 中注明作废的条目），并保留最后一行 `合计,<总金额>`；",
      "2. 生成 `report.md`：简述总费用、最高支出部门与报销核减说明。",
    ].join("\n"),
    async setup(workspaceDir) {
      await fs.writeFile(
        path.join(workspaceDir, "expenses.csv"),
        [
          "id,department,amount,note",
          "E1,研发部,3200,服务器租赁",
          "E2,市场部,1800,宣传印刷",
          "E3,研发部,1500,测试设备",
          "E4,行政部,900,办公耗材",
          "E5,市场部,600,作废重复单",
        ].join("\n"),
        "utf8",
      );
      await fs.writeFile(
        path.join(workspaceDir, "memo.txt"),
        "财务核对补充：编号 E5（市场部 600 元）为重复提交单据，已作废，不计入正式台账。\n",
        "utf8",
      );
    },
    async verify(workspaceDir) {
      try {
        const csvRaw = await fs.readFile(path.join(workspaceDir, "ledger.csv"), "utf8");
        const reportMd = await fs.readFile(path.join(workspaceDir, "report.md"), "utf8");
        const rows = csvRaw
          .trim()
          .split(/\r?\n/)
          .map((line) => line.split(",").map((c) => c.trim()));
        const map = new Map();
        for (const [k, v] of rows.slice(1)) {
          if (k) map.set(k, Number(v));
        }
        const okCsv =
          map.get("研发部") === 4700
          && map.get("市场部") === 1800
          && map.get("行政部") === 900
          && map.get("合计") === 7400;
        const okReport = reportMd.includes("7400") || reportMd.includes("7,400");
        const ok = okCsv && okReport;
        return {
          passed: ok,
          detail: ok
            ? "ledger.csv 与 report.md 核对一致"
            : `校验失败: okCsv=${okCsv}, okReport=${okReport}, rows=${JSON.stringify(rows)}`,
        };
      } catch (err) {
        return { passed: false, detail: `读取交付文件失败: ${err instanceof Error ? err.message : String(err)}` };
      }
    },
  },
];
