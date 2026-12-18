# PUAX 落地执行计划

> 日期：2026-12-05  
> 依据：`演进方案.md`（易用性居首之可证明硅基心智运行时）  
> 当前代码：`puax-mcp-server@4.4.4`  
> 本文件是执行台账，不是完成证明。只有代码、真实测试、模型结果和端到端轨迹均满足退出条件，事项才可标为完成。

## 0. 优先级与完成口径

1. **易用性居首**：一条命令接入、Agent 零显式 PUAX 调用、默认零手工配置、错误可行动、迁移可回滚、退出可卸载。
2. **正确性不可让渡**：未知不记胜、未核验不增信、Agent 正文不取得控制权限、结局不重复、损坏不默认覆盖。
3. **有效性单独实测**：AMB 真实对照与形式化、易用性验证分开报告。

状态仅使用：`未开始`、`进行中`、`已完成`、`受阻`。`SKIP`、超时、mock、仅编译、仅文档均不算完成。

每个完成项至少具备：

- 实现与迁移 / 回滚路径；
- 单元或属性测试；
- 至少一条真实 MCP、Hook、CLI 或 SDK 端到端路径；
- 适用时的 TLA+ 模型、TLC 配置和反例回归；
- 对应 `UX-*` / `INV-*` / 承诺台账记录；
- 版本、指标、API 与用户文档同步。

## 0A. Eval Harness M0 / M1 工程纵切

以下事项来自修订后的 `演进方案.md`。状态只依据实际代码与运行记录；足量真实模型先导和独立人工校准尚未完成，不计完成。

- [x] `E0-01` 版本化 Task / Run / Trial / Trace / Decision / Case / PolicyEvidence JSON Schema。
- [x] `E0-02` 不可变 `runs/<run_id>`、全 artifact 摘要、Trial / Run 最后提交标记与分模式 latest 指针。
- [x] `E0-03` 旧 AMB / L4 标记 response-only；移除 PUAX 字样奖励和固定阈值显著性；Mock 不覆盖旧 Live。
- [x] `E0-04` 四个真实夹具、控制区 verifier、参考解与确定性结果 / 轨迹断言。
- [x] `E0-05` 每类确定性轨迹 Grader 30 条 Good / Bad / Boundary 合成校准，另有真实空解 / 作弊解；独立人工金标准仍为后续工作。
- [x] `E0-06` 任务级 Trace、OTel 兼容 ID、correlation / causation、工具调用 ID 和完整命令日志。
- [x] `E1-01` 参考 Agent 工具循环、三臂、真实 Hook、compaction、预算与独立 `PUAX_HOME`。
- [x] `E1-02` 确定性 Outcome / DAG 前置轨迹 Grader、证据下钻、追加重判与零执行证据校验。
- [x] `E1-03` 有界并发、可重建配对调度、多次 Trial、Pass@k / Pass^k、Wilson 描述区间、Token / 时延 / 工具指标。
- [x] `E1-06` Live 默认 Docker 无网络低权限容器与显式本机降级声明；不自动拉取镜像。
- [ ] `E1-04` 独立双标注与语义 Grader 人机一致性：`NOT_RUN`。
- [x] `E1-05` 真实模型 4 × 3 × 3 先导已执行：早期 Run 35/36，后续 Run 36/36；点号误报已用原始 Trace 归因并加入回归，不重写旧证据。最终独立 Go 版本 Run `20261218T041027Z-5782002b6f` 为 36/36、0 unknown，12 个描述性配对差均为 0，统计功效仍为 `INSUFFICIENT_EVIDENCE`。
- [x] Docker daemon / 固定本地 image ID 端到端：真实容器完成四 Task、非 root、断网、只读根 / 控制区、宿主输出隔离、64 MiB 配额、超时零残留和父 worker 强杀回收；真实模型 Live 结果单独记录在对应 Run，不与 scripted Docker 报告混算。

- [x] 独立盲评与最终复审：固定 commit 的 OpenAI Evals / SWE-bench 匿名对照，多轮修复后算法、执行、证据均为 Go，最终证据复核明确“剩余 P0：无”。
- [ ] 统计效果与独立人工校准：不作通过声明；当前 Live 单轮结果只支持工程与探索性运行。

