import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { config } from "../src/config.js";

const review = {
  review_id: "cr_test_1",
  scene: "marketing_material" as const,
  decision: "block" as const,
  risk_level: "critical" as const,
  findings: [],
  missing_disclosures: ["投资风险提示"],
  requires_human_review: true,
  auto_publish_allowed: false,
  policy_version: "v1",
  rule_set_version: "rules-v1",
  model_id: "rules-only",
  semantic_review_status: "skipped_disabled" as const,
  policy_evidence_status: "empty" as const,
  input_hash: "hash",
  latency_ms: 1,
  summary: "test",
  created_at: new Date().toISOString(),
};

describe("合规审查 HTTP API", () => {
  let server: ReturnType<ReturnType<typeof createApp>["listen"]> | undefined;

  afterEach(async () => {
    if (!server) return;
    await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    server = undefined;
  });

  it("提供营销材料审查、记录查询和人工复核接口", async () => {
    const compliance = {
      health: () => ({ status: "ok" }),
      review: vi.fn().mockResolvedValue(review),
      getReview: vi.fn().mockReturnValue({ ...review, masked_content: "内容", context: {} }),
      listReviews: vi.fn().mockReturnValue([review]),
      recordHumanDecision: vi.fn().mockReturnValue({
        ...review,
        human_decision: { decision: "rejected", reviewer_id: "r1", decided_at: new Date().toISOString() },
      }),
    };
    const orchestrator = { getStats: () => ({}), recognizeIntent: vi.fn(), getToolTrace: vi.fn(), getRecentToolTraces: vi.fn() };
    const skills = { summary: () => ({ count: 0 }), reload: vi.fn() };
    const infrastructure = { health: vi.fn() };
    const app = createApp({ ...config, apiKey: "" }, orchestrator as never, skills as never, infrastructure as never, compliance as never);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const address = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${address.port}`;

    const reviewResponse = await fetch(`${base}/compliance/materials/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scene: "marketing_material", content: { text: "保本保收益" } }),
    });
    expect(reviewResponse.status).toBe(200);
    expect(await reviewResponse.json()).toMatchObject({ review_id: "cr_test_1", decision: "block" });
    expect(compliance.review).toHaveBeenCalledOnce();

    const listResponse = await fetch(`${base}/compliance/reviews?limit=5`);
    expect(await listResponse.json()).toMatchObject({ items: [{ review_id: "cr_test_1" }] });

    const detailResponse = await fetch(`${base}/compliance/reviews/cr_test_1`);
    expect(await detailResponse.json()).toMatchObject({ review_id: "cr_test_1", masked_content: "内容" });

    const humanResponse = await fetch(`${base}/compliance/reviews/cr_test_1/human-decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "rejected", reviewer_id: "r1", comment: "禁止发布" }),
    });
    expect(await humanResponse.json()).toMatchObject({ human_decision: { decision: "rejected" } });
  });

  it("非法场景和空内容返回 400", async () => {
    const compliance = { review: vi.fn(), health: () => ({}), getReview: vi.fn(), listReviews: vi.fn(), recordHumanDecision: vi.fn() };
    const orchestrator = { getStats: () => ({}), recognizeIntent: vi.fn(), getToolTrace: vi.fn(), getRecentToolTraces: vi.fn() };
    const app = createApp({ ...config, apiKey: "" }, orchestrator as never, { summary: () => ({}), reload: vi.fn() } as never, {} as never, compliance as never);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/compliance/review`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scene: "unknown", content: { text: "" } }),
    });
    expect(response.status).toBe(400);
    expect(compliance.review).not.toHaveBeenCalled();
  });
});
