# PUAX 形式化验证

- 标准化终审汇总报告与全仓隐式状态机盘点表见 [`docs/tla/README.md`](../docs/tla/README.md)。
- 工具版本与 SHA-256：`tla2tools.lock.json`。
- `CurrentProvenance` 必须产生一步 `EvolveSuccess` 预期反例；它不是目标通过的规格。
- `TargetProvenance`、`ContractEvidence`、`SessionTick` 必须在公开有限配置内通过。
- Eval Harness 另有 `EvalEvidence`、`EvalRegrade`、`EvalReaper` Target 模型；对应 Baseline 分别必须产生跨 Run 接受、未验证 HEAD 假成功和未到期回收反例。`EvalReaper` 同时检查有限故障模型下的最终回收活性。
- 反例与通过结果分开；模型未运行、超时或工具缺失不得计为 PASS。

```bash
TLA2TOOLS_JAR=/path/to/tla2tools.jar node formal/run-tlc.js --suite pr
```

模型只证明所写有限配置内的性质，不证明实现自动符合规格。实现侧回归位于 `puax-mcp-server/test/core/adversarial-tools.test.ts`、`outcome-settlement.test.ts`、`storage-safety.test.ts` 与 `evals/test-eval-*.js`。

| Baseline 反例 | 实现回归 | 资产 |
|---|---|---|
| 跨 Run 复制后 Accept | `cross-run trial replay is rejected before completion` | `conformance/EvalEvidence.counterexample.json` |
| 无效重判仍 Publish 成功 | `invalid regrade recovery and metadata cannot return success` | `conformance/EvalRegrade.counterexample.json` |
| 未到期容器被 Reap | Docker 超时与 worker SIGKILL 回收 | `conformance/EvalReaper.counterexample.json` |