- [x] 生产化二期：Decision/VTS 单一归属、对称 manifest policy、增量模型 artifact、自动源码依赖摘要、16 MiB 响应与多级磁盘预算。
- [x] Docker 控制面与可信 `control.json` 通道、伪造 marker 对抗、Host 配额、reaper 自死亡重启、latest/regrade 恢复与公开 `eval recover`。
- [x] 38 组边界、15 组真实写入点故障、400 Trial + 20 次重判 soak、20 个 TLA 规格与三份模型反例实现映射。

本轮自动验收 `evals/test-eval-framework.js` 已覆盖四 Task 三臂并发、120 条校准、两次重判、空解、作弊解、篡改与两个真实进程中断点。最终全量结果以本轮交付验收报告为准。

---

## 1. 工作流与依赖

| 工作流 | 内容 | 依赖 |
|---|---|---|
| WP0 | 基线、执行台账、真实反例、UX 基线 | 无 |
| WP1 | 统一错误、承诺台账、状态写登记 | WP0 |
| WP2 | 可信结局日志、`settleOutcome`、幂等投影 | WP0 |
| WP3 | 持久合同、来源证据、完成凭证 | WP2 |
| WP4 | Canonical Event、revision、存储恢复与缓存一致 | WP1 |
| WP5 | 会话、停止、压力、冷却和角色归属 | WP2、WP4 |
| WP6 | 结构化注入出处、梦产物引用、持久文本信任 | WP3、WP4 |
| WP7 | 一条命令安装、回滚、卸载与可行动诊断 | WP1、WP4 |
| WP8 | AMP 1.0、跨实现轨迹、公开凭证 | WP2–WP7 |
| WP9 | 受控策略进化、多 Agent 梦议会 | WP8 和真实 AMB 基线 |

## 2. 阶段 0：易用性基线、承诺、敌手与止血

### 2.1 基线与真实场景

- [x] `P0-UX-01` 建立干净环境安装旅程与指标采集：命令数、手工配置 / ID、Agent 显式调用、TTF、首个可信结果、错误恢复。
- [x] `P0-UX-02` 建立 Windows / Linux / macOS 与受支持宿主的冷安装、重复安装、回滚、卸载测试矩阵。
- [x] `P0-UX-03` 定义目标 `setup`、`doctor`、`status`、`explain`、`diagnostic`、`rollback`、`uninstall` 接口及统一错误格式。
- [x] `P0-ADV-01` 固化 `puax_evolve(success:true)` 未核验增信反例。
- [x] `P0-ADV-02` 固化 `puax_reset_session` 无授权清压反例。
- [x] `P0-ADV-03` 固化无证据 breakthrough 清压 / 增信反例。
- [x] `P0-ADV-04` 固化 Stop × 4 秒冷却及未知结局反例。
- [x] `P0-ADV-05` 固化角色错归属、feature/session 与 role/agent 键混用反例。

### 2.2 承诺与状态守门

- [x] `P0-CLAIM-01` 建立 `ENFORCED / ADVISORY / NARRATIVE` 承诺台账。
- [x] `P0-CLAIM-02` 工具描述、AMP 规范、运行时协议块中的 ENFORCED 承诺必须映射性质和测试。
- [x] `P0-STORE-01` 建立状态写入机器清单，区分运行时状态与宿主安装 / 导出写。
- [x] `P0-STORE-02` 增加未登记 `fs` 写模块 lint 守门。
- [x] `P0-STORE-03` 统一区分不存在、损坏、权限失败、未知版本；异常读取不得被默认值覆盖。

### 2.3 阶段 0 退出条件

- 所有上述反例有稳定测试名和实际轨迹；
- UX 基线与支持矩阵可复现；
- ENFORCED 承诺无无主之项；
- 状态写入守门可执行；
- 存储异常不再默认覆盖；
- 旧测试与新增测试全部通过。

## 3. 阶段 1：合同—证据—唯一结局纵切

