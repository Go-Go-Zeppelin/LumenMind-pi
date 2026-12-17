# 开源开发状态

更新：2026-12-09。许可证 MIT，当前仍为开发预览。

已接通 SQLite 会话协议、动态续租与恢复 Worker、统一上下文预算及历史角色、模型事实 Judge 与纠正、遗忘屏障、滚动摘要、Chroma 索引 outbox、备份优先的离线旧数据导入和无正文运行指标。

当前回归：274 项 Python 测试、198 项 TS 测试、类型检查、构建和 Compose 配置通过。本轮合规审查冒烟使用规则模式完成；真实模型语义审查、真实 Chroma 制度检索和外部模型数据合规仍需在隔离环境单独验收。记忆范围及历史证据见 [记忆验收记录](../acceptance/agent-memory/AGENT_MEMORY_ACCEPTANCE.md)。

本轮同时新增金融合规 AI 审查开发预览：独立规则引擎、合规制度知识库、LLM 语义审查、营销材料预审、投顾回复 `monitor/enforce` 护栏、SQLite 审查审计、人工复核接口和 HTTP 黑盒评测。规则、演示制度、种子标签和风险阈值未经合规/法务认证；当前没有生产级 RBAC、审批流或不可篡改审计存储，不能作为监管合规认证或法律意见。详细边界见 [金融合规 AI 审查](../guides/COMPLIANCE_REVIEW.md)。

仍未完成 Redis 版本化渲染缓存、远程 Chroma HTTP 故障实测、完整 Docker 滚动升级及生产安全建设。模糊事实撤回需要澄清；没有回调的在途索引写入会保持清理 PENDING。本文不将完整 P0～P3 验收矩阵标记为通过。

源码与部署说明见 [README](../../README.md)；贡献与安全边界见 [CONTRIBUTING](../../CONTRIBUTING.md)、[SECURITY](../../SECURITY.md)。原 `docs/acceptance/minimal-business/MINIMAL_BUSINESS_*` 只作为注明日期的历史业务验收材料。

首次开源时的基础检查为 58 项 Python、56 项 TS；后续记忆测试数量以本次验收记录为准。
