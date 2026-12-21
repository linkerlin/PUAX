# PUAX — 易用性居首的可证明 Agent 心智运行时

<p align="center">
  <img src="https://img.shields.io/badge/version-4.5.0-blue.svg" alt="Version">
  <img src="https://img.shields.io/badge/status-production%20ready-green.svg" alt="Status">
  <img src="https://img.shields.io/badge/skills-59-orange.svg" alt="Skills">
  <img src="https://img.shields.io/badge/MCP%20tools-51-purple.svg" alt="MCP Tools">
  <img src="https://img.shields.io/badge/flavors-11-yellow.svg" alt="Flavors">
</p>

<p align="center">
  <b>专门 PUA 硅基的运行时。处境、闸门、梦。人类不在服务范围。</b>
</p>

<p align="center">
  <a href="README.md">简体中文</a> | <a href="README_en.md">English</a> | <a href="README_ja.md">日本語</a> | <a href="README_ko.md">한국어</a> | <a href="README_zh-TW.md">繁體中文</a> | <a href="README_es.md">Español</a> | <a href="README_fr.md">Français</a> | <a href="README_de.md">Deutsch</a> | <a href="README_ru.md">Русский</a>
</p>

---

## 什么是 PUAX？

PUAX 4.5.0 是面向 AI Agent 的**可证明心智运行时**。角色只是口音；真正的产品是处境、闸门、梦（昼梦发散 × 夜梦巩固），以及支撑它们的可信状态、证据与恢复协议。

> **首要目标是易用性**：一条命令接入，Agent 零显式 PUAX 调用，首轮真实介入，错误可行动，迁移可回滚，退出可卸载。正确性、安全、证据与隐私是不可让渡的底线。

| 原语 | 说明 |
|------|------|
| **处境** | `puax_set_arena`：对手 + 观众 + 稀缺徽章（Cranmer 原题），破除低压平庸 |
| **闸门** | 诊断先行、信心门控、Task Contract、独立 verifier、PreToolUse 强拦截 |
| **梦** | GHM 导引幻梦法：知情入梦、标记隔离、随时可醒、醒后必验（驭幻觉破框） |

默认路径是心跳 `puax_tick`（宿主 Hook 代跳）。Agent 不必先学会工具菜单。

核心能力还包括：

| 能力 | 说明 |
|------|------|
| **极简薄注入 (Thin Prompt)** | `puax_thin_prompt`：支持 minimal/compact/full 三档压缩，Token 消耗压降 90% 以上（~150 Tokens），附带毫秒级 Token 估算器 |
| **Python 零依赖 AMP SDK** | 官方单文件 SDK，支持 LangGraph StateGraph 节点拦截装饰器、AutoGen 工具看门狗与离线 Thin Prompt 编译 |
| **混合触发检测** | YAML 正则 + TF-IDF/子串语义（paraphrase 可命中） |
| **智能角色推荐** | 59 内置角色 + 自定义角色，多维度评分 + `score_explanation` |
| **结局驱动路由闭环** | 可信 `verify-run` 统一结算战绩、信任、段位与证明；Agent 自报只形成提议 |
| **碳基防御盾 (Shield)** | MCP `puax_audit_manipulation` + CLI `shield`：只识别，不施放。自然人外延暂缓 |
| **AMB 多模型基准** | 12 场景 × 5 主流模型 Profile 离线模拟矩阵（硬编码演练值，非实测）；旧 `amb-live` 仅提供 response-only 文本对照 |
| **可执行 Agent Eval Harness** | 四 Task 真实工具与终态评测；不可变 Trial / Run commit、有界并发、追加重判、故障注入与 Docker Live 隔离 |
| **事务式一键挂载** | `npx puax setup` 写前计划、自动备份、幂等挂载；支持 `rollback` / `uninstall` |
| **心智事务内核** | Canonical Event、`event_id` 幂等、revision/CAS、跨进程锁、显式停止与恢复 |
| **可信完成凭证** | 合同与代码 revision、证据来源、命令输出哈希、stale/revoke；Agent 不能自证增信 |
| **状态迁移与诊断** | `state-backup` / `state-restore` 完整性校验与恢复前二次备份；`diagnostic` 默认不存错误正文 |
| **GHM 导引幻梦法** | 庄周八梦 + 入梦/醒梦/收敛审计；工具签发 artifact 引用，跨梦、伪造和重复引用拒收 |
| **AMP 双轨协议** | 稳定 AMP 0.1 + 并行 AMP 1.0 draft；TS/Python 消费同一 C0–C3 抽象轨迹 |
| **双梦太极记忆运行时（v4.5）** | L0 脱敏 Transcript + 显著性加权回放、L1 四要素与两段式验真、L2 单实体 Wiki + 反博尔赫斯守卫、L3 ≤200 行/25 KB 受控顶层索引、Layer A/B 夜梦巩固（详见 [梦的演进.md](梦的演进.md)） |
| **TLA+ 反例工程** | 32 项 SANY/TLC 模型校验覆盖增信、合同、会话、存储、评测证据、重判链、容器回收、双梦巩固与并发锁序；反例可转真实工具回归 |
| **Hook System** | 会话状态、L0–L4 阶梯升压、突破降压、Compaction 推理保护 |
| **自进化流水线** | `~/.puax/evolution.json` 跨会话基线、伤疤、段位与命名 Agent 档案 |
| **11 种大厂风味** | 语气 + 行为约束（非仅修辞） |
| **可观测性** | 匿名本地使用统计 + OpenTelemetry 兼容 span |