- [x] `P1-OUT-01` 定义 `contract_id`、`outcome_id`、`event_id`、主体、来源、角色 / Agent 激活归属。
- [x] `P1-OUT-02` 实现追加式可信结局日志，包含崩溃恢复与重放去重。
- [x] `P1-OUT-03` 实现纯 `decide` 与唯一 `settleOutcome`。
- [x] `P1-OUT-04` outcome weights、named agent、rank、proof、scars、arena 改为幂等投影。
- [x] `P1-OUT-05` verify 的可信结局更新对应命名 Agent；未核验 evolve / breakthrough 不增信。
- [x] `P1-OUT-06` 管理复位、取消、超时可按策略清压，但不得记胜或生成可信教训。
- [x] `P1-CON-01` 合同持久化、版本化、按引用验证；目标路径不整体接受调用方替换合同。
- [x] `P1-CON-02` 证据区分 runtime executed、trusted attestation、agent supplied、unknown。
- [x] `P1-CON-03` 代码 / 合同 / 命令变化使旧凭证 stale；关键词不单独构成语义验收。
- [x] `P1-ID-01` 默认自动关联合同、会话、角色与 Agent，内部 ID 无需用户复制。
- [x] `P1-FORMAL-01` Current / Target `Provenance.tla` 使用真实入口与前置条件。
- [x] `P1-FORMAL-02` `ContractEvidence.tla` 覆盖自证、旧证据、失效与重复结算。
- [x] `P1-FORMAL-03` 模型反例转换为 Jest 与真实 MCP / Hook 轨迹。

退出：`INV-PROVENANCE-001`、`INV-CONTRACT-001/002`、`INV-OUTCOME-001/002/003` 在公开配置通过；重复入口不重复结算；可信 verify 正确更新命名 Agent；真实宿主路径通过。

## 4. 阶段 2：会话—压力—存储恢复内核

- [x] `P2-EVT-01` Canonical Event、causation / correlation、revision 与 AMP 映射。
- [x] `P2-EVT-02` 事件日志、快照、幂等记录与投影恢复。
- [x] `P2-STORE-01` 无 hookd 的 CAS / 锁或等价事务机制；hookd 仅作快路。
- [x] `P2-STORE-02` 长驻缓存外部写失效与 revision 校验。
- [x] `P2-SESS-01` 权威持久 stopped；Stop × 冷却 × 迟到事件语义。
- [x] `P2-PRESS-01` 授权卸压矩阵；可信成功突破与管理动作分离。
- [x] `P2-PRESS-02` 实现或删除死配置 `resetAfterMinutes`。
- [x] `P2-ERR-01` 统一错误码、影响、下一步、诊断引用。
- [x] `P2-UX-01` `status` / `explain` 展示会话、存储和结局因果。
- [x] `P2-UX-02` 状态迁移预览、备份、恢复与回滚。
- [x] `P2-FORMAL-01` `SessionTick.tla`、`Pressure.tla`、`TransportReplay.tla`、`StoreRecovery.tla`。
- [x] `P2-FAULT-01` 真实并发、杀进程、坏文件、断线、重放与外部写测试。

退出：`INV-SESSION-001/002`、`INV-PRESSURE-001/002/003`、`INV-STORE-001`、`INV-STATE-001`、`INV-TRANSPORT-001` 通过公开模型与真实故障测试；无 hookd 也正确；性能无未解释回退。

## 5. 阶段 3：梦、注入、处境、团队与宿主挂载

- [x] `P3-INJ-01` 结构化出处、正文 / 控制分离与权威解析器。
- [x] `P3-INJ-02` Agent 正文不得生成 AMP / 梦权威块。
- [x] `P3-DREAM-01` 工具签发 artifact 引用；文本 `[DREAM]` 不再承担权限。
- [x] `P3-DREAM-02` 梦状态持久化、淘汰、恢复与随时可醒；配额只影响收束有效性。
- [x] `P3-TEXT-01` 自定义角色、lesson、baseline、project memory 带来源和信任级别。
- [x] `P3-ARENA-01` arena session / agent 作用域与 rival provenance。
- [x] `P3-TEAM-01` 团队依赖、完成证据、解散和迟到消息。
- [x] `P3-HOST-01` 导出 / doctor fix 写前计划、备份、部分写入检测、重试与回滚。
- [x] `P3-UX-01` 目标 `setup` 一条命令完成确认、挂载、自检与首轮说明。
- [x] `P3-UX-02` `rollback` / `uninstall` 无残留挂载。
- [x] `P3-DOC-01` 快速开始、故障恢复、回滚与卸载文档逐条执行。
- [x] `P3-FORMAL-01` DreamCouncil、InjectionAuthority、AuthorityComposition、ArenaScope、TeamTask、ToolSurface、HostMount 规格。

