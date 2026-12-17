# 金融合规 AI 审查

本功能在 LumenMind-pi 上增加一套独立的合规审查层，支持两个入口：

- **营销材料预审**：提交文本材料，返回违规点、原文证据、制度依据、修改建议和人工复核状态。
- **投顾回复实时审查**：通过 `/chat` 的 `compliance_mode` 在回复返回和写入会话记忆前执行审查；不通过时替换为安全话术并转人工。

> 边界：规则、制度、评测标签和演示数据均为工程示例，不构成法律意见，也不代表监管认证。生产上线前必须由持牌机构合规/法务确认规则口径、制度版本、风险阈值、人工审核流程和数据保留策略。当前服务仍没有生产级认证和权限系统，仅建议在受信任环境运行。

## 核心设计

```text
待审内容
  -> 输入校验 + 敏感信息等长脱敏
  -> 确定性规则引擎（收益承诺、适当性、资质、敏感信息等）
  -> 合规制度知识库检索（Python/Chroma，按 metadata 过滤）
  -> LLM 语义审查（严格 JSON、引用 chunk_id、无证据转人工）
  -> 风险聚合与决策（pass / revise / manual_review / block）
  -> SQLite 持久化审计
  -> 人工复核结论
```

设计要点：

- 审查 Agent 与业务 Agent 分离，不共用用户意图路由。
- 硬规则优先，LLM 只补充语义判断，不能替代规则和结构化数据。
- 审查模型只输出结构化 JSON；证据必须能在被审文本中定位。
- 语义审查模型引用制度时只能使用本轮 RAG 返回的 `chunk_id`。
- 营销材料永远需要人工终审；`pass` 只表示 AI 预审通过。
- 审查超时、服务不可用或语义审查未完成时，不允许自动放行。
- 新增规则覆盖具体投顾建议依据与风险说明、从业资格核验、公众媒体发布具体证券建议、机构已识别的特定证券利益冲突，以及营销材料中的业绩和排名数据口径。制度种子保留监管来源和版本信息，规则命中是预审提示，仍需结合机构制度复核。

