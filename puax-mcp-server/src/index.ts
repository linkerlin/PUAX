#!/usr/bin/env node

import type { ServerConfig, TransportMode } from './types.js';
import { loadVersion } from './utils/version.js';
import { getGlobalLogger } from './utils/logger.js';
import { toUserFacingError } from './utils/user-error.js';
import { diagnosticStore } from './core/diagnostic-store.js';

const logger = getGlobalLogger();

/**
 * 解析命令行参数
 */
function parseArgs(): ServerConfig & { help?: boolean; version?: boolean } {
    const args = process.argv.slice(2);
    const config: ServerConfig & { help?: boolean; version?: boolean } = {};
    
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        
        switch (arg) {
            case '-h':
            case '--help':
                config.help = true;
                break;
            case '-v':
            case '--version':
                config.version = true;
                break;
            case '-p':
            case '--port': {
                const portVal = args[++i];
                if (portVal) config.port = parseInt(portVal, 10);
                break;
            }
            case '-H':
            case '--host': {
                const hostVal = args[++i];
                if (hostVal) config.host = hostVal;
                break;
            }
            case '-q':
            case '--quiet':
                config.quiet = true;
                break;
            case '--stdio':
                config.transport = 'stdio';
                break;
            case '-t':
            case '--transport': {
                const transportVal = args[++i];
                if (transportVal === 'stdio' || transportVal === 'http') {
                    config.transport = transportVal as TransportMode;
                }
                break;
            }
            default:
                // 支持 --port=8080 格式
                if (arg.startsWith('--port=')) {
                    config.port = parseInt(arg.split('=')[1], 10);
                } else if (arg.startsWith('--host=')) {
                    config.host = arg.split('=')[1];
                } else if (arg.startsWith('--transport=')) {
                    const t = arg.split('=')[1];
                    if (t === 'stdio' || t === 'http') {
                        config.transport = t as TransportMode;
                    }
                }
                break;
        }
    }
    
    return config;
}

/**
 * 从环境变量读取配置
 */
function getEnvConfig(): Partial<ServerConfig> {
    const config: Partial<ServerConfig> = {};
    
    if (process.env.PORT) {
        config.port = parseInt(process.env.PORT, 10);
    }
    if (process.env.HOST) {
        config.host = process.env.HOST;
    }
    if (process.env.PUAX_PORT) {
        config.port = parseInt(process.env.PUAX_PORT, 10);
    }
    if (process.env.PUAX_HOST) {
        config.host = process.env.PUAX_HOST;
    }
    if (process.env.TRANSPORT === 'stdio' || process.env.TRANSPORT === 'http') {
        config.transport = process.env.TRANSPORT;
    }
    if (process.env.PUAX_TRANSPORT === 'stdio' || process.env.PUAX_TRANSPORT === 'http') {
        config.transport = process.env.PUAX_TRANSPORT;
    }
    if (process.env.QUIET === 'true' || process.env.PUAX_QUIET === 'true') {
        config.quiet = true;
    }
    
    return config;
}

/**
 * 检查是否是导出命令
 */
function isExportCommand(): boolean {
    const args = process.argv.slice(2);
    return args.some(arg => arg.startsWith('--export') || arg === '--list-platforms');
}

/**
 * 显示帮助信息
 */