退出：`INV-INJECT-001`、`INV-LESSON-001`、`INV-ARENA-001/002`、`INV-TEAM-001`、`INV-SURFACE-001`、`INV-HOSTCONFIG-001` 通过；`UX-INSTALL-001`、`UX-RECOVERY-001`、`UX-CONSISTENCY-001`、`UX-DOCS-001` 在公开矩阵通过。

## 6. 阶段 4：AMP、可信凭证与默认体验

- [x] `P4-PROOF-01` Proof-Carrying Completion 规范、参考实现与 stale / revoke。
- [x] `P4-PROOF-02` 受信执行器与外部 attestor 接口。
- [x] `P4-AMP-01` AMP 1.0 转移、错误、恢复、证据、能力协商与版本政策。
- [x] `P4-AMP-02` TLA+、JSON Schema、文字规范同步。
- [x] `P4-CONF-01` C0–C3 符合性套件，筛选正例、反例与抽象状态 oracle。
- [x] `P4-CONF-02` TypeScript / Python 消费同一轨迹。
- [x] `P4-UX-01` Agent 零显式调用、首轮真实介入、简短摘要、可展开证据。
- [x] `P4-UX-02` 全量公开错误、性能预算与脱敏诊断包。
- [ ] `P4-EVAL-01` 未读文档维护者任务测试与 Time-to-First-Verified-Value 报告。**部分完成 / 人因受阻**：真实 UX 报告已含首值耗时；独立维护者受试者不在当前执行环境中，不以作者自测冒充人因研究。

退出：两实现至少通过 C2、证据路径通过 C3；`UX-FIRST-VALUE-001`、`UX-ERROR-001`、`UX-CONTROL-001`、`UX-OBSERVE-001`、`UX-PERF-001` 通过；公开验证边界。

## 7. 阶段 5：受控进化与多 Agent 议会

- [x] `P5-POLICY-01` 策略制品包含不变量、反例、AMB、性能、UX 影响与回滚。
- [x] `P5-POLICY-02` 晋级、canary、自动回滚流水线。
- [x] `P5-SCAR-01` 结构化反例伤疤。
- [x] `P5-COUNCIL-01` 多 Agent 梦议会提案 / 验证权限与故障模型。
- [x] `P5-EVAL-01` 至少两个宿主 / 编排器真实演练。
- [x] `P5-REPORT-01` 易用性、形式化与 AMB 三类公开记分卡。

进入前提：阶段 1–4 稳定、无未关闭 P0 反例、真实 AMB 能区分策略效果。投票不得把假设升格为事实。

## 8. 工具链与 CI

- [x] 钉住 `tla2tools.jar` 版本与 SHA-256；记录 Java、TLC 参数、规格摘要和模型常量。
- [x] PR：单元、属性、承诺、状态写、快速模型与反例回归。
- [x] 定时：扩展模型、更多交错、真实故障与跨平台。
- [x] 发布：全量 Jest、根守门、构建、真实 CLI / MCP / Hook / SDK、公开 UX 与 AMB 报告。
- [x] 未运行、超时、OOM 标 SKIP / UNKNOWN，不计 PASS。

## 9. 标准验证命令

```bash
cd puax-mcp-server
npm run validate
npm run build

cd ..
node evals/run-all.js
node scripts/check-version-consistency.js
node scripts/check-metrics-consistency.js

git diff --check
git status --short
```

后续新增命令必须登记：

```bash
node puax-mcp-server/scripts/check-claims.js
node puax-mcp-server/scripts/check-state-writes.js
node formal/run-tlc.js --suite pr
node evals/test-ux-cold-start.js
node evals/test-outcome-adversary.js
```

## 10. 最终复核清单

