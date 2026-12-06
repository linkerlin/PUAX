# PUAX 形式化验证

- 工具版本与 SHA-256：`tla2tools.lock.json`。
- `CurrentProvenance` 必须产生一步 `EvolveSuccess` 预期反例；它不是目标通过的规格。
- `TargetProvenance`、`ContractEvidence`、`SessionTick` 必须在公开有限配置内通过。
- 反例与通过结果分开；模型未运行、超时或工具缺失不得计为 PASS。

```bash
TLA2TOOLS_JAR=/path/to/tla2tools.jar node formal/run-tlc.js --suite pr
```

模型只证明所写有限配置内的性质，不证明实现自动符合规格。实现侧回归位于 `puax-mcp-server/test/core/adversarial-tools.test.ts`、`outcome-settlement.test.ts` 和 `storage-safety.test.ts`。