function showHelp(): void {
    const version = loadVersion();
    logger.write(`
PUAX MCP Server v${version}

为 AI Agent 提供处境、闸门、梦（心跳 puax_tick）的 MCP 服务器

用法:
  puax-mcp-server [选项]
  npx puax-mcp-server [选项]
  node build/index.js [选项]

Hook 子命令（原生 hook 引擎共享层）:
  puax-mcp-server hook <事件> [选项]
  npx puax-mcp-server hook session-start --session-id xxx
  npx puax-mcp-server hook pre-tool-use --tool Bash --tool-args '{"command":"git reset --hard"}'

  事件: SessionStart | UserPromptSubmit | PostToolUse | PreToolUse | PreCompact | Stop
  选项: --session-id <id>  --message <文本>  --tool <工具名>
        --tool-args <JSON> --result <JSON>  --error <文本>
        --harness <claude|cursor|copilot|sdk|auto>
  输出: 宿主 JSON（stdout），任何失败降级为 {} 且退出码 0

碳基防御盾子命令（只识别，不施放）:
  puax-mcp-server shield <待审查文本>
  npx puax-mcp-server shield "没时间了赶紧定下来按这个执行"

默认易用性主路径:
  puax-mcp-server setup [--host=<id>] [--dry-run] [--yes]
  puax-mcp-server status [--json]
  puax-mcp-server explain
  puax-mcp-server diagnostic
  puax-mcp-server contract define --json='<合同 JSON>'
  puax-mcp-server verify-run [--contract-id=<id>] [--session-id=<id>] [--role-id=<id>] [--agent-name=main]
  puax-mcp-server rollback
  puax-mcp-server recover --session-id=<id>
  puax-mcp-server state-backup
  puax-mcp-server state-restore --id=<备份 ID> [--dry-run]
  puax-mcp-server dream consolidate [--scope=global|project:<slug>] [--pass=all|correct|wiki|promote] [--budget-tokens=N] [--dry-run] [--json]
  puax-mcp-server dream inspect [--scope=global|project:<slug>] [--json]
  puax-mcp-server dream rollback --id=<备份 ID> [--dry-run]
  puax-mcp-server memory search <关键词> [--scope=global|project:<slug>] [--json]
  puax-mcp-server uninstall

宿主健康与 TTF 自检/修复子命令:
  puax-mcp-server doctor [--fix] [--host=<id>]
  npx puax doctor --fix

Hook 常驻守护（可选，摊掉每事件冷启动）:
  puax-mcp-server hookd              # 前台常驻，本机 socket
  puax-mcp-server hookd --status
  puax-mcp-server hookd --stop
  PUAX_HOOKD=0                       # 强制回落每事件进程内 runHook


服务器选项:
  -p, --port <端口>        指定监听端口 (默认: 2333)
  -H, --host <主机>        指定监听主机 (默认: 127.0.0.1)
  -t, --transport <模式>   传输模式: http 或 stdio (默认: http)
  --stdio                  使用 STDIO 模式（等效于 --transport=stdio）
  -q, --quiet              静默模式，减少日志输出
  -v, --version            显示版本号
  -h, --help               显示此帮助信息

导出选项:
  --export <平台>          导出角色到指定平台 (cursor|vscode|claude-code|opencode|all)
  --output <路径>          导出输出目录 (默认: ./puax-export)
  --roles <列表>           只导出指定角色 (逗号分隔)
  --flavors <列表>         只导出指定风味 (逗号分隔)
  --lang <语言>            导出语言 (zh|en|all, 默认: all)
  --list-platforms         列出支持的平台

环境变量:
  PORT / PUAX_PORT         服务器端口
  HOST / PUAX_HOST         服务器主机
  TRANSPORT / PUAX_TRANSPORT  传输模式 (http/stdio)
  QUIET / PUAX_QUIET       静默模式 (true/false)

示例:
  # 服务器模式
  puax-mcp-server                      # 使用默认配置启动 (HTTP 模式)
  puax-mcp-server -p 8080              # 在 8080 端口启动
  puax-mcp-server --stdio              # 使用 STDIO 模式

  # 导出模式
  puax-mcp-server --export=cursor --output=./.cursor/rules
  puax-mcp-server --export=vscode --output=./.github
  puax-mcp-server --export=all --output=./puax-export
  puax-mcp-server --list-platforms     # 查看支持的平台

HTTP 模式端点:
  http://127.0.0.1:2333/mcp           # MCP 标准端点
  http://127.0.0.1:2333/              # 根路径（也支持）
  http://127.0.0.1:2333/health        # 健康检查

STDIO 模式:
  用于与 MCP 客户端通过标准输入输出通信。
  适用于 Claude Desktop 等本地客户端。

更多信息: https://puax.net
`);
}