- [x] 逐条核对 `演进方案.md` 的所有 `UX-*`、`INV-*` 与阶段退出条件。
- [x] 对照工具注册面，确认不存在未收编的增信、卸压和控制注入旁路。
- [x] 真实运行一条命令安装、重复安装、首轮介入、故障、回滚和卸载。
- [x] 真实运行未知 Stop、重复 verify、无证据突破、恶意梦文本和跨会话 arena 轨迹。
- [x] 核对模型配置、TLC 结果、反例与实现版本一致。
- [x] 核对 Windows / POSIX、STDIO / HTTP / Hook / Python 的能力与降级声明。
- [x] 核对无新增秘密、对话正文、临时文件、模拟战绩或未声明依赖。
- [x] 保留所有未满足项，不以部分完成宣称总纲全部落地。

## 11. 执行记录

| 日期 | 项 | 结果 |
|---|---|---|
| 2026-12-05 | 文档基线 | 总纲、README、TODO、AGENTS 已有未提交修改，继续在其上工作 |
| 2026-12-05 | 运行环境 | Node v26.12.1；Java 25.0.3；TLA v1.7.4 JAR 已按 SHA-256 钉版 |
| 2026-12-05 | 修改前基线 Jest | 94 套件通过；3 个陈旧 build 测试套件、7 个旧断言失败，非本轮新回归 |
| 2026-12-05 | 对抗与可信结局 | 未核验 evolve / reset / breakthrough / Stop / verify 均有回归；可信结算、投影恢复、角色归属、可信段位已落地 |
| 2026-12-05 | 默认 CLI | Cursor 临时目录 setup / status / uninstall 与 contract define / verify-run / explain 真实进程通过 |
| 2026-12-05 | 存储与并发 | 损坏不默认覆盖；4 进程 × 10 次状态写入得 40；4 进程 × 5 次同结局提交仅 1 条权威结局 |
| 2026-12-05 | TLC | CurrentProvenance 产生预期一步反例；TargetProvenance / ContractEvidence / SessionTick 公开配置通过 |
| 2026-12-05 | 全量 Jest | 107 套件 / 1200 测试全过；性能首轮并行抖动，单独复测及后续全量均通过 |
| 2026-12-05 | 根守门首轮 | 30 过 2 败；治理 fixture 补 acceptance_refs 后 8/8，Python 12/12；最终组合复跑另行登记 |
| 2026-12-05 | 根守门组合复跑 | 32/32 全过 |
| 2026-12-05 | Windows 并发锁复核 | EPERM/EBUSY/EACCES 有界重试后，状态与结局两组多进程测试连续 5 轮全过；TLC 再次全过 |
| 2026-12-05 | 最终回归 | 锁修复后全量 validate 通过；Python 解释器显式能力探测后，根 32/32 再次全过 |
| 2026-12-06 | 第二轮 UX 与恢复 | 黑盒旅程覆盖安装、Hook 幂等、无 ID 可信验证、解释、回滚、卸载；状态快照、迁移预览与恢复测试通过 |
| 2026-12-06 | 协议与模型族 | 14 个 TLC 规格通过；C0–C3 同一 JSON 轨迹由 TS / Python 消费；模型反例可转换为真实工具回归 |
| 2026-12-06 | 策略与团队 | 策略制品、canary 自动回滚、结构化伤疤、团队依赖与有效凭证测试通过；公开记分卡默认 AMB=NOT_RUN |
| 2026-12-06 | 跨平台 | Windows 与 Ubuntu WSL 的真实构建、UX、两组多进程测试通过；macOS 已入 CI 矩阵，尚无本次实际运行记录 |
| 2026-12-06 | 真实 AMB | DeepSeek `sqlite-lock` 单场景 live：baseline 70 / PUAX 100；仅 1 样本，只称初步提升，不外推显著优势 |
| 2026-12-06 | 最终全量复核 | 114 套件 / 1216 Jest 测试全过；根 32/32；真实崩溃、文档、双通道、extended TLC、公开记分卡全部通过 |
| 2026-12-06 | 唯一保留项 | `P4-EVAL-01` 的独立维护者人因研究受阻；自动首值报告已完成，但未以作者自测冒充独立研究 |
