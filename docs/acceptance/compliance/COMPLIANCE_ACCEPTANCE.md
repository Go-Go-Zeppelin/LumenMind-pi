# 金融合规 AI 审查开发验收记录

日期：2026-12-09。范围：金融合规审查开发预览。本文只记录工程验收，不构成合规认证、法律意见或生产发布许可。

## 已实现

- 独立合规审查层：规则引擎、合规制度 RAG、LLM 语义审查、风险聚合和决策。
- 营销材料预审：`POST /compliance/materials/review`（以及通用入口 `POST /compliance/review`）。
- 投顾回复实时审查：`/chat` 支持 `compliance_mode=monitor|enforce`，`enforce` 在返回和写记忆前替换不合规回复。
- SSE 防泄漏：`enforce` 模式不提前推送未经审查的 `text_delta`，最终结果放在 `done`。
- 持久化审计：SQLite 审查记录、人工复核结论、脱敏文本和输入 hash。
- 人工复核接口：`POST /compliance/reviews/{id}/human-decision`。
- 合规制度知识库：Python 独立 `compliance_policy` collection、metadata 过滤、add/upload/search/stats 接口。
- 开发审查台：`GET /compliance/console`。
- 评测：32 条种子用例、Python HTTP 黑盒评测 CLI 和 `POST /eval/compliance`。
- 文档：[金融合规 AI 审查指南](../../guides/COMPLIANCE_REVIEW.md)。

## 回归验证

| 检查 | 结果 |
| --- | --- |
| TypeScript 类型检查 | 通过 |
| TypeScript 构建 | 通过 |
| TypeScript 测试 | 198 passed / 19 files |
| Python 测试 | 274 passed |
| Python 代码编译（排除 venv） | 通过 |
| Docker Compose 配置 | 通过 |
| 规则模式 HTTP 冒烟 | 通过 |
| 审查台 HTTP | 200 |
| 人工复核与脱敏持久化 | 通过 |

冒烟覆盖：

- `GET /compliance/health` 返回规则版本和规则数量。
- `POST /compliance/materials/review` 对“保本 + 收益承诺 + 手机号 + 适当性不匹配”返回 `block` / `critical`。
- 审查记录写入 SQLite，并可通过列表和详情接口查询。
- 手机号在审计记录中为等长掩码，不保存明文。
- 人工复核 `rejected` 成功持久化。
- `GET /compliance/console` 返回审查台页面。

## 未完成或未验收

- 未执行真实 LLM 语义审查的稳定性、引用准确率和延迟验收；当前冒烟使用 `COMPLIANCE_SEMANTIC_REVIEW=false` 规则模式。
- 未执行真实 Chroma 服务下的制度上传、版本过滤和故障降级验收。
- 评测集是工程种子标签，未经持牌机构合规/法务复核；不能宣称规则召回、precision 或生产效果指标。
- 未实现生产级认证、RBAC、审批流、加密审计、不可篡改存储、数据保留策略和监管报送。
- 未实现 PDF、图片 OCR、视频脚本和批量工单。
- 未做线上灰度、超时率、人工复核负担和模型漂移监控。

## 上线前必须补充

1. 由证券投顾合规/法务确认违规分类、规则、风险阈值、制度版本和人工终审职责。
2. 在隔离环境完成真实模型和真实 Chroma 的端到端验收，并记录 citation groundedness、critical recall、unsafe pass、P95 延迟和超时率。
3. 接入企业身份认证、RBAC、审批流、加密审计和访问审计。
4. 确认外部模型数据出境、敏感信息脱敏、供应商合规和客户授权。
5. 将种子评测集扩展为经专家确认的多标签金标，并接入发布门禁和灰度回滚。
