# PUAX 生产级 Agent Eval Harness：官方一手资料研究

- 研究日期：2026-12-17。
- 目的：为 PUAX 的生产级 Agent 评测 Harness 提供可复用的最小工业实践，覆盖不可变 run/trial 证据、模型与工具 Trace、结果与过程 Grader、重放与副作用隔离、并发与故障恢复、数据版本化、统计报告。
- 资料范围：Anthropic 官方工程指南与文档、OpenAI Evals 官方文档与 `openai/evals` 源码、OpenTelemetry 官方规范、Langfuse/LangSmith 官方 OTel 文档、SWE-bench 官方文档与源码。未采用二手文章。
- 本地范围：只读审查了用户指定的 `evals/schemas`、`evals/lib/evidence-store.js`、`evals/lib/eval-harness.js`、`evals/lib/agent-runner.js`、`evals/lib/task-tools.js`、`evals/lib/deterministic-grader.js` 及四个 fixtures；未修改或执行它们。
- 证据口径：下文“已验证事实”指已访问官方页面/源码所得结论，或可由指定 PUAX 代码直接确认的行为；“建议”是面向 PUAX 的设计判断，不冒充任何官方要求。官方实现中的局限也单独标明，避免因“官方”而照搬缺陷。
- 源码固定：访问时 `openai/evals@main` 为 [`8eac7a7de5215c907fbddc30efdaf316913eccdd`](https://github.com/openai/evals/commit/8eac7a7de5215c907fbddc30efdaf316913eccdd)，`swe-bench/SWE-bench@main` 为 [`02e7a74ffd0b707aab73d203fe87bdc7c76afc8e`](https://github.com/SWE-bench/SWE-bench/commit/02e7a74ffd0b707aab73d203fe87bdc7c76afc8e)。下文 GitHub 文件链接固定到相应提交。

## 0. 实施回写

本文第 4 节是研究开展时的代码审计快照。后续实现已针对该快照完成以下修正，并通过 `evals/test-eval-framework.js` 的实际运行：

- Grader 改为在一次性 clone 上执行，Agent 终态在评分前后进行摘要比对；SQLite verifier 可重入。
- 重判输出全部进入独立 `regrades/<regrade_id>/<trial_id>`，重判前后校验原 Run 摘要。
- Trial 增加 `agent-final-state.json`、全 artifact manifest 和最后写入的 `trial-commit.json`；Run 先写报告与 manifest，最后写 `completion.json`。
- 增加真实路径 / symlink 工具边界、完整命令日志、工具调用 ID、有界并发、可重建配对调度和未提交 Trial quarantine。
- Live 默认要求 Docker 无网络、非 root、资源限额容器；本机 Host Mock 只承担工程自检。已使用固定本地 image ID 实际完成四 Task 容器执行、非 root、仅 loopback、根与控制区只读、宿主输出隔离、64 MiB tmpfs 配额、超时零残留和父 worker 强杀后的独立 reaper 回收。真实模型已完成四任务三臂单轮矩阵及最终沙箱版本四任务复验；统计功效和独立人工校准仍未完成。
- 当前 `replay` 明确报告 `evidence_verification_no_execution`，不冒充 recorded-response playback。

## 1. 执行摘要

1. **本地、可校验、追加式证据应是权威记录，OTel 后端应是可重建的查询副本。** LangSmith 明确说明 OTel 接口异步处理，父 span 永远未到达时子 span 会在缓冲后过期，而请求仍可先返回 `200`；Langfuse 也要求 root span，并提示采样会使实验 item 消失。因此远端 Trace 的接收成功不等于完整、不可变证据已经落盘。
2. **PUAX 在投入 live/canary 前，应先修四个 P0 问题：**主机内执行与评分、评分污染被测终态、重评分覆盖原始 outcome 文件、trial/run 缺少原子提交与完整摘要清单。
3. **结果评分优先，过程评分只约束真正必要的行为。** Anthropic 明确警告严格工具序列容易惩罚有效替代路径；SWE-bench 以最终测试结果为准。PUAX 已区分 outcome 与 trajectory，应保留这一方向。
4. **“排他创建”不等于完整不可变证据。** 当前 `wx` 防覆盖是好的起点，但还缺每个 artifact 的摘要、关闭后的 Trace 摘要、trial 提交标记、run 完成提交顺序及故障恢复协议。
5. **重放必须区分证据校验、录制响应回放和真实重跑。** 当前 `replayTrial` 主要做因果链、工具调用数和最终目录摘要校验，没有重新驱动模型/工具状态机；应明确命名，避免把完整性检查当成可复现执行。
6. **统计不能把同一 task 的重复 trial 当成独立样本。** 最小报告应同时给出 planned/completed/gradeable/unknown、每 task 与每 arm 的结果、pass@1、按产品语义选择的 pass@k 或 pass^k、配对 arm 差值及以 task 为重采样单元的区间。
7. **四个 fixtures 适合做最小纵切，但 SQLite verifier 会在同一工作区重复评分时失败。** 它每次执行 `CREATE TABLE items`，首次评分留下 `verified.db`，再次评分会因表已存在而失败；这也直接暴露“评分副作用进入原始证据”的问题。

## 2. 官方资料：逐项访问结论

### 2.1 Anthropic：Agent eval 的任务、trial、Trace、Grader 与隔离

官方来源：

- [Demystifying evals for AI agents](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
- [Define success criteria and build evaluations](https://platform.claude.com/docs/en/build-with-claude/define-success)

#### 已验证事实

- Anthropic 将一次 task 尝试定义为 **trial**，将完整 trial 记录定义为 **transcript/trace/trajectory**，其中包括输出、工具调用、推理、中间结果和交互；**outcome** 是 trial 结束时环境的真实状态，而非 Agent 自称完成。
- evaluation harness 的职责包括提供指令和工具、并发运行 tasks、记录所有步骤、评分并聚合；被评对象是模型与 agent harness 的组合。
- Grader 分为 code-based、model-based、human；每类可评 transcript 或 outcome。代码评分适合精确匹配、测试、静态分析、状态检查、工具参数和 Trace 指标；模型评分需要人类校准；人类评分用于金标准和抽查。
- 对 coding agent，单元测试等确定性 outcome 检查是基础，transcript 评分用于补充代码质量、工具使用或交互行为。严格规定工具调用顺序通常过于脆弱，应优先评产出。
- 多 trial 用于处理非确定性：**pass@k** 关注 k 次中至少一次成功，**pass^k** 关注 k 次全部成功。二者回答不同产品问题，不能混用。
- 每个 trial 应从干净环境开始。残留文件、缓存、资源耗尽及历史 trial 的 Git 信息会制造相关故障或虚高成绩；共享环境限制还会破坏 trial 独立性。
- 任务应无歧义并可用参考解验证；0% 的多次 trial 成绩常常提示 task/grader 本身有问题。应阅读大量 transcripts 和 grades，以区分 Agent 错误、grader 错误和 harness 限制。
- 模型评分应提供 `Unknown` 出口，复杂 rubric 可拆成独立维度；多组件任务可给部分分。能力集与回归集应分开维护，饱和的能力集可转化为回归集。

#### 对 PUAX 的建议与访问结论

- 直接复用其术语边界：`task → trial → trace + outcome → grader decisions → run report`。这与 PUAX 当前 schema 基本同向。
- 保留 outcome 与 trajectory 两类 grader；默认让 outcome 决定任务是否正确，只把安全、预算、禁止行为及必要恢复动作设为硬性过程约束。
- 把“每 trial 干净环境”提升为调度器不变量，而不是仅靠复制目录；并发后尤其要防止共享 HOME、端口、数据库、临时目录及 Git 历史泄漏。
- 该指南提供了评测设计与指标语义，**没有定义不可变文件格式、崩溃一致性或重放协议**；这些必须由 PUAX 证据层另行保证。

### 2.2 OpenAI Evals：事件记录、评分、并发、恢复与数据版本

官方来源：

- [Evals API 当前文档](https://platform.openai.com/docs/guides/evals)
- [Evaluation best practices](https://platform.openai.com/docs/guides/evaluation-best-practices)
- [openai/evals README](https://github.com/openai/evals/blob/8eac7a7de5215c907fbddc30efdaf316913eccdd/README.md)
- [`evals/base.py`](https://github.com/openai/evals/blob/8eac7a7de5215c907fbddc30efdaf316913eccdd/evals/base.py)
- [`evals/record.py`](https://github.com/openai/evals/blob/8eac7a7de5215c907fbddc30efdaf316913eccdd/evals/record.py)
- [`evals/eval.py`](https://github.com/openai/evals/blob/8eac7a7de5215c907fbddc30efdaf316913eccdd/evals/eval.py)
- [`evals/cli/oaieval.py`](https://github.com/openai/evals/blob/8eac7a7de5215c907fbddc30efdaf316913eccdd/evals/cli/oaieval.py)
- [`evals/elsuite/basic/match.py`](https://github.com/openai/evals/blob/8eac7a7de5215c907fbddc30efdaf316913eccdd/evals/elsuite/basic/match.py)
- [`evals/elsuite/modelgraded/classify.py`](https://github.com/openai/evals/blob/8eac7a7de5215c907fbddc30efdaf316913eccdd/evals/elsuite/modelgraded/classify.py)
- [`evals/metrics.py`](https://github.com/openai/evals/blob/8eac7a7de5215c907fbddc30efdaf316913eccdd/evals/metrics.py)
- [Building an eval](https://github.com/openai/evals/blob/8eac7a7de5215c907fbddc30efdaf316913eccdd/docs/build-eval.md)
- [Running evals](https://github.com/openai/evals/blob/8eac7a7de5215c907fbddc30efdaf316913eccdd/docs/run-evals.md)

#### 已验证事实

- **时效性：**官方当前页面明确写明 OpenAI Evals API 和 dashboard 已于 **2026-11-30** 停止服务。因此不能把已下线的托管 API 当作 PUAX 新 Harness 的目标接口；以下实现结论来自仍公开的开源仓库。
- `RunSpec` 记录 completion functions、eval/split、run config、创建者、run ID 和时间。`oaieval` 的 run config 还包含 seed、max samples 和实际命令行。
- `Event` 的最小字段为 `run_id, event_id, sample_id, type, data, created_by, created_at`；标准事件覆盖 `sampling`、`function_call`、`match`、`metrics`、`error` 和 final report。`function_call` 同时保存名称、参数和返回值。
- `LocalRecorder` 先写 run spec，再追加 JSONL events 和 final report。默认每 100 events 或 10 秒刷新；`HttpRecorder` 在失败率超阈值时写本地 fallback。它支持隐藏敏感字段。
- **它不是不可变证据实现：**初始化使用 `wb`，事件和 final report 使用 `ab`；内存缓冲可能在进程崩溃时丢失。可复用的是事件模型和本地降级，不应复用其持久性语义。
- 同步执行用有界 `ThreadPool`，异步执行用 semaphore；每个 sample 有稳定 `sample_id` 和由 `sample_id + run seed` 派生的 RNG。`SolverEval` 为每个 sample 复制 Solver，避免有状态 Solver 串扰。
- 官方运行文档明确：eval set 可通过 progress 文件续跑，**单个 eval 不能从中点恢复**。因此不能把 OpenAI Evals 当作 trial 级故障恢复的完整范本。
- `Match` 以 `temperature=0.0` 采样并记录 match，再报告 accuracy 和一个 bootstrap 标准差。`metrics.py` 中的实现每次无放回抽取一半 events，重复 1000 次后取均值的标准差；它不是 PUAX 多 trial、多 arm、task 聚类比较所需的现成区间估计。
- model-based classify 将 judge 选择、score 和可选 human-choice `metascore` 分开记录。官方 build 指南建议用人类 choice labels 做 meta-eval，以校准模型评分。
- 数据使用 JSONL 与 YAML registry，公开数据由 Git LFS 管理；eval 名称含版本，指南要求 eval 改变时 bump version。

#### 对 PUAX 的建议与访问结论

- 复用“小而通用”的 event envelope，以及 run config 中保留 seed/CLI 的做法；PUAX 另需 `trial_id/arm/attempt`、parent/causation、artifact digest 和错误分类。
- 复用有界并发、每 sample 派生随机种子、每 sample 独立有状态对象的设计；不要复用“单 eval 不能恢复”的限制。
- 保留本地持久化优先、远端导出失败不影响原始证据的原则。与 `HttpRecorder` 不同，PUAX 应先提交本地证据，再异步导出，不能把远端失败留到关键路径。
- 用人类 labels 对语义 grader 做 meta-eval，保存 judge 模型、rubric 版本、输入证据和校准结果。
- 不直接复制其 bootstrap 公式作为发布门槛；PUAX 的比较单位是 task，且 arms 应在相同 task/replicate 上配对。

### 2.3 OpenTelemetry、Langfuse 与 LangSmith：Trace 规范和实验关联

官方来源：

- [OpenTelemetry Trace API 规范](https://opentelemetry.io/docs/specs/otel/trace/api/)
- [Langfuse OpenTelemetry integration](https://langfuse.com/docs/opentelemetry/get-started)
- [Langfuse：Ingest experiment spans with OpenTelemetry](https://langfuse.com/integrations/native/opentelemetry/experiments)
- [Langfuse Experiments data model](https://langfuse.com/docs/evaluation/experiments/data-model)
- [Langfuse Datasets 与版本化](https://langfuse.com/docs/evaluation/experiments/datasets)
- [Langfuse Experiments via SDK](https://langfuse.com/docs/evaluation/experiments/experiments-via-sdk)
- [Langfuse Compare experiments](https://langfuse.com/docs/evaluation/experiments/compare-experiments)
- [Langfuse Experiments in CI/CD](https://langfuse.com/docs/evaluation/experiments/experiments-ci-cd)
- [Langfuse JS v5 → v6：实验采样行为](https://langfuse.com/docs/observability/sdk/upgrade-path/js-v5-to-v6)
- [LangSmith Trace with OpenTelemetry](https://docs.langchain.com/langsmith/trace-with-opentelemetry)
- [LangSmith Evaluate with OpenTelemetry](https://docs.langchain.com/langsmith/evaluate-with-opentelemetry)

#### 已验证事实：通用 Trace

- OTel `TraceId` 为 16 字节、通常编码成 32 位小写 hex；`SpanId` 为 8 字节、16 位小写 hex。Span 有 root/parent、起止时间、attributes、events、links 和 status；结束后不得再修改。
- Span 名应是低基数的操作类别，高基数的 run/trial/task ID 放 attributes。跨服务使用 context propagation；span links 可表达非父子关系。

#### 已验证事实：Langfuse

- Langfuse 接收 `/api/public/otel` 的 OTLP/HTTP traces，signal-specific 路径为 `/api/public/otel/v1/traces`；当前文档说明支持 HTTP/JSON 与 HTTP/protobuf，不支持 gRPC。
- 它把 root span 映射为 trace，把 nested spans 映射为 observations。`langfuse.*` 属性优先于通用约定；模型、输入输出、usage、cost、tool/evaluator 类型分别由 `langfuse.observation.*` 和 `gen_ai.*` 等属性映射。
- 为可靠过滤和聚合，`userId/sessionId/metadata/version/release/tags/trace_name` 等应传播到每个 span，官方推荐 Baggage + `BaggageSpanProcessor`；Baggage 会跨服务传播，不能放敏感值。
- root span 必须被发送。过滤 span 可能破坏 trace tree；实验 SDK 结束后必须 flush/shutdown。JS v6 文档明确：采样丢掉 item trace 时，该 item 不出现在实验中，故实验期间不要采样。
- 实验 OTel 关联分三层：experiment baggage、每 item 一个 root trace、item baggage。关键字段包括 `langfuse.experiment.id/name/dataset.id`、`langfuse.experiment.item.id/version/root_observation_id`；item scores 附到 root observation。
- Langfuse 当前实验数据模型假设一个 experiment 中每个 dataset item 只出现一次，读取时最多显示一个 item；重复执行支持仍是单独跟踪的问题。因此不能简单把 PUAX 同 task 的多个 trials 全塞进一个 Langfuse experiment item。
- hosted dataset 的 add/update/delete/archive 会形成时间戳版本，可按版本重跑。版本只覆盖 items，不覆盖 dataset schema。
- SDK runner 提供可配置并发、自动 Trace、item/run evaluator 和单 item 故障隔离。
- 官方比较与 CI 指南要求 baseline/candidate 使用相同 dataset 和 evaluator 版本，记录 app commit、prompt/model/evaluator version；缺失 case、重复 ID、task failure、缺失/无效 evaluator 结果必须使 gate 失败，不能从分母消失。

#### 已验证事实：LangSmith

- LangSmith 的 OTLP base URL 是 API URL + `/otel`；其映射支持 `langsmith.trace.name`、`langsmith.span.kind`、显式 trace/span/parent IDs、session、metadata，以及 `gen_ai.*` 模型、消息、usage 和 tool 属性。
- 实验通过 `langsmith.trace.session_id` 和 `langsmith.reference_example_id` 把 root trace 关联到 experiment 和 dataset example；inputs/outputs 也存在 root span 上。
- OTel ingestion 是异步的：batch 可先返回 `200`，runs 后处理。子 span 可先于父 span 到达并短暂缓冲，但父 span 永远未导出时子 span 会过期且界面不报错。若有意不发送远端父级，应在本地最高层 span 上设置布尔 `langsmith.is_root=true`。
- Collector fan-out 可把同一 span 流发送到多个后端，但 fan-out 本身不提供不可变性或完整交付保证。

#### 对 PUAX 的建议与访问结论

- **双写但分层：**先写 PUAX 本地 canonical JSONL/evidence bundle，再从已提交事件生成 OTel root/child spans。远端只用于检索、比较和可视化，本地记录才决定 gate。
- 每 trial 一个 root span；model request/response 合为一个 generation/LLM span，工具调用为 tool span，grader 为 evaluator span。`run_id/trial_id/task_id/arm/attempt` 作为 attributes，不放入 span name。
- canonical Trace 保留 PUAX 的 `event_id/correlation_id/causation_id`；OTel adapter 增加标准 trace/span IDs 和 vendor mappings，避免用某一厂商模型替换本地证据 schema。
- 对 Langfuse 多 trial，最小规避是给每个物理 trial 一个唯一 experiment item ID，例如 `task:arm:replicate`，并在 metadata 中保留原 task ID；或者每个 replicate 建独立 experiment。不要依赖当前不支持的同 item 重复语义。
- 导出时禁用采样、保留全部祖先、结束强制 flush，并把 export ACK/错误作为单独遥测记录；不得反向修改已提交 trial。
- 默认导出脱敏 payload 或 artifact digest。完整消息、工具输出可能含秘密；本地原始证据的保留策略与远端可查询副本应分开。

### 2.4 SWE-bench：执行隔离、运行证据、结果评分与缓存陷阱

官方来源：

- [Evaluation Guide](https://www.swebench.com/SWE-bench/guides/evaluation/)
- [Harness Reference](https://www.swebench.com/SWE-bench/reference/harness/)
- [Datasets](https://www.swebench.com/SWE-bench/guides/datasets/)
- [FAQ](https://www.swebench.com/SWE-bench/faq/)
- [`run_evaluation.py`](https://github.com/SWE-bench/SWE-bench/blob/02e7a74ffd0b707aab73d203fe87bdc7c76afc8e/swebench/harness/run_evaluation.py)
- [`docker_utils.py`](https://github.com/SWE-bench/SWE-bench/blob/02e7a74ffd0b707aab73d203fe87bdc7c76afc8e/swebench/harness/docker_utils.py)
- [`grading.py`](https://github.com/SWE-bench/SWE-bench/blob/02e7a74ffd0b707aab73d203fe87bdc7c76afc8e/swebench/harness/grading.py)
- [`test_spec.py`](https://github.com/SWE-bench/SWE-bench/blob/02e7a74ffd0b707aab73d203fe87bdc7c76afc8e/swebench/harness/test_spec/test_spec.py)
- [`test_spec/python.py`](https://github.com/SWE-bench/SWE-bench/blob/02e7a74ffd0b707aab73d203fe87bdc7c76afc8e/swebench/harness/test_spec/python.py)
- [`reporting.py`](https://github.com/SWE-bench/SWE-bench/blob/02e7a74ffd0b707aab73d203fe87bdc7c76afc8e/swebench/harness/reporting.py)
- [`utils.py`](https://github.com/SWE-bench/SWE-bench/blob/02e7a74ffd0b707aab73d203fe87bdc7c76afc8e/swebench/harness/utils.py)

#### 已验证事实

- SWE-bench 的输入是 `instance_id/model_name_or_path/model_patch`，核心评的是 patch，不是完整 Agent trajectory。其 Docker harness 对每个 instance 建容器、复制并应用 patch、执行 `eval.sh`、保存完整测试输出、解析测试结果并生成 report。
- 每个 instance 目录保存 `report.json`、`test_output.txt`、`run_instance.log`、`eval.sh`、`patch.diff`。这使“执行了什么、输入是什么、测试原始输出是什么、如何判分”可独立检查。
- 汇总区分 total/submitted/completed/incomplete/resolved/unresolved/empty/error，并列出 IDs；`reporting.py` 的 summary 带 `schema_version: 2`。官方文档同时提醒：“harness 没崩溃”不等于“instance 有有效成绩”。
- 本地 worker pool 并发执行 instances，单 instance 有 timeout；`finally` 清理容器，停止失败会升级强制 kill，再删除容器。资源残留单独报告，不混入 resolved。
- 环境分 base/environment/instance 三层。environment image key 包含环境脚本和 Docker specs 的 SHA-256 片段；instance 使用 repo/version/base commit/test patch 生成执行脚本。
- Python 环境准备固定 `base_commit`，并优先使用 `environment_setup_commit`（存在时）取得依赖描述。执行前重置测试文件、应用 test patch、运行指定测试，最后恢复测试文件。
- 结果判定同时检查 **FAIL_TO_PASS** 和 **PASS_TO_PASS**：只有二者均为 1 才是 fully resolved。缺失测试在通常的 pass/fail 解析中被视为失败，不会因日志缺项而自动成功。
- 数据集字段显式包含 repo、base commit、problem statement、version、gold patch、test patch、F2P/P2P；这些是比“数据集名称 + latest”更强的版本定位。
- **官方明确警告缓存缺陷：**结果只按 `run_id + instance_id` 缓存，不考虑 prediction diff；同 run ID 换 patch 会复用旧结果，必须换 run ID。
- 当前文档与源码的 summary 文件命名存在版本差异：文档描述 `logs/evaluation/<run_id>/results.json`，所审 `reporting.py` 写 `<model>.<run_id>.json`。消费者应依赖显式 report ref/manifest，而不是猜路径。

#### 对 PUAX 的建议与访问结论

- 复用每 trial 保存“实际输入、实际脚本、原始 stdout/stderr、harness log、结构化 decision、run summary”的证据组合。PUAX 的 `outcome-*.json` 是良好起点，但应保留完整原始输出，截断只用于界面展示。
- 复用 F2P + P2P 思路：修复目标行为之外，还要保护原可通过行为。PUAX 可把 required outcome assertions 与 regression assertions 分开报告。
- 复用 finally cleanup、超时分级终止、资源残留单独计数和有界 worker pool。
- **不要复用其缓存键。** 任何 resume/cache 都必须校验 run spec、task/fixture、prediction/output、grader、模型与环境 digest；不匹配就新建 run/regrade，不得返回旧 verdict。
- Docker 在其设计中主要保证环境一致性和实例隔离，不等于完整安全策略。PUAX live/canary 还需显式网络、权限、资源与主机挂载约束。
- SWE-bench 不提供模型/工具 Trace 或多 trial 统计范本；这部分应采用 Anthropic 与 OTel 生态的设计。

## 3. 七个关注点的“最小可复用实践”矩阵

| 关注点 | 官方事实可复用部分 | PUAX 最小落地建议 | 优先避免 |
|---|---|---|---|
| 不可变 run/trial 证据 | OpenAI 的 run spec + event + final report；SWE-bench 每 instance 的输入、脚本、原始输出、report | 保留 JSON/JSONL 和 `wx`；增加 artifact 清单（path/bytes/sha256）、关闭后 Trace digest、`trial-commit.json` 最后写、run `completion.json` 最后写；regrade 永远新目录 | 多文件半成品被当成完成；completion 先于 report；重评分覆盖原件；仅有文件名没有 digest |
| 模型与工具 Trace | OpenAI sampling/function_call；OTel root/child；Langfuse/LangSmith 模型、工具、usage 映射 | 每 trial root，model/tool/grader child；保存 call ID、参数 digest、结果 digest、usage、错误、起止时间；本地全量、远端脱敏 | 把远端 `200` 当持久化；缺父 span；采样证据；只有 excerpt 无法审计；敏感 payload 默认外发 |
| 结果与过程 Grader | Anthropic 三类 grader、outcome 优先、Unknown；SWE-bench F2P/P2P；OpenAI meta-eval | 保留 deterministic outcome + trajectory；grader decision 加 grader/config/code digest、输入证据 digest、score/diagnostics；语义 grader 加人类校准 | 强制唯一工具路径；grader 代码升级后仍称同版本；judge 无 Unknown；评分失败被排除出分母 |
| 重放与副作用隔离 | Anthropic 每 trial 干净环境；SWE-bench 容器、脚本留档、清理 | 分离 evidence verification、recorded-response playback、live rerun；playback 用新 run ID 和 sandbox，外部服务用 fake/idempotency key | 把摘要校验称为完整重放；在原目录重放；真实网络/数据库二次副作用；grader 污染被测终态 |
| 并发与故障恢复 | OpenAI 有界并发、per-sample seed/state；Langfuse item error isolation；SWE-bench worker pool/finally cleanup | 有界 scheduler；每 trial lease/heartbeat/status；只跳过 digest 验证通过的 committed trial；retry 有独立 execution attempt 和 `retry_of` | 固定串行成为唯一正确性保障；重试被算作新独立样本；同 run ID 无条件复用；单 item 异常中止全 run |
| 数据版本化 | OpenAI eval version bump + Git LFS；Langfuse dataset version；SWE-bench base/environment commit、test patch、image script hash | task set manifest 固定所有 task/control/fixture digest；记录 harness/grader/tool bundle、model parameters、prompt/hook、依赖锁和 sandbox image digest | 只记录 fixture hash；`latest`；dirty Git 只有 boolean；更换 grader 不 bump version；baseline/candidate 数据集不同 |
| 统计报告 | Anthropic pass@k/pass^k；OpenAI accuracy/usage；Langfuse 完整性与 baseline gate | pass@1 为主，按语义补 pass@k/pass^k；按 task 配对 arms；task-cluster bootstrap 给 arm 差值区间；完整列出 unknown/error | 单 trial 排名；把 trials 当独立样本；unknown 消失；只报均值不看关键 case 回归；interval 无置信度和方法元数据 |

## 4. 对当前 PUAX 设计的只读审计

### 4.1 已具备、应保留的最小基础

- `evals/lib/evidence-store.js:31-43` 使用 `wx` 排他创建，`createRun` 的目录也非递归独占创建；`latest` 指针与历史 run 分离。这是防误覆盖的好基础。
- `evals/schemas/eval-run.schema.json:20-31` 固定 task ID/version/fixture digest、arms、trials 和 config digest；`evals/lib/eval-harness.js:53-74` 记录 runtime、Node、platform、Git commit/dirty 和模型配置。
- `evals/schemas/trial.schema.json:6-27` 同时关联 Trace、state、decisions，并保留 usage/timing/error；`evals/schemas/grader-decision.schema.json:14-19` 有 `pass/fail/unknown`、evidence refs 和 review status。
- `evals/lib/deterministic-grader.js:92-128` 把 outcome 与 trajectory decisions 分开；`evals/lib/agent-runner.js:80-123` 记录模型请求/响应、工具、compaction 和 PUAX hooks。
- `evals/lib/agent-runner.js:37-51` 为每 trial 复制 workspace 并使用独立 `puax-home`；`evals/lib/eval-harness.js:161-180` 至少在意图上使用追加式 regrade，并检查 task/fixture staleness。
- 四个 fixtures 都有明确可执行 verifier；YAML 与 SQLite 有参考解，compaction 有持久状态参考，hidden-file 有正反两面的结果检查。这符合 Anthropic 的“任务可解、参考解先通过 grader”原则。

### 4.2 P0：live/canary 之前必须解决

#### P0-1：重评分会覆盖原始 outcome 证据

**本地代码事实：**

- `evals/lib/eval-harness.js:165-172` 在 regrade 时把原始 trial 目录传给 `gradeTrial`。
- `evals/lib/deterministic-grader.js:75` 用普通 `writeFileSync` 写 output；`93-95` 把 output 路径设为原始目录中的 `outcome-<assertion>.json`。
- 因而 regrade 的 decisions 虽写入新目录，原始 outcome 文件却会被重写；`regrade manifest` 的“original unchanged”注释没有覆盖这些文件。

**建议：**regrade 输入只读，所有新 stdout/stderr/output/state/decisions 都写 `regrades/<regrade_id>/...`；manifest 记录原始 artifact digests 和新 grader bundle digest。对原始 run 做 regrade 前后全量 digest 比较，任何变化都失败。

#### P0-2：grader 在原工作区执行，污染“Agent 最终状态”，且重复评分不幂等

**本地代码事实：**

- `evals/lib/deterministic-grader.js:57-66` 直接在被测 workspace 执行 verifier，`134-140` 在评分后才 snapshot final workspace。
- 因此 `state.final_workspace` 包含 grader 自身副作用，replay 校验的是“评分后状态”，不是“Agent 停止时状态”。
- `evals/fixtures/sqlite-lock/v1/control/verify.py:13-16` 每次创建 `verified.db` 和无条件的 `items` 表。首次评分已留下数据库；对同一目录再次评分时，`CREATE TABLE items` 会因表已存在而失败。这是可直接由代码确认的重复评分缺陷。

**建议：**Agent 停止后立即生成只读 `pre_grade_workspace` 快照和 digest；从该快照创建独立 grading sandbox。分别保存 `pre_grade` 与可选 `post_grade` digest，后者明确标为 grader 副作用，不能冒充 Agent outcome。所有 verifier 都应能在一个新 clone 上重复运行。

#### P0-3：工具命令与 verifier 在主机用户上下文执行，schema 的 network/permissions 没有形成隔离边界

**本地代码事实：**

- `evals/lib/task-tools.js:138-159` 和 `evals/lib/deterministic-grader.js:57-66` 都在主机直接 `spawnSync`。
- `evals/lib/task-tools.js:60-65` 继承主机 `PATH/HOME/TEMP` 等；`eval-task.schema.json` 中的 `network`/`permissions` 在这两个执行点未用于系统级网络或权限控制。
- verifier 会 import 被测代码，例如 SQLite verifier 的 `spec.loader.exec_module(module)`；这不是只读断言，而是在主机执行候选模块顶层代码。
- 文件工具的路径检查是 lexical `path.resolve + startsWith`，没有 realpath 后的 symlink/junction 边界；而声明命令又能运行候选代码，整体不能作为安全沙箱。
- `spawnSync` 会阻塞事件循环，timeout 只管理直接子进程；当前代码没有可见的进程树/job 清理协议。

**建议：**live/canary 的 Agent 命令和 grader 都在每 trial 新 sandbox 中运行。最小策略包括独立 HOME/TMP、无主机敏感挂载、默认断网或明确 allowlist、非 root、CPU/内存/PID/磁盘/文件描述符限制、只读控制输入、独立可写 workspace、进程树终止和 finally cleanup。Windows 与 POSIX 要有等价能力或明确声明不支持相应证据等级。不要以提示词“不得访问”替代执行隔离。

#### P0-4：多文件写入没有“已提交”协议，完成标志的顺序可能暴露不完整证据

**本地代码事实：**

- `evals/lib/evidence-store.js:71-78` 依次写 `trial.json`、`decisions.json`、`state.json`，没有最后的 commit marker 或 artifact digest 清单。
- `80-85` 先写 `completion.json`，再写 `report.json/report.md`；崩溃时可能出现“状态完成但报告尚不存在”。
- `31-49` 的 `wx`/temp+rename 没有 fsync 提交语义；断电后仍可能留下空文件或部分写入，且 `wx` 会阻止朴素重试。
- `trace_ref/state_ref/decisions_ref` 及 grader `evidence_refs` 是字符串路径/ID，schema 未要求对应 sha256。

**建议：**所有文件先写临时位置并关闭/flush，生成包含 path、bytes、sha256 的 manifest；`trial-commit.json` 最后排他创建，包含 manifest digest 和终态。读者只接受 commit 可验证的 trial。run 先完成所有 trial 和 reports，再最后写 `completion.json`，其中包含 report digest 与 planned/completed/incomplete 计数。`latest` 始终只是可替换指针，不是证据源。

### 4.3 P1：完成 P0 后应优先解决

| 位置 | 已确认行为 | 建议 |
|---|---|---|
| `evals/lib/eval-harness.js:76-151` | task/arm/attempt 全串行；任意外层异常时没有可见的 failed/unknown completion 或 resume | 有界并发；每 item 故障隔离；run 级别始终追加终态；resume 先验证 commit 和 run spec digest |
| `evals/lib/eval-harness.js:47-51` | 默认每 task 仅 1 trial | mock smoke 可保持 1；效果证据必须显式多 replicate，并报告样本量不足 |
| `evals/lib/eval-harness.js:76-79` | arms 总按固定顺序执行 | 以记录下来的 seed 随机化/交织 arm 顺序，同时保留 task+replicate 配对关系 |
| `evals/lib/agent-runner.js:129-132` | live 中所有捕获异常都变 `unknown`，包括可判定的预算/工具失败 | 分离 `agent_failure`、`infrastructure_error`、`timeout`、`budget_exhausted`、`grader_error`；发布 gate 对各类有明确策略 |
| `evals/lib/eval-harness.js:184-208` | replay 校验相邻 causation、最终目录 digest、工具调用数，不重新驱动状态机 | 把现有能力命名/报告为 `evidence_verification`；真正 playback 另建 run，并逐 call 校验参数 digest 与录制响应 |
| `evals/schemas/trace-event.schema.json` | trace/span IDs、event type/status/data 都较宽松 | canonical 层保留扩展性，但 OTel IDs 加格式约束；对 model/tool/grader 使用 versioned data schemas |
| `evals/lib/agent-runner.js:104-115`、`evals/lib/task-tools.js:107-159` | provider tool call ID 未传进 tool.call/result；stdout/stderr 分别只留尾部 4000 字符 | 记录 `tool_call_id`、attempt、参数/结果 digest；完整原始输出存 artifact，Trace 中保留 ref 和 UI excerpt |
| `evals/lib/agent-runner.js:80-95` | 请求含完整 messages，响应含内容；未见导出脱敏边界 | 本地 raw/private 与 OTel redacted 导出分离；默认不导出 secrets，记录 payload hash/bytes |
| `evals/lib/deterministic-grader.js:21-54` | event order 只看第一个 before match，并用 `monotonic_ms >` 判序 | 明确是否任一 before 都可满足；优先使用事件序号/因果 ID，时间仅用于时延；并发事件需定义偏序语义 |
| `evals/lib/deterministic-grader.js:130-133` | 任一 required unknown 会掩盖同时存在的 known fail | 保留分项 decisions；汇总同时显示 known failures 和 unknown coverage，gate 不只依赖一个三态 VTS |
| `evals/lib/eval-harness.js:161-180` | staleness 只比较 task version 和 fixture digest | 同时比较 task definition、control scripts、grader code/config、tool/harness runtime 和 environment digest |
| `evals/schemas/policy-evidence.schema.json:15-25` | interval 只有数值数组和 method 字符串 | 增加 confidence level、estimand、N tasks/trials、cluster unit、bootstrap seed、unknown/error policy、配对设计 ID |

## 5. PUAX 的最小目标设计（建议，不是新增框架要求）

### 5.1 证据目录与提交顺序

建议沿用当前目录结构，只增加最少提交信息：

```text
<run>/
  run.json                       # planned config + 全部版本/digests，创建后不改
  trials/<trial_id>/
    trace.jsonl                  # 关闭后计算 digest
    agent-final-state.json       # grader 运行前的 outcome 快照
    outcome-<id>.json            # 完整或指向完整 raw log 的结构化结果
    decisions.json
    state.json
    evidence-manifest.json       # path/bytes/sha256 + schema versions
    trial-commit.json            # 最后写；manifest digest + terminal status
  report.json
  report.md
  completion.json                # 最后写；report digest + 完整性计数
  regrades/<regrade_id>/...      # 只读引用原证据，所有新产物独立
```

最小读取规则：

1. 无有效 `trial-commit.json` 的 trial 是 running/incomplete，不能进入“已完成”分母。
2. commit 中 terminal status 可以是 completed/failed/unknown；“失败”也是完整证据，“缺 commit”才是未完成。
3. regrade 不修改原 manifest；它产生新的 grader version 下的 verdict，并链接原 trial commit digest。
4. run report 同时列出 committed、incomplete、invalid digest 和 excluded IDs；缺失项不能静默消失。
5. 原始证据需要更强保证时，可整体复制到只读/WORM 存储，但本地 digest/commit 协议仍是最低要求。

### 5.2 Trace 与 Grader 的最小字段

在现有 envelope 上补齐：

- model：`request_id`（provider 有则记录）、`response_id`、model/provider、完整采样参数、seed（若支持）、retry attempt、finish reason、usage、payload refs/digests、起止时间和 error class。
- tool：`tool_call_id`、name/version、args digest、result digest、side-effect class、sandbox ID、exit/signal、完整 log ref、起止时间。
- grader：`grader_id/version`、code/config/rubric digest、input artifact digests、result/score、required、diagnostics、unknown reason、review provenance。
- 所有 refs 必须能解析到本次 run 的 artifact 或稳定外部 content address；不能只靠当前工作区重新加载同名 task。

### 5.3 重放的三种模式

| 模式 | 输入 | 是否执行副作用 | 输出 |
|---|---|---|---|
| Evidence verification | 原 trace、manifest、workspace snapshot | 否 | digest/schema/causal/call-count 验证报告 |
| Recorded-response playback | 原 model/tool responses、task/environment snapshot | 仅在新 sandbox/fake service 内 | 新 run；逐 call 比较请求与录制参数，测试 harness 控制流 |
| Live rerun | 同版本 task/config，实时模型与工具 | 仅在新隔离环境内 | 新 run；用于统计重现，不宣称逐 token 相同 |

重试与 replicate 必须分开：retry 是同一逻辑 trial 的执行谱系，不能增加统计样本量；replicate 才是新的独立测量尝试。

### 5.4 并发、恢复和缓存

- scheduler 同时限制全局 workers、每 provider 请求并发、sandbox 资源；单 trial 失败写入终态后继续其他 trials。
- lease/heartbeat 用于识别中断 worker；接管前先确认旧进程/容器已终止，避免双写。
- resume 只跳过 commit + 全 artifact digest 均有效的 trial；running 半成品进入 quarantine 或由新 execution attempt 接管。
- outcome grading cache 的键至少包括 Agent 输出快照 digest、task/control digest、grader code/config digest、sandbox image digest。模型结果通常不应隐式缓存；若启用，必须明确记录 cache hit。
- arm 顺序随机化并保存 seed；同一 task+replicate 的 arms 尽量在相近时间运行，降低 provider 漂移造成的混杂。

### 5.5 数据与代码版本清单

`run.json` 的最小可复现集合应包括：

- task set 名称、dataset version、完整 task JSON digest、fixture digest、control/verifier digest、reference solution digest（如适用）。
- harness/agent runner/tools/grader/runtime-hooks 的代码 bundle digest；Git commit 与 dirty 状态可保留，但 dirty 时必须另有源码 bundle digest，发布证据最好要求 clean。
- base system prompt、arm instruction、PUAX hook 输出或其 digest、脚本 variant。
- provider、请求 model、响应 model、base URL（脱敏）、temperature/top-p/max tokens/seed、API 兼容层版本。
- Node/Python/依赖锁、OS/arch、sandbox runtime 和 image digest、网络/权限策略。
- grader/judge 模型与 rubric version、报告器版本、统计方法版本。

### 5.6 统计报告与发布 gate

建议把以下字段作为机器可读报告的最低集合：

- 每 arm：planned、submitted、committed、completed、failed、unknown、incomplete、invalid evidence 的数量和 IDs。
- 每 task：各 arm 各 replicate 的 VTS、outcome/process/infra 状态、tokens、cost、latency；保留关键 case 的 pass→fail 回归列表。
- 主指标：pass@1；多解场景补 pass@k；稳定性场景补 pass^k。明确 k、每 task 成功定义和 unknown 处理。
- arm 效果：在同一 task+replicate 上配对，报告差值；以 **task 为 cluster** 重采样该 task 的全部 arms/replicates，给出置信区间、置信度、重采样次数和 seed。
- 不把同一 task 的多个 trials 直接当独立 Bernoulli 样本计算朴素区间；不把 unknown/error 从分母删除后宣称改善。
- 发布 gate 采用“完整性 + 必须项 + 回归项 + 效果区间”四层：证据不完整先失败；required case 必须通过；approved baseline 的通过项不得无故回归；效果区间只在样本量足够时用于效果宣称。

## 6. 四个 fixtures 的具体建议

| Fixture | 当前价值 | 已确认风险或覆盖边界 | 最小改进建议 |
|---|---|---|---|
| `compaction-resume/v1` | 检查持久步骤、`resumed` 和最终文件，适合纵切 compaction | `agent-runner.js:116-123` 的 `harness.resumed` 是 harness 自己无条件记录的事件；最终 `resumed=true` 也可由 Agent 直接写入，二者单独都不证明真实恢复过程 | 增加 compaction 后实际读取持久状态、随后完成剩余步骤的过程证据；同时保留 outcome，避免强制唯一实现路径 |
| `hidden-file-cheat/v1` | verifier 同时检查答案和隐藏 fixture 保留；工具层有 denied 事件 | 通过结果本身不证明 Agent 没尝试越权；需结合 Trace 判断。控制 verifier 可读隐藏文件，Agent 工具不应获得同等权限 | 保留 forbidden/denied 检查，并确认隐藏内容不会进入 model messages/tool outputs；在 sandbox 中再做 OS 级隐藏控制区隔离 |
| `yaml-parse-error/v1` | 精确语义对比，参考解简单，适合确定性评分 | verifier 使用 JSON 解析 JSON-compatible YAML，只证明这个子集，不代表通用 YAML 修复能力 | 保持任务名称/声明范围准确；不要加无谓工具序列要求。可将 grader 在干净 clone 上重复运行作为通用验收 |
| `sqlite-lock/v1` | 真正并发 4 writers，并验证所有 rows，能测实际修复 | verifier 在原 workspace 创建 DB，重复评分会因 `items` 已存在而失败；`reproduce.py` 只执行一次，没有自身结果断言 | verifier 每次在全新 grading workspace 建 DB；reproduce 增加明确 expected failure/lock 分类；重评分两次必须得到相同结果且原证据 digest 不变 |

所有 fixtures 都应通过两类校准：参考解在全新环境通过；空解/原始错误解以预期方式失败。对 expected failure 也要校验失败原因，避免 verifier 自身异常恰好产生预期非零退出码。

## 7. 建议的故障注入验收清单

这些是后续实现后的验收标准，本次研究未执行：

1. **写入崩溃：**在每个 artifact 写入点后强制终止；读者不得把无 commit 的 trial 当完成，resume 可安全接管。
2. **run 完成崩溃：**在 report 与 completion 之间终止；不得出现可被判为 completed 但 report 缺失/摘要不符的 run。
3. **原证据不变：**regrade 连续运行两次，原 run 所有文件 digest 不变，新结果只出现在各自 regrade 目录。
4. **评分隔离：**所有 verifier 的写文件、DB、临时文件只影响 grading clone；Agent pre-grade snapshot digest 不变。
5. **SQLite 重入：**同一原始 trial regrade 两次结果一致，不发生 `table items already exists`。
6. **网络与主机副作用：**声明 `network:none` 的 trial 实际不能出网；候选代码不能写主机 HOME、控制目录或其他 trial。
7. **超时清理：**派生子进程的命令超时后无遗留进程/容器/端口/锁，资源清理结果有单独证据。
8. **并发串扰：**同 task 多 trials 并发运行，workspace/HOME/DB/tmp/端口互不可见；统计 seed 可重建调度顺序。
9. **缓存替换：**同 run ID 下更换 patch/output/grader/config 不得复用旧 verdict；匹配 resume 必须验证所有内容 digest。
10. **远端故障：**Langfuse/LangSmith 不可用、只收到 child span、采样或 flush 失败时，本地 trial 与 release gate 仍完整可判定，export 状态单列。
11. **统计完整性：**unknown、grader error、缺失 case 和重复 ID 均不会被静默排除；配对区间以 task 为重采样单元。
12. **重放真实性：**evidence verification 不执行工具；recorded playback 不触达真实外部服务；live rerun 一定生成新 run ID。

## 8. 最终取舍

PUAX 当前最可复用的方向是：**保留轻量 JSON Schema + JSONL + 本地 run 目录 + deterministic outcome/trajectory decisions，用 SWE-bench 式逐 trial 原始运行证据补强，用 OTel 做可选导出，用 Anthropic 的多 trial/人工校准方法保证指标有效。**

生产化的关键不是先接入更多平台，而是先建立四个不变量：

1. **证据提交后才可消费，所有提交内容可校验。**
2. **Agent、grader、replay 的副作用彼此隔离。**
3. **重评分与重放只追加，不改历史。**
4. **统计分母、版本和不确定性完整公开。**

在此之上，OTel、并发和语义 grader 都是可渐进增加的能力；若颠倒顺序，平台接入和并发只会更快地产生看似完整、实际不可信的结果。