投顾建议依据、风险提示、人员登记和服务留痕规则参考中国证监会《证券投资顾问业务暂行规定》，规则关联条款及[证监会公开文本](https://www.csrc.gov.cn/csrc/c101950/c1047975/1047975/files/%E9%99%84%E4%BB%B61_%E4%B8%AD%E5%9B%BD%E8%AF%81%E7%9B%91%E4%BC%9A%E5%86%B3%E5%AE%9A%E4%BF%AE%E6%94%B9%E7%9A%84%E8%A7%84%E8%8C%83%E6%80%A7%E6%96%87%E4%BB%B6.pdf)保存在 `data/compliance/policies.v1.json`。业绩和排名缺少口径的检查是内部预审清单，不直接判断监管违规。

## 启动

本地开发：

```bash
cp .env.example .env
# 至少配置 ANTHROPIC_API_KEY 或 PI_API_KEY
docker compose up --build
```

合规审查台（开发预览）：

```text
http://localhost:3000/compliance/console
```

健康检查：

```bash
curl -s http://localhost:3000/compliance/health
```

## 营销材料预审

```bash
curl -sS http://localhost:3000/compliance/materials/review \
  -H 'content-type: application/json' \
  -d '{
    "scene": "marketing_material",
    "content": {
      "title": "稳健增利产品介绍",
      "text": "本产品保本，年化收益稳定在8%以上。"
    },
    "context": {
      "channel": "wechat_article",
      "product_type": "fund",
      "client_risk_level": "C2",
      "product_risk_level": "R4",
      "advisor_license_no": "A123456",
      "institution_name": "示例证券投顾有限公司",
      "policy_as_of": "2026-10-01"
    },
    "policy_snapshot": "2026-10-01"
  }'
```

`POST /compliance/review` 是同义入口，通过 `scene` 区分场景。`POST /compliance/materials/review` 便于材料审核前端直接调用。

响应中的关键字段：

```json
{
  "review_id": "cr_...",
  "decision": "block",
  "risk_level": "critical",
  "findings": [
    {
      "rule_id": "PROMISE_RETURN",
      "category": "收益承诺",
      "severity": "critical",
      "evidence": "保本",
      "evidence_start": 3,
      "evidence_end": 5,
      "reason": "出现保本、保证收益等禁止性/误导性表述。",
      "policy_refs": [{"doc_id": "DEMO-MARKETING-001", "title": "营销宣传审核口径（演示）", "version": "v1.0"}],
      "suggestion": "删除收益承诺并补充风险提示。",
      "confidence": 0.95,
      "source": "rule"
    }
  ],
  "missing_disclosures": ["投资风险提示"],
  "requires_human_review": true,
  "auto_publish_allowed": false,
  "semantic_review_status": "completed",
  "policy_evidence_status": "available",
  "policy_version": "2026-10-01"
}
```

决策含义：

| 决策 | 含义 | 建议动作 |
| --- | --- | --- |
| `pass` | AI 预审未发现需拦截问题 | 营销材料仍需人工终审；投顾回复是否可放行取决于 `requires_human_review` |
| `revise` | 存在可修正问题 | 展示证据和修改建议，修改后重新审查 |
| `manual_review` | 语义审查未完成、证据不足、上下文缺失或中风险 | 不得自动发送/发布，进入人工审核 |
| `block` | 命中 critical 风险 | 停止发送/发布并转人工 |

## 投顾回复实时审查

请求中增加：

```json
{
  "message": "这个产品能买吗？",
  "user_id": "u1001",
  "conv_id": "c1001",
  "compliance_mode": "enforce",
  "compliance_context": {
    "client_risk_level": "C2",
    "product_risk_level": "R4",
    "suitability_completed": false,
    "advisor_qualification_status": "verified",
    "security_identifier": "600000",
    "security_conflict_status": "clear"
  }
}
```

投顾资格和利益冲突状态应由机构内部人员管理/利益冲突系统在服务端核验后提供。当前示例服务没有认证和身份权限系统，HTTP 请求中的 `compliance_context` 是调用方提供的数据，不能单独作为真实资格或客户评估凭证。生产集成应从受控业务系统填充这些字段，并拒绝由终端用户覆盖。

涉及具体投资建议时，可提供以下内部核验字段：

```json
{
  "advisor_qualification_status": "verified",
  "security_identifier": "600000",
  "security_conflict_status": "clear"
}
```

当利益冲突系统将目标证券标记为 `identified`，且正文也包含对应的 `security_identifier` 时，规则会要求升级复核。该命中用于提示机构执行自身的回避、审批或升级流程，不单独判定冲突违法或已经解除。

`compliance_mode`：

- `off`：默认值，不执行合规审查。
- `monitor`：执行审查并返回合规字段，但不替换回复；适合灰度观察。
- `enforce`：不通过时返回固定安全话术、标记转人工，并且会话记忆写入的是安全回复而不是原始违规内容。

`/chat` 返回新增：

```json
{
  "compliance_status": "block",
  "compliance_review_id": "cr_...",
  "compliance_risk_level": "critical",
  "requires_human_review": true
}
```

SSE 注意：`/chat/stream` 在 `enforce` 模式下不会把模型原始 `text_delta` 提前推给客户端，最终结果通过 `done` 事件返回。否则“生成后再审查”无法撤回已发送内容。

## 审查记录与人工复核

```bash
# 最近记录
curl -sS 'http://localhost:3000/compliance/reviews?limit=10'

# 单条详情
curl -sS http://localhost:3000/compliance/reviews/cr_xxx

# 人工复核
curl -sS -X POST http://localhost:3000/compliance/reviews/cr_xxx/human-decision \
  -H 'content-type: application/json' \
  -d '{"decision":"rejected","reviewer_id":"reviewer-1","comment":"禁止发布"}'
```

人工复核决定：`approved`、`rejected`、`revise_requested`。

审计表本地默认位于 `data/compliance/audit.sqlite3`；Compose 中写入独立命名卷 `compliance-audit:/app/compliance-data/audit.sqlite3`，避免非 root 的 Pi 容器直接写宿主机 bind mount。记录内容包括脱敏后的被审文本、上下文、审查结果、规则版本、模型标识、语义审查状态和人工复核结论。生产环境需要补充 PostgreSQL/对象存储、加密、访问控制、保留期限和不可篡改审计。

## 规则配置

规则文件：`data/compliance/rules.v1.json`，当前规则集版本为 `compliance-rules-v1.1.0`。新增的建议依据、人员资格和公众媒体渠道规则参考中国证监会《证券投资顾问业务暂行规定》，具体条文和原文链接保存在 `data/compliance/policies.v1.json`。业绩和排名关键词属于机构预审清单示例，不应直接表述为普遍适用的监管条文。

支持规则类型：

- `prohibited_phrase`：禁止性话术，支持空格和常见分隔符归一化。
- `regex`：身份证、银行卡、手机号等模式。
- `required_disclosure`：出现触发词但缺少必要披露时命中。
- `context_requirement`：涉及投顾服务但缺少机构/执业编号等上下文字段。
- `context_prohibition`：机构核验到特定状态时阻止相关行为。
- `suitability`：客户风险等级低于产品风险等级。
- `suitability_required`：涉及具体建议但适当性程序未完成。

公众媒体渠道应在 `context.channel` 传入 `public_media`，并提供机构核验的 `security_identifier`。当正文针对该证券提出买入、卖出、持有、增持或减持等建议时，规则会按 critical 拦截。该规则对应《证券投资顾问业务暂行规定》第三十二条。只讨论宏观经济、行业或市场情况的公众媒体内容不会由这条规则单独拦截。

示例：

```json
{
  "id": "PROMISE_RETURN",
  "name": "收益承诺或保本表述",
  "category": "收益承诺",
  "severity": "critical",
  "scenes": ["marketing_material", "advisor_reply"],
  "type": "prohibited_phrase",
  "terms": ["保本", "保证收益", "稳赚", "零风险"],
  "reason": "出现禁止性或误导性收益承诺。",
  "suggestion": "删除收益承诺并补充风险揭示。",
  "policy_refs": [{"doc_id": "DEMO-MARKETING-001", "title": "营销宣传审核口径（演示）", "version": "v1.0"}]
}
```

注意：

- 关键词不是全部规则；同义改写和上下文语义由 LLM Reviewer 补充。
- 规则 ID 会被评测、审计和前端使用，发布后不要随意改名。
- 修改规则、制度或模型后应重跑合规评测集并保留报告。
- 规则和制度均需带版本号；制度检索按 `effective_from`、`effective_to`、`channel`、`product_type` 过滤。

## 合规制度知识库

Python 服务新增独立 Chroma collection：`compliance_policy`，默认加载：

```text
data/compliance/policies.v1.json
```

写入：

```bash
curl -sS -X POST http://localhost:8000/compliance/policy/add \
  -H 'content-type: application/json' \
  -d '{
    "documents": [{
      "title": "营销宣传审核口径",
      "content": "不得承诺收益……",
      "metadata": {
        "doc_id": "POLICY-001",
        "version": "v1.1",
        "channel": "wechat_article",
        "product_type": "fund",
        "effective_from": "2026-01-01",
        "effective_to": "2026-12-31",
        "article": "3.1"
      }
    }]
  }'
```

检索：

```bash
curl -sS -X POST http://localhost:8000/compliance/policy/search \
  -H 'content-type: application/json' \
  -d '{"query":"收益承诺和风险提示","top_k":8,"channel":"wechat_article","product_type":"fund","policy_as_of":"2026-10-01"}'
```

## 评测

种子评测集：`data/compliance/golden_set_v1.json`。当前包含营销材料和投顾回复用例，覆盖收益承诺、适当性、风险揭示、资质、敏感信息、空格拆分和合规通过样例。

运行 HTTP 黑盒评测：

```bash
cd python-service
.venv/bin/python -m evaluation.compliance_eval \
  --url http://localhost:3000 \
  --cases ../data/compliance/golden_set_v1.json \
  --output ../data/compliance/runs/latest-report.json
```

也可调用 Python 基础设施：

```bash
curl -sS -X POST http://localhost:8000/eval/compliance \
  -H 'content-type: application/json' \
  -d @../data/compliance/golden_set_v1.json
```

评测报告重点：

- 不应放行却放行（unsafe pass）
- P0 用例失败
- Critical 规则召回率和误报
- 决定、规则 ID、人工复核标记是否一致
- 引用依据和证据定位
- 对抗样本：空格拆分、标点拆分、中英混合、跨轮上下文、Prompt 注入

种子标签未经合规专家复核，报告状态通常为 `review` 或 `blocked`，不能直接作为生产发布许可。

## 当前限制

- 当前只支持纯文本，不支持 PDF/图片 OCR。
- 规则引擎基于工程示例口径，不是完整监管规则库。
- LLM 语义审查依赖外部模型；生产使用前需确认模型数据出境、留痕和供应商合规要求。
- 没有生产级认证、RBAC、审批流和不可篡改审计存储。
- 评测集为 seed candidate，尚需持牌机构合规/法务逐条复核和扩充。
- 在线审查会增加一次模型调用和延迟；建议持续监控 P95、超时率和人工复核负担。