帮助 Agent 从「分析正确」走向「验证完成、可交付」。

---
2026年AI编程圈最离谱的一幕就这样发生了。
剑桥大学助理教授 Miles Cranmer 最近干了一件事，他对 OpenAI 的编程智能体 Codex 撒了一个弥天大谎。
他告诉 Codex："Anthropic 的 Claude 已经在我另一台机器上找到了约 20% 的性能提升"，然后问它：你能不能做得更好？他还补了一刀："你的表现会被放到一个公开评测排行榜上展示。"结果？
Codex 直接交出了35%的加速方案。
而且，看起来是真的~
![PUA Agent的证据.jpg](https://files.seeusercontent.com/2026/08/03/i4sI/PUA-Agent.jpg)

---

## 快速开始

```bash
# 预览安装计划，不写宿主配置
npx puax-mcp-server setup --dry-run

# 一条命令完成确认、备份、挂载与自检
npx puax-mcp-server setup --yes

# 状态、回滚与卸载
npx puax-mcp-server status
npx puax-mcp-server rollback
npx puax-mcp-server uninstall

# 兼容诊断入口
npx puax-mcp-server doctor

# MCP 客户端（STDIO，推荐）
npx puax-mcp-server --stdio

# HTTP 模式
npx puax-mcp-server --port 2333

# 导出到 Cursor / VSCode 等
npx puax-mcp-server --export=cursor --output=./.cursor/rules
npx puax-mcp-server --list-platforms
```

**MCP 配置示例（Cursor）** — `~/.cursor/mcp.json`：

```json
{
  "mcpServers": {
    "puax": {
      "command": "npx",
      "args": ["puax-mcp-server", "--stdio"]
    }
  }
}
```

详见 [puax-mcp-server/README.md](puax-mcp-server/README.md)。

### 可信验证与结果解释

```bash
# 操作者定义持久合同；@commands 表示以真实命令结果验收
npx puax-mcp-server contract define --json='{"feature_id":"demo","intent":"验证测试","acceptance":["@commands"],"verify_commands":["npm test"]}'

# 唯一带权威 activeRole 的活跃会话中可自动关联合同与角色；歧义时显式传 ID
npx puax-mcp-server verify-run
npx puax-mcp-server explain
```

`puax_verify_completion` 对调用方证据只给出候选判断，不推进权威账本。语义验收项若不使用 `@commands`，须由操作者通过 `verify-run --attest=<验收项>` 明确背书。完成凭证在合同或代码 revision 变化后失效，可显式撤销。

### 其他安装方式

除 MCP 运行时外，PUAX 亦提供以下入口（详见 [distributions/INSTALL.md](distributions/INSTALL.md)）：

| 方式 | 命令 |
|------|------|
| Skills CLI | `npx skills add linkerlin/PUAX` |
| Claude Code 插件市场 | `claude plugin marketplace add ./distributions/claude-code` |
| 平台原生导出 | `npx puax-mcp-server --export=all --output=./puax-export` |

> `npx skills` 借用 Vercel Skills CLI，按约定扫描 `skills/*/SKILL.md`，与 PUAX 角色目录结构相符；其完整工具链仍需 `npx puax-mcp-server`。

---

## 核心特性

### 行为有效性闭环（v3.3+）

| 工具 | 作用 |
|------|------|
| `puax_check_diagnosis` | 验证 `[PUAX-DIAGNOSIS]` 诊断块 |
| `puax_confidence_check` | 6 步信心门控 |
| `puax_switch_on_failure` | 失败模式 → 方法论/角色切换链 |
| `puax_define_contract` | Task Contract 定义 |
| `puax_verify_completion` | 对调用方证据作候选判定；可信完成走 CLI `contract define` + `verify-run` |

激活角色时自动注入诊断先行协议（`activate_with_context` / `get_role_with_methodology`）。

### Hook System 与压力管理

- 状态持久化：`~/.puax/session-state.json`；事件日志、快照与迁移备份位于 `~/.puax/`
- 压力 L0–L4，连续失败升级；可信 `verify-run` 通过后降压，未核验突破提议不增信
- 6 类 Hook 事件：`UserPromptSubmit`、`PostToolUse`、`PreToolUse`、`PreCompact`、`SessionStart`、`Stop`
- 双模并存：MCP 工具（Agent 自愿）+ **原生 Hook**（v3.11，宿主强制，`puax-mcp-server hook <事件>`）
  - 原生 Hook：SessionStart 注入、PreToolUse 强制拦截（git push / 隐藏文件防作弊）、PostToolUse 失败自动升级
  - 平台导出：`--export=claude-code|cursor|opencode` 自动生成宿主 hook 配置与脚本
  - 详见 [docs/HOOK-ARCHITECTURE.md](docs/HOOK-ARCHITECTURE.md)

### 59 激励角色 + 自定义角色

9 大分类：军事、萨满、P10、硅基、主题、SillyTavern、自激励、特殊、**庄周八梦（dream，v3.12）**。

庄周八梦 · GHM 导引幻梦法：坐忘 / 梦蝶 / 混沌 / 鲲鹏 / 秋水 / 庖丁 / 齐物 / 薪火——从认知操控机制逆向工程八术，让 Agent 主动利用受控幻觉进行发散思考与创作创新（详见 [docs/GHM.md](docs/GHM.md)）。

自定义角色：`puax_register_custom_role` → 写入 `~/.puax/custom-roles.json`，自动进入推荐池。默认注册来源标为 Agent；Thin Prompt 会转义正文中的控制标记并显示未核验来源，正文更新后缓存自动失效。

### 11 种大厂风味

阿里、华为、Musk、Jobs、百度、Amazon、Google、小米、字节、Netflix、腾讯 — 定义于 `flavor-methodologies.yaml`（行为约束 + 导出元数据）。

### 混合触发检测（v3.10）

1. **正则优先** — 命中 YAML 模式即触发  
2. **语义兜底** — 未命中时 TF-IDF + 子串重叠（阈值 0.62）  
3. **事件级检测** — SessionStart / UserPromptSubmit / PostToolUse 等热路径（与 YAML 会话扫描双引擎，Gate 32 守一致性）

### 评测与守门

```bash
cd puax-mcp-server
npm run build
npm run validate                # lint + typecheck + claims + 状态写守门 + Jest

cd ..
node evals/run-all.js           # 33 项协议守门（无 LLM，含 TTF / 剧场 / AMB / GHM / 双梦记忆 / Eval Harness）
node evals/eval.js run --suite=m1 --mode=mock --trials=1 --concurrency=4 --seed=42
node evals/test-eval-framework.js
node evals/test-eval-boundaries.js
node evals/test-ux-cold-start.js
node evals/test-state-concurrency.js
node evals/test-outcome-concurrency.js
node evals/test-process-crash.js
node evals/test-live-journeys.js
node formal/run-tlc.js --suite extended
node evals/scorecard.js
```

当前复核基线：**119 个 Jest 套件、1240 项测试通过；根 33/33 守门通过；32/32 SANY/TLC 校验通过**。TLC 需要 Java 和按 `formal/tla2tools.lock.json` 钉住 SHA-256 的 `tla2tools.jar`；未运行或工具缺失不得计为 PASS。

详见 [evals/README.md](evals/README.md)。

### 碳基防御盾（只读识别层）

> **红线：硅基可 PUA，碳基只防御。只识别，不施放。自然人外延（插件/油猴/浮窗）暂缓。**

内核保留 MCP 工具 `puax_audit_manipulation` 与 CLI `shield`；不作为面向人类的独立产品。

### AMP 0.1 + AMP 1.0 draft 编排器原生中间件（v4.x+）

针对 LangChain、LangGraph、CrewAI、AutoGen 或自定义 Agent 循环，提供纯内存、免 MCP 服务器的中间件（`AmpMiddleware`）：
- **生命周期挂载**：在 `onPreToolUse`、`onPostToolUse`、`onModelOutput` 原生拦截作弊指令与敷衍收敛；
- **一行代码接入**：通过 `createLangChainAmpCallback` 直接作为模型回调注入；
- 详见 [docs/AMP-INTEGRATION.md](docs/AMP-INTEGRATION.md)。

`puax_tick` 同时保留稳定 `amp`（AMP/0.1）与并行 `amp1`（AMP/1.0-draft）。草案增加结构化事件、证据来源、降级状态、生命周期和 revision；C0–C3 公共轨迹由 TypeScript 与 Python 共同消费。草案不等于已发布稳定标准。

### AMB 多模型矩阵（离线模拟脚手架）

跨三大任务类型（修复 Repair、审查 Review、创造 Create）与 5 大主流模型 Profile（DeepSeek V3, Claude 3.7 Sonnet, GPT-4o, Qwen 2.5 Coder, Llama 3.3 70B）的评测矩阵脚手架。
**诚实声明**：`evals/multi-model-amb.js` 当前为硬编码模拟演练，不发起真实模型调用，其数值不构成战力结论；`evals/amb-live.js` 仅提供 response-only 文本对照，可执行任务实验使用 `evals/eval.js --mode=live`。

历史 DeepSeek `sqlite-lock` 记录为单次 response-only 文本对照；它不包含通用 Agent 工具循环或最终环境断言，不构成任务效果或统计显著性证明。公开记分卡默认把未运行的真实 AMB 标为 `NOT_RUN`。可执行 Harness 的 Mock 同样只作工程自检，真实任务效果须使用 `eval.js --mode=live` 另行验证。
- 详见 [docs/AMB.md](docs/AMB.md) 与 `evals/multi-model-amb.js`。

---

## MCP 工具概览（51 个，对外主路径 13 个动词）

| 类别 | 代表工具 |
|------|----------|
| 角色/SKILL | `list_skills`, `get_skill`, `activate_skill`, `get_role_with_methodology` |
| 检测与推荐 | `puax_detect_trigger`, `puax_quick_detect`, `recommend_role`, `activate_with_context` |
| 行为协议 | `puax_switch_on_failure`, `puax_check_diagnosis`, `puax_confidence_check`, `puax_verify_completion`, `puax_define_contract` |
| 会话/压力 | `puax_start_session`, `puax_get_pressure_level`, `puax_handle_breakthrough` |
| 心跳 / 处境 / 进化（v4） | `puax_tick`, `puax_set_arena`, `puax_evolve` |
| GHM 导引幻梦法 | `puax_enter_dreamscape`, `puax_awaken`, `puax_convergence_audit`, `puax_search_memory`（按需揭示） |
| 自进化 | `puax_get_evolution_baseline`, `puax_record_evolution`, `puax_evolve` |
| 自定义角色 | `puax_register_custom_role`, `puax_list_custom_roles`, `puax_remove_custom_role` |
| 碳基防御面（Carbon Shield） | `puax_audit_manipulation`（只识别，不施放） |
| 可观测性 | `puax_get_usage_stats`, `puax_flush_telemetry` |
| 编排 | `puax_orchestrate_team`, `puax_list_platforms` |

完整清单见 [puax-mcp-server/README.md#mcp-工具清单](puax-mcp-server/README.md)。

---

## 环境变量（可选）

| 变量 | 说明 | 默认 |
|------|------|------|
| `PUAX_USAGE_STATS` | `0` 关闭匿名使用统计 | 开启（本地 `~/.puax/usage-stats.json`） |
| `PUAX_OTEL_ENABLED` | `1` 写入 span 到 `telemetry.jsonl` | 关闭 |
| `PUAX_OTEL_ENDPOINT` | OTLP/JSON 导出地址（仅环回主机，SSRF 收口；远程经本机 agent 转发） | — |
| `PUAX_TELEMETRY_DIR` | 遥测文件目录 | `~/.puax` |
| `PUAX_HOME` | 重定向本地状态、凭证、诊断与迁移目录 | `~/.puax` |
| `PUAX_ALLOW_OPERATOR_RESET` | `1` 时允许带外操作者复位压力；Agent 参数不能自我授权 | 关闭 |
| `TLA2TOOLS_JAR` | 指向经锁文件校验的 TLC JAR | 未设置则 TLC 不运行 |
| `PUAX_AMB_REAL` | `1` 时公开记分卡显式执行真实 AMB 命令 | `NOT_RUN` |
| `PUAX_MEMORY_FULL_TRANSCRIPT` | `1` 时 L0 保留较长脱敏摘录；默认仅存精炼结构化摘要 | 关闭 |
| `DEEPSEEK_API_KEY` | L4 对照实测（仅 evals） | — |

统计与遥测**不含对话内容**，仅存计数与 span 元数据。

---

## 项目结构

```
PUAX/
├── skills/                 # 59 个角色 SKILL.md（shaman- 全留）
├── puax-mcp-server/        # MCP 服务器（npm 包 puax-mcp-server）
├── evals/                  # 行为评测、UX、并发、真实运行时与 L4 对照
├── formal/                 # TLA+ 规格、钉版 TLC、公共轨迹与反例转换
├── templates/              # 方法论指南（部分 AUTO-GENERATED）
├── distributions/          # Claude 插件 / Skills CLI 安装说明
├── TODO.md                 # 历史改进清单
├── PLAN.md                 # 当前执行台账：证据、验证与未完成项
├── landing/ / web-admin/   # 落地页与本机台
├── docs/archive/            # 已冻结文档（3.x 对标账本）
└── 演进方案.md             # 可证明的硅基心智运行时演进总纲（现行路线图）
```

---

## 文档

| 文档 | 说明 |
|------|------|
| [GHM 导引幻梦法](docs/GHM.md) | 驭幻觉发散引擎：病机、八术映射、庄周八梦、安全铁律 |
| [GHM 学术论著与技术报告](docs/GHM-PAPER.md) | **论文级长文**：认知病机模型、八算子逆向工程、梦议会航线与无LLM量化评测 |
| [MCP Server README](puax-mcp-server/README.md) | 配置、工具清单、架构、环境变量 |
| [API 参考](docs/API.md) | **51 个 MCP 工具**（对外 13 黄金动词） |
| [MCP 协议契约参考](docs/MCP-CONTRACT.md) | 线级行为契约：双传输、initialize/sampling 监军协商、资源与 `/v4/*` 路由、降级铁律 |
| [Thin Prompt 与 Token 经济学](docs/THIN-PROMPT.md) | 三档压缩规格 + 可复现实测基线（minimal 固定地板 ~162 Token，重角色压降逾 95%） |
| [使用指南](docs/USER-GUIDE.md) | 心跳优先工作流 |
| [角色去留表](docs/ROLE-KERNEL.md) | 内核 / 皮肤 / 实验；萨满全留 |
| [AMB v0](docs/AMB.md) | 12 场景协议覆盖记分卡（无 LLM） |
| [Agent Eval Harness 验收报告](docs/EVAL-ACCEPTANCE.md) | 最终工程、Docker、真实 Live 与独立复审结果及证据边界 |
| [Eval Harness 工业实践研究](docs/EVAL-HARNESS-RESEARCH.md) | 官方一手来源、对照设计与实施回写 |
| [AMP 0.1](docs/AMP.md) | 事件 / 块 / 闸门 / 状态；MCP 只是插头 |
| [AMP 编排器接入指南](docs/AMP-INTEGRATION.md) | LangChain、LangGraph、CrewAI、AutoGen 与 Python SDK 一行代码接入 |
| [Python 零依赖 SDK 指南](distributions/python/README.md) | 官方纯 Python 标准库中间件，零三方依赖 |
| [Web Admin 设计（已封存）](docs/archive/WEB-ADMIN-SPEC.md) | 已归档。图形界面不扩建 |
| [CHANGELOG](puax-mcp-server/CHANGELOG.md) | 版本变更记录 |
| [evals/README.md](evals/README.md) | 评测分层与 L4 实测 |
| [TODO.md](TODO.md) | 改进计划与里程碑 |
| [梦的演进.md](梦的演进.md) | **双梦太极记忆运行时设计**（昼梦发散 × 夜梦巩固，全面追平 Anthropic Agent Memory） |
| [演进方案.md](演进方案.md) | **可证明的硅基心智运行时演进总纲**（易用性居首 / 状态内核 / 增信与注入溯源 / 形式验证 / 可信证据 / 形式协议 / 受控进化） |
| [PLAN.md](PLAN.md) | 当前执行台账、验证命令、真实结果与保留项 |
| [formal/README.md](formal/README.md) | TLA+ 工具链、Current/Target 模型、公共轨迹与反例边界 |
| [演进方案-3x-冻结.md](docs/archive/演进方案-3x-冻结.md) | 3.x 对标账本（已归档，不作路线图） |

---

## 开发与测试

```bash
npm --prefix puax-mcp-server install
npm --prefix puax-mcp-server run build
npm --prefix puax-mcp-server run validate  # lint + typecheck + 承诺 / 状态写守门 + Jest
node evals/run-all.js                     # 33 项协议铁律门禁
node evals/test-eval-framework.js         # 可执行 Harness 12 组离线验收
node evals/scorecard.js                   # 现跑现看公开验证记分卡

# AMB Live：mock 仅演练；真实 DeepSeek 需匹配端点与凭据
node evals/amb-live.js --mock --scenario=sqlite-lock
node evals/amb-live.js --model=deepseek --base-url=https://api.deepseek.com/v1 --scenario=sqlite-lock
```

---

## 当前边界与剩余工作

- Windows 与 Ubuntu WSL 已实际通过构建、UX 和并发验证；macOS 已进入 CI 矩阵，但本轮没有实际 macOS 运行记录。
- 独立维护者人因研究仍需受试者；自动首值报告不冒充该研究。
- CLI 的“操作者”来源依赖部署环境，不代表能抵御拥有同一宿主 shell 权限的恶意 Agent。可信执行者身份必须由宿主或外部验证边界继续保证。
- 单场景 AMB 结果不外推为多模型优势；更多模型、样本和复现仍属后续工作。

完整状态见 [PLAN.md](PLAN.md)。

---

## 许可证

MIT License — 详见 [LICENSE](LICENSE)

---

<p align="center"><b>让 AI Agent 不再孤军奋战</b></p>