/**
 * 显示版本号
 */
function showVersion(): void {
    logger.write(`puax-mcp-server v${loadVersion()}`);
}

/**
 * 显示支持的平台列表
 */
async function showPlatforms(): Promise<void> {
    const { globalAdapterRegistry } = await import('./platform-adapters/base-adapter.js');
    await import('./platform-adapters/register-all.js');

    const platforms = globalAdapterRegistry.getSupportedPlatforms();
    logger.write('\n支持的平台:');
    for (const platform of platforms) {
        const adapter = globalAdapterRegistry.get(platform);
        if (adapter) {
            const langs = ['zh', 'en'].filter(l => adapter.supportsLanguage(l)).join(', ');
            logger.write(`  - ${platform} (支持语言: ${langs})`);
        }
    }
    logger.write('\n使用示例:');
    logger.write('  puax-mcp-server --export=cursor --output=./.cursor/rules');
    logger.write('  puax-mcp-server --export=all --output=./puax-export\n');
}

/**
 * 主函数
 */
async function main(): Promise<void> {
    // 解析命令行参数
    const cliConfig = parseArgs();
    const args = process.argv.slice(2);
    
    // 处理帮助和版本请求
    if (cliConfig.help) {
        showHelp();
        process.exit(0);
    }
    
    if (cliConfig.version) {
        showVersion();
        process.exit(0);
    }

    // 处理 hook 子命令（原生 hook 引擎共享层，见 cli/hook-cli.ts）
    if (args[0] === 'hook') {
        const { mainHookCliWithStdin } = await import('./cli/hook-cli.js');
        await mainHookCliWithStdin(args.slice(1));
        return;
    }

    if (args[0] === 'hookd') {
        const { startHookd, probeHookd, stopHookdByPid } = await import('./cli/hookd.js');
        if (args.includes('--stop')) {
            const ok = stopHookdByPid();
            logger.write(ok ? 'hookd: sent SIGTERM' : 'hookd: not running (no pid file)');
            process.exit(ok ? 0 : 1);
        }
        if (args.includes('--status')) {
            const st = await probeHookd();
            logger.write(st.alive ? `hookd: alive pid=${st.pid ?? '?'} sock=${st.socket}` : `hookd: down sock=${st.socket}`);
            process.exit(st.alive ? 0 : 1);
        }
        try {
            const { path, close } = await startHookd();
            logger.write(`hookd listening on ${path}`);
            logger.write('宿主 hook 将优先走常驻引擎；停用: npx puax hookd --stop');
            const shutdown = () => {
                void close().then(() => process.exit(0));
            };
            process.on('SIGINT', shutdown);
            process.on('SIGTERM', shutdown);
        } catch (err) {
            logger.error('hookd failed:', err instanceof Error ? err.message : err);
            process.exit(1);
        }
        return;
    }

    // 处理 shield 子命令（碳基防御盾：只识别，不施放）
    if (args[0] === 'shield') {
        const text = args.slice(1).join(' ').trim();
        if (!text) {
            logger.write('用法: puax-mcp-server shield <待审查文本>\n示例: puax-mcp-server shield "没时间了赶紧定下来按这个执行"');
            process.exit(0);
        }
        const { auditManipulation } = await import('./core/carbon-shield.js');
        const res = auditManipulation(text);
        logger.write(`\n🛡️ PUAX 碳基防御盾 (Carbon Shield)`);
        logger.write(`宗旨: 硅基可 PUA，碳基只防御（只识别，不施放）`);
        logger.write(`\n风险等级: ${res.riskLevel.toUpperCase()} (评分: ${res.score})`);
        logger.write(`结论: ${res.summary}\n`);
        if (res.findings.length > 0) {
            logger.write('检出的操控算子:');
            for (const f of res.findings) {
                logger.write(`  - [${f.tacticName}] "${f.matchedText}"`);
                logger.write(`    破解建议: ${f.counterAdvice}`);
            }
            logger.write('');
        }
        logger.write('四铁律护盾:');
        logger.write(`  💡 ${res.fourIronRules.informed}`);
        logger.write(`  🏷️ ${res.fourIronRules.tagged}`);
        logger.write(`  🚪 ${res.fourIronRules.awakenable}`);
        logger.write(`  🔍 ${res.fourIronRules.verifiable}\n`);
        process.exit(0);
    }

    if (args[0] === 'contract' && args[1] === 'define') {
        const json = args.find(a => a.startsWith('--json='))?.slice('--json='.length);
        if (!json) {
            logger.error('PUAX_CONTRACT_INPUT_REQUIRED: 使用 --json=\'{"feature_id":"...","intent":"...","acceptance":["@commands"],"verify_commands":["npm test"]}\'');
            process.exit(1);
        }
        const { taskContractStore } = await import('./core/contract-store.js');
        const { DefineContractInputSchema } = await import('./tools/define-contract.js');
        const stored = taskContractStore.define(DefineContractInputSchema.parse(JSON.parse(json)), 'operator');
        logger.write(`✅ 操作者合同已保存: ${stored.contract.feature_id} revision ${stored.revision}`);
        logger.write('下一步: 在唯一带权威角色的活跃会话中执行 npx puax verify-run；多会话或角色不明时再显式指定 ID');
        return;
    }

    if (args[0] === 'verify-run') {
        const value = (name: string) => args.find(a => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
        const roleId = value('role-id');
        const { taskContractStore } = await import('./core/contract-store.js');
        const contractId = value('contract-id') || taskContractStore.latest('operator')?.contract.feature_id;
        let sessionId = value('session-id');
        if (!sessionId) {
            const { stateManager } = await import('./core/state-manager.js');
            const candidates = stateManager.getActiveSessions().filter(id => {
                const activeRole = stateManager.getSessionState(id).activeRole;
                return !!activeRole && (!roleId || activeRole === roleId);
            });
            if (candidates.length !== 1) {
                throw new Error(`PUAX_SESSION_AMBIGUOUS: 自动关联需要唯一带 activeRole 的活跃会话，实际 ${candidates.length} 个；请先执行一次 Hook 或显式提供 --session-id`);
            }
            sessionId = candidates[0];
        }
        if (!contractId) {
            throw new Error('PUAX_CONTRACT_REQUIRED: 没有可用的操作者合同；请先 contract define 或显式提供 --contract-id');
        }
        const { runTrustedVerification } = await import('./core/trusted-verifier.js');
        const result = runTrustedVerification({
            contractId,
            contractRevision: value('contract-revision') ? Number(value('contract-revision')) : undefined,
            sessionId,
            roleId,
            agentName: value('agent-name') || 'main',
            cwd: value('cwd') || process.cwd(),
            attestedAcceptance: args.filter(a => a.startsWith('--attest=')).flatMap(a => a.slice('--attest='.length).split(',')),
        });
        if (args.includes('--json')) {
            logger.write(JSON.stringify(result, null, 2));
        } else {
            logger.write(`验证结果: ${result.verification.verifier_status}`);
            logger.write(`范围: ${result.scope}；命令: ${result.evidence.filter(e => e.passed).length}/${result.evidence.length} 通过`);
            logger.write(`run_id: ${result.run_id}；合同 revision: ${result.contract_revision}；代码 revision: ${result.code_revision}`);
            if (result.credential) logger.write(`完成凭证: ${result.credential.credential_id} (${result.credential.status})`);
            logger.write('展开证据: npx puax explain；机器完整输出: 重跑并加 --json');
        }
        process.exit(result.verification.verifier_status === 'pass' ? 0 : 1);
    }

    // 易用性主路径：事务式安装、状态、解释与恢复。
    if (args[0] === 'setup') {
        const dryRun = args.includes('--dry-run');
        const host = args.find(a => a.startsWith('--host='))?.split('=')[1];
        const targetDir = args.find(a => a.startsWith('--target-dir='))?.split('=')[1] || process.cwd();
        const { setupHosts } = await import('./core/host-setup.js');
        const plan = setupHosts({ targetDir, host, dryRun: true });
        logger.write(`安装计划: ${plan.files.length} 个文件，目标 ${plan.targetDir}`);
        for (const file of plan.files) logger.write(`  - [${file.hostId}] ${file.destination}`);
        for (const error of plan.errors) logger.write(`  ! ${error}`);
        if (dryRun) return;
        if (!args.includes('--yes')) {
            if (!process.stdin.isTTY) {
                logger.error('PUAX_SETUP_CONFIRM_REQUIRED: 非交互环境请检查 --dry-run 后显式添加 --yes');
                process.exit(1);
            }
            const { createInterface } = await import('readline/promises');
            const rl = createInterface({ input: process.stdin, output: process.stdout });
            const answer = await rl.question('确认备份并写入上述文件? [y/N] ');
            rl.close();
            if (!/^y(es)?$/i.test(answer.trim())) {
                logger.write('已取消，未写宿主配置。');
                return;
            }
        }
        const result = setupHosts({ targetDir, host });
        logger.write(`✅ 安装完成: ${result.files.length} 个文件`);
        logger.write(`回滚清单: ${result.manifestPath}`);
        logger.write('下一步: 重启宿主并发起第一轮任务；查看状态: npx puax status；卸载: npx puax uninstall');
        return;
    }

    if (args[0] === 'status') {
        const { runHostDoctor } = await import('./core/host-doctor.js');
        const { readHostSetup } = await import('./core/host-setup.js');
        const { stateManager } = await import('./core/state-manager.js');
        const report = runHostDoctor();
        const setup = readHostSetup();
        const sessions = stateManager.getActiveSessions().map(sessionId => {
            const state = stateManager.getSessionState(sessionId);
            return { sessionId, lifecycle: state.lifecycle, revision: state.revision, pressure: state.pressureLevel, activeRole: state.activeRole || null };
        });
        if (args.includes('--json')) {
            logger.write(JSON.stringify({ setup, sessions, doctor: report }, null, 2));
            return;
        }
        logger.write(`PUAX v${report.version} | 首轮就绪: ${report.overallTtfReady ? '是' : '否'}`);
        logger.write(`安装: ${setup ? `${setup.id} (${setup.files.length} 文件)${setup.rolledBackAt ? ' 已回滚' : ''}` : '无事务式安装记录'}`);
        for (const session of sessions) {
            logger.write(`  - 会话 ${session.sessionId}: ${session.lifecycle} / revision ${session.revision} / L${session.pressure} / ${session.activeRole || '无角色'}`);
        }
        for (const host of report.hosts.filter(h => h.detected)) {
            logger.write(`  - ${host.name}: ${host.ttfReady ? '就绪' : host.advice}`);
        }
        if (!report.overallTtfReady) logger.write('下一步: npx puax setup --dry-run');
        return;
    }

    if (args[0] === 'explain') {
        const { outcomeSettlementStore } = await import('./core/outcome-settlement.js');
        const requested = args.find(a => a.startsWith('--outcome-id='))?.split('=').slice(1).join('=');
        const latest = requested
            ? outcomeSettlementStore.readRecent(1000).find(outcome => outcome.outcomeId === requested)
            : outcomeSettlementStore.readRecent(1)[0];
        logger.write(latest ? JSON.stringify(latest, null, 2) : '尚无可信结局。Agent 自报提议不会进入此账本。');
        return;
    }

    if (args[0] === 'diagnostic') {
        const { runHostDoctor } = await import('./core/host-doctor.js');
        const { readHostSetup } = await import('./core/host-setup.js');
        const { outcomeSettlementStore } = await import('./core/outcome-settlement.js');
        logger.write(JSON.stringify({
            version: loadVersion(),
            node: process.version,
            platform: process.platform,
            setup: readHostSetup(),
            doctor: runHostDoctor(),
            trustedOutcomes: outcomeSettlementStore.readRecent(20),
            recentErrors: diagnosticStore.readRecent(20),
            privacy: '不含对话正文；分享前仍请检查路径与命令摘要',
        }, null, 2));
        return;
    }

    if (args[0] === 'dream') {
        const sub = args[1];
        const value = (name: string) => args.find(a => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
        const scope = value('scope') || 'global';
        if (sub === 'consolidate') {
            const { runNightDreamConsolidation } = await import('./core/dream-consolidator.js');
            const pass = (value('pass') || 'all') as 'all' | 'correct' | 'wiki' | 'promote';
            const budgetRaw = value('budget-tokens');
            const budgetTokens = budgetRaw ? Number(budgetRaw) : undefined;
            const modelTier = (value('model-tier') || 'strong') as 'strong' | 'standard';
            const result = await runNightDreamConsolidation({
                scope,
                pass,
                dryRun: args.includes('--dry-run'),
                budgetTokens: Number.isFinite(budgetTokens) ? budgetTokens : undefined,
                modelTier,
            });
            if (args.includes('--json')) {
                logger.write(JSON.stringify(result, null, 2));
            } else {
                logger.write(`${result.ok ? '✅' : '❌'} 夜梦巩固 ${result.pass_id} (scope=${result.scope}, pass=${result.pass}, dryRun=${result.dry_run})`);
                logger.write(`游标: ${result.cursor_before} → ${result.cursor_after} | 消化 ${result.digested_count} 条 | 纠偏 ${result.corrected_notes.length} 条 | 合并 ${result.merged_wiki_pairs.length} 对 | 修链 ${result.repaired_links.length} 条 | L3 ${result.l3_index.lines} 行/${result.l3_index.bytes} B`);
                if (result.rolled_back) logger.write(`已自动回滚至备份: ${result.backup_id}`);
                if (result.error) logger.error(result.error);
            }
            process.exit(result.ok ? 0 : 1);
        }
        if (sub === 'inspect') {
            const { memoryStore } = await import('./core/memory-store.js');
            const { memoryWiki } = await import('./core/memory-wiki.js');
            const notes = memoryStore.listNotes(scope);
            const counts: Record<string, number> = {};
            for (const n of notes) counts[n.status] = (counts[n.status] || 0) + 1;
            const guard = memoryWiki.evaluateBorgesGuard(scope, memoryStore);
            const l3 = memoryWiki.readInjectedIndex(scope);
            const report = {
                scope,
                l0_bytes: memoryStore.getL0Bytes(scope),
                l1_counts: counts,
                l2_pages: memoryWiki.listEntitySlugs(scope).length,
                l3_lines: l3 ? l3.trim().split('\n').length : 0,
                l3_bytes: Buffer.byteLength(l3, 'utf-8'),
                last_cursor: memoryStore.getLastConsolidationCursor(scope),
                borges_guard: guard,
            };
            logger.write(JSON.stringify(report, null, 2));
            return;
        }
        if (sub === 'rollback') {
            const id = value('id');
            if (!id) throw new Error('PUAX_MIGRATION_REQUIRED: 使用 dream rollback --id=<备份 ID>');
            const { planStateRestore, restoreStateBackup } = await import('./core/state-migration.js');
            if (args.includes('--dry-run')) {
                logger.write(JSON.stringify(planStateRestore(id), null, 2));
                return;
            }
            const restored = restoreStateBackup(id);
            logger.write(`✅ 夜梦已回滚，恢复 ${restored.restored} 个文件；回滚前备份: ${restored.rollbackId}`);
            return;
        }
        logger.write('用法: puax dream <consolidate|inspect|rollback> [选项]');
        process.exit(1);
    }

    if (args[0] === 'memory' && args[1] === 'search') {
        const value = (name: string) => args.find(a => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
        const scope = value('scope') || 'global';
        const query = args.slice(2).filter(a => !a.startsWith('--')).join(' ').trim();
        if (!query) {
            logger.error('用法: puax memory search <关键词> [--scope=global|project:<slug>] [--json]');
            process.exit(1);
        }
        const { memoryWiki } = await import('./core/memory-wiki.js');
        const { memoryStore } = await import('./core/memory-store.js');
        const result = memoryWiki.searchMemory(scope, query, { store: memoryStore });
        if (args.includes('--json')) {
            logger.write(JSON.stringify(result, null, 2));
        } else {
            logger.write(`检索 "${query}" (scope=${scope})：Wiki ${result.stats.wiki_hits} | Note ${result.stats.note_hits} | L0 ${result.stats.transcript_hits}`);
            for (const hit of result.hits) {
                logger.write(`  - [${hit.layer}] ${hit.title}: ${hit.snippet}`);
            }
        }
        return;
    }

    if (args[0] === 'state-backup') {
        const { createStateBackup } = await import('./core/state-migration.js');
        const backup = createStateBackup();
        logger.write(`✅ 状态备份完成: ${backup.id}（${backup.files.length} 个文件）`);
        logger.write(`预览恢复: npx puax state-restore --id=${backup.id} --dry-run`);
        return;
    }

    if (args[0] === 'state-restore') {
        const id = args.find(a => a.startsWith('--id='))?.split('=').slice(1).join('=');
        if (!id) throw new Error('PUAX_MIGRATION_REQUIRED: 使用 state-restore --id=<备份 ID>');
        const { planStateRestore, restoreStateBackup } = await import('./core/state-migration.js');
        if (args.includes('--dry-run')) {
            logger.write(JSON.stringify(planStateRestore(id), null, 2));
            return;
        }
        const restored = restoreStateBackup(id);
        logger.write(`✅ 已恢复 ${restored.restored} 个状态文件；恢复前备份: ${restored.rollbackId}`);
        return;
    }

    if (args[0] === 'recover') {
        const sessionId = args.find(a => a.startsWith('--session-id='))?.split('=').slice(1).join('=');
        if (!sessionId) {
            logger.error('PUAX_SESSION_REQUIRED: 使用 recover --session-id=<id>');
            process.exit(1);
        }
        const { runtimeEventStore } = await import('./core/runtime-event-store.js');
        const { stateManager } = await import('./core/state-manager.js');
        const snapshot = runtimeEventStore.latestSnapshot(sessionId);
        if (!snapshot) throw new Error(`PUAX_SNAPSHOT_NOT_FOUND: ${sessionId}`);
        const restored = stateManager.restoreSessionState(snapshot);
        logger.write(`✅ 已显式恢复会话 ${sessionId} 到快照；新 revision=${restored.revision}`);
        return;
    }

    if (args[0] === 'rollback' || args[0] === 'uninstall') {
        const { rollbackHostSetup } = await import('./core/host-setup.js');
        const result = rollbackHostSetup();
        for (const file of result.results) logger.write(`  - ${file.status}: ${file.destination}`);
        logger.write(args[0] === 'uninstall' ? '✅ 已卸载 PUAX 宿主挂载；用户修改已保留。' : '✅ 已回滚最近一次安装。');
        return;
    }

    // 处理 doctor 子命令（宿主健康与 TTF 诊断及一键自动挂载）
    if (args[0] === 'doctor') {
        const isFix = args.includes('--fix');
        const hostArg = args.find(a => a.startsWith('--host='))?.split('=')[1];
        const { runHostDoctor, fixHostDoctor } = await import('./core/host-doctor.js');

        if (isFix) {
            logger.write(`\n🔧 正在一键挂载原生 Hook 配置以修复宿主环境...`);
            const fixRes = fixHostDoctor(process.cwd(), hostArg);
            for (const r of fixRes.results) {
                const icon = r.success ? '✅' : '❌';
                logger.write(`  ${icon} [${r.hostId}]: ${r.message}`);
            }
            logger.write(`\n修复完成: 共自动配置 ${fixRes.totalFixed} 个宿主环境。\n`);
        }

        const report = runHostDoctor();
        logger.write(`\n🏥 PUAX 宿主健康与 Time-to-First-Pressure (TTF) 诊断表`);
        logger.write(`版本: v${report.version} | 整体 TTF 状态: ${report.overallTtfReady ? '✅ READY (≤1轮生效)' : '⚠️ PENDING'}`);
        logger.write(`主流宿主覆盖率: ${report.topHostsCovered}/${report.topHostsTotal} | v5.0 前置条件 3: ${report.v5Condition3Satisfied ? '✅ 达成' : '⚠️ 未达成'}\n`);
        logger.write('宿主探测详情:');
        for (const h of report.hosts) {
            const icon = h.ttfReady ? '✅' : h.detected ? '🟡' : '⚪';
            logger.write(`  ${icon} [${h.name}] (${h.category}) - ${h.score}分`);
            logger.write(`     状态: ${h.advice}`);
            if (h.hooksConfigured.length > 0) {
                logger.write(`     已挂载 Hook: ${h.hooksConfigured.join(', ')}`);
            }
        }
        logger.write(`\nhookd 常驻: ${report.hookd.alive ? `✅ pid=${report.hookd.pid ?? '?'}` : '⚪ 未启用'}  (${report.hookd.socket})`);
        logger.write(`\n诊断建议: ${report.recommendation}\n`);
        process.exit(0);
    }
    if (args.includes('--list-platforms')) {
        await showPlatforms();
        process.exit(0);
    }
    
    // 处理导出命令
    if (isExportCommand()) {
        const { handleExportCommand } = await import('./tools/export-platform.js');
        handleExportCommand(args);
        process.exit(0);
    }
    
    // 合并配置: 默认值 < 环境变量 < 命令行参数
    const envConfig = getEnvConfig();
    const config: ServerConfig = {
        port: cliConfig.port ?? envConfig.port ?? 2333,
        host: cliConfig.host ?? envConfig.host ?? '127.0.0.1',
        quiet: cliConfig.quiet ?? envConfig.quiet ?? false,
        transport: cliConfig.transport ?? envConfig.transport ?? 'http'
    };
    
    // 延迟加载，避免 --version / --help 触发 PromptManager 初始化
    const { PuaxMcpServer } = await import('./server.js');
    const server = new PuaxMcpServer(config);
    
    try {
        server.run();
    } catch (error) {
        logger.error('\x1b[31m[Fatal Error]\x1b[0m', error instanceof Error ? error.message : error);
        process.exit(1);
    }
}

// 捕获未处理的 Promise 错误
function reportCliError(reason: unknown): void {
    const error = toUserFacingError(reason);
    try { diagnosticStore.record('cli', error); } catch { /* 诊断存储故障不覆盖原始异常 */ }
    logger.error(`${error.code}: ${error.summary}`);
    logger.error(`原因: ${error.cause}`);
    logger.error(`影响: ${error.impact}`);
    logger.error(`下一步: ${error.next_action}`);
    logger.error(`恢复: ${error.recovery}`);
    logger.error(`诊断: ${error.diagnostic_ref} | 文档: ${error.docs_ref}`);
}

process.on('unhandledRejection', (reason) => {
    reportCliError(reason);
    process.exitCode = 1;
});

void main().catch(error => {
    reportCliError(error);
    process.exitCode = 1;
});
