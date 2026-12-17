export function complianceConsoleHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>LumenMind 合规审查台（开发预览）</title>
  <style>
    :root { color-scheme: light; --line:#d9dee8; --bg:#f5f7fb; --ink:#172033; --muted:#5d6980; --accent:#1b6ef3; --danger:#b42318; --warn:#a15c00; --ok:#18794e; }
    * { box-sizing:border-box; } body { margin:0; font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; color:var(--ink); background:var(--bg); }
    header { padding:18px 24px; background:#fff; border-bottom:1px solid var(--line); }
    h1 { margin:0; font-size:20px; } h2 { margin:0 0 12px; font-size:16px; }
    main { display:grid; grid-template-columns:minmax(0,1.4fr) minmax(340px,.8fr); gap:18px; padding:18px; max-width:1440px; margin:auto; }
    .panel { background:#fff; border:1px solid var(--line); border-radius:12px; padding:16px; }
    label { display:block; margin:10px 0 4px; color:var(--muted); font-size:12px; font-weight:600; }
    input, select, textarea, button { font:inherit; } input, select, textarea { width:100%; padding:9px 10px; border:1px solid var(--line); border-radius:8px; background:#fff; }
    textarea { min-height:220px; resize:vertical; } .row { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
    button { margin-top:12px; padding:9px 14px; border:0; border-radius:8px; background:var(--accent); color:#fff; font-weight:700; cursor:pointer; }
    button.secondary { background:#eef2f9; color:var(--ink); } .muted { color:var(--muted); font-size:12px; }
    .decision { display:inline-block; padding:3px 9px; border-radius:999px; font-weight:700; font-size:12px; }
    .pass { background:#e7f7ee; color:var(--ok); } .revise, .manual_review { background:#fff4dd; color:var(--warn); }
    .block, .error { background:#feeceb; color:var(--danger); }
    .finding { border:1px solid var(--line); border-radius:10px; padding:10px; margin:8px 0; }
    .finding strong { display:block; } .quote { margin:8px 0; padding:8px; background:#f8f9fc; border-left:3px solid var(--accent); border-radius:4px; white-space:pre-wrap; }
    pre { overflow:auto; max-height:320px; background:#111827; color:#e5e7eb; padding:12px; border-radius:10px; font-size:12px; }
    .list-item { padding:9px 0; border-bottom:1px solid var(--line); cursor:pointer; } .list-item:last-child { border-bottom:0; }
    @media (max-width:900px) { main { grid-template-columns:1fr; } }
  </style>
</head>
<body>
<header>
  <h1>LumenMind 合规审查台</h1>
  <div class="muted">开发预览：AI 预审 + 人工终审。规则、制度和标签均为演示材料，不构成法律意见或监管合规认证。</div>
</header>
<main>
  <section class="panel">
    <h2>营销材料预审</h2>
    <div class="row">
      <div><label>场景</label><select id="scene"><option value="marketing_material">营销材料</option><option value="advisor_reply">投顾回复</option></select></div>
      <div><label>标题</label><input id="title" placeholder="例如：稳健增利产品介绍" /></div>
    </div>
    <label>待审内容</label>
    <textarea id="text" placeholder="粘贴投顾回复或营销文案。"></textarea>
    <div class="row">
      <div><label>渠道</label><input id="channel" value="wechat_article" /></div>
      <div><label>产品类型</label><input id="product_type" value="fund" /></div>
    </div>
    <div class="row">
      <div><label>客户风险等级</label><input id="client_risk_level" placeholder="C3" /></div>
      <div><label>产品风险等级</label><input id="product_risk_level" placeholder="R4" /></div>
    </div>
    <div class="row">
      <div><label>投顾执业编号</label><input id="advisor_license_no" placeholder="A123456" /></div>
      <div><label>机构名称</label><input id="institution_name" placeholder="示例证券投顾有限公司" /></div>
    </div>
    <label><input type="checkbox" id="suitability_completed" style="width:auto" /> 已完成适当性程序</label>
    <button id="submit">提交 AI 预审</button>
    <div id="status" class="muted" style="margin-top:10px"></div>
    <div id="result"></div>
  </section>
  <aside class="panel">
    <h2>最近审查记录</h2>
    <button class="secondary" id="refresh">刷新</button>
    <div id="reviews" class="muted">加载中……</div>
    <h2 style="margin-top:20px">人工复核</h2>
    <label>审查 ID</label><input id="review_id" placeholder="cr_..." />
    <div class="row">
      <div><label>复核结论</label><select id="human_decision"><option value="approved">通过</option><option value="rejected">驳回</option><option value="revise_requested">要求修改</option></select></div>
      <div><label>复核人 ID</label><input id="reviewer_id" placeholder="reviewer-1" /></div>
    </div>
    <label>复核备注</label><textarea id="comment" style="min-height:80px"></textarea>
    <button id="decide">提交人工结论</button>
    <div id="decision_status" class="muted" style="margin-top:10px"></div>
  </aside>
</main>
<script>
const $ = (id) => document.getElementById(id);
function setText(id, text) { $(id).textContent = text || ""; }
function el(tag, cls, text) { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; }
function renderReview(review) {
  const root = $("result"); root.replaceChildren();
  const title = el("h2", "", "审查结果：" + review.review_id);
  root.appendChild(title);
  const badge = el("span", "decision " + review.decision, review.decision);
  const meta = el("p", "muted", "风险：" + review.risk_level + " ｜ 规则版本：" + review.rule_set_version + " ｜ 语义审查：" + review.semantic_review_status + " ｜ 人工复核：" + (review.requires_human_review ? "需要" : "不需要"));
  root.append(badge, meta);
  if (review.missing_disclosures && review.missing_disclosures.length) root.appendChild(el("p", "", "缺失披露：" + review.missing_disclosures.join("、")));
  for (const finding of review.findings || []) {
    const card = el("div", "finding");
    card.appendChild(el("strong", "", finding.rule_id + " · " + finding.category + " · " + finding.severity));
    card.appendChild(el("div", "quote", finding.evidence || ""));
    card.appendChild(el("div", "", finding.reason || ""));
    card.appendChild(el("div", "muted", "建议：" + (finding.suggestion || "")));
    const refs = (finding.policy_refs || []).map((ref) => ref.title + (ref.article ? " " + ref.article : "") + " (" + ref.version + ")").join("；");
    if (refs) card.appendChild(el("div", "muted", "依据：" + refs));
    root.appendChild(card);
  }
  if (review.suggested_revision) root.appendChild(el("pre", "", review.suggested_revision));
}
async function submitReview() {
  setText("status", "审查中……"); $("result").replaceChildren();
  const payload = {
    scene: $("scene").value,
    content: { title: $("title").value, text: $("text").value },
    context: {
      channel: $("channel").value, product_type: $("product_type").value,
      client_risk_level: $("client_risk_level").value || undefined,
      product_risk_level: $("product_risk_level").value || undefined,
      advisor_license_no: $("advisor_license_no").value || undefined,
      institution_name: $("institution_name").value || undefined,
      suitability_completed: $("suitability_completed").checked,
      policy_as_of: new Date().toISOString().slice(0, 10)
    }
  };
  try {
    const response = await fetch("/compliance/materials/review", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const body = await response.json();
    if (!response.ok) throw new Error(body.detail || ("HTTP " + response.status));
    setText("status", "完成，耗时 " + body.latency_ms + "ms");
    renderReview(body); loadReviews();
  } catch (error) { setText("status", "失败：" + error.message); }
}
async function loadReviews() {
  const root = $("reviews"); root.replaceChildren();
  try {
    const response = await fetch("/compliance/reviews?limit=10");
    const body = await response.json();
    if (!response.ok) throw new Error(body.detail || "加载失败");
    if (!body.items.length) { root.textContent = "暂无记录"; return; }
    for (const item of body.items) {
      const row = el("div", "list-item");
      row.append(el("strong", "", item.review_id), el("div", "muted", item.scene + " · " + item.decision + " · " + item.risk_level + " · " + item.created_at));
      row.onclick = () => { $("review_id").value = item.review_id; renderReview(item); };
      root.appendChild(row);
    }
  } catch (error) { root.textContent = "失败：" + error.message; }
}
async function submitDecision() {
  setText("decision_status", "提交中……");
  const id = $("review_id").value.trim();
  if (!id) { setText("decision_status", "请填写审查 ID"); return; }
  try {
    const response = await fetch("/compliance/reviews/" + encodeURIComponent(id) + "/human-decision", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: $("human_decision").value, reviewer_id: $("reviewer_id").value, comment: $("comment").value })
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.detail || ("HTTP " + response.status));
    setText("decision_status", "已记录：" + body.human_decision.decision);
    loadReviews();
  } catch (error) { setText("decision_status", "失败：" + error.message); }
}
$("submit").onclick = submitReview; $("refresh").onclick = loadReviews; $("decide").onclick = submitDecision; loadReviews();
</script>
</body>
</html>`;
}
