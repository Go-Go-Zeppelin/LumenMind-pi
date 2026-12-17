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

## 2026-12-17 规则扩展增量回归

范围：在既有开发预览上补充投顾建议依据、从业资格、服务留痕、公众媒体渠道、利益冲突、业绩与排名口径等确定性规则。

- 规则集更新为 `compliance-rules-v1.1.0`，共 22 条；新增 7 条规则，并调整投资风险提示的判定，非投资建议声明不再视为风险提示。
- 种子评测集更新为 `compliance-golden-v1.1.1`，共 42 条；覆盖新增规则以及私有渠道、合规通过等对照用例。
- 制度种子新增《证券投资顾问业务暂行规定》公开监管依据摘录与信息隔离演示制度，共 8 份；核对并修正公众媒体具体证券建议（第三十二条）和建议留痕（第二十八条）的条款引用。
- 语义审查新增对 `missing_disclosures` 的禁止性话术过滤，防止审查模型把收益承诺等违规内容作为“应补充披露”返回。

| 检查 | 结果 |
| --- | --- |
| TypeScript 类型检查 | 通过 |
| TypeScript 构建 | 通过 |
| TypeScript 测试 | 208 passed / 20 files |
| Python 合规评测与知识库测试 | 8 passed |

本次增量未重新执行真实 LLM、真实 Chroma 或 HTTP 黑盒冒烟；上节历史验收结果不自动适用于新增规则。规则、制度摘录和评测标签仍为工程候选，上线前必须由持牌机构合规/法务复核。
