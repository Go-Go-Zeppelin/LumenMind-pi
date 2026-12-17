import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import type { AppConfig } from "./config.js";
import { InfrastructureError, type InfrastructureClient } from "./clients/infrastructure.js";
import type { LumenMindOrchestrator } from "./agents/orchestrator.js";
import { ModelBudgetError } from "./agents/model-budget.js";
import { recognizeByRules } from "./agents/intent-router.js";
import { handleMcpHttpRequest } from "./mcp/server.js";
import type { SkillManager } from "./skills/loader.js";
import type { ComplianceContext, ComplianceMode, ComplianceServiceLike } from "./compliance/types.js";
import { ComplianceError } from "./compliance/types.js";
import { parseComplianceRequest, parseHumanDecision } from "./compliance/compliance-service.js";
import { complianceConsoleHtml } from "./compliance/console.js";

export function createApp(
  appConfig: AppConfig,
  orchestrator: LumenMindOrchestrator,
  skills: SkillManager,
  infrastructure: InfrastructureClient,
  compliance?: ComplianceServiceLike,
) {
  const app = express();
  app.disable("x-powered-by");
  app.use(cors());
  app.use(express.json({ limit: "1mb" }));

  const readMessage = (body: unknown): { message: string } | { error: string } => {
    const message = typeof (body as { message?: unknown })?.message === "string"
      ? (body as { message: string }).message.trim() : "";
    if (!message) return { error: "message 不能为空" };
    if (Array.from(message).length > 20_000) return { error: "message 超过 20000 字符限制" };
    return { message };
  };

  const readComplianceMode = (body: unknown): ComplianceMode => {
    const value = (body as { compliance_mode?: unknown })?.compliance_mode;
    if (value === undefined || value === null || value === "" || value === "off") return "off";
    if (value === "monitor" || value === "enforce") return value;
    throw new ComplianceError("compliance_mode 必须是 off、monitor 或 enforce", 400);
  };

  const readComplianceContext = (body: unknown): ComplianceContext | undefined => {
    const value = (body as { compliance_context?: unknown })?.compliance_context;
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "object" || Array.isArray(value)) {
      throw new ComplianceError("compliance_context 必须是对象", 400);
    }
    return value as ComplianceContext;
  };

  app.get("/health", async (_req, res) => {
    let pythonInfrastructure: Record<string, unknown> = { status: "unavailable" };
    try {
      pythonInfrastructure = await infrastructure.health();
    } catch (error) {
      pythonInfrastructure = { status: "unavailable", error: error instanceof Error ? error.message : String(error) };
    }
    res.json({
      status: appConfig.apiKey ? "ok" : "degraded",
      runtime: "pi-agent-core",
      sdk_version: "0.82.1",
      model: appConfig.model.id,
      api_key_configured: Boolean(appConfig.apiKey),
      agents: orchestrator.getStats(),
      python_infrastructure: pythonInfrastructure,
      compliance: compliance?.health() ?? { status: "unavailable" },
    });
  });

  app.get("/skills", (_req, res) => res.json(skills.summary()));
  app.post("/skills/reload", async (_req, res) => res.json(await skills.reload()));

  const ensureCompliance = (): ComplianceServiceLike => {
    if (!compliance) throw new ComplianceError("合规审查服务未配置", 503);
    return compliance;
  };

  const reviewHandler = async (req: Request, res: Response): Promise<void> => {
    const service = ensureCompliance();
    const request = parseComplianceRequest(req.body, appConfig.complianceMaxChars);
    const result = await service.review(request);
    res.status(200).json(result);
  };

  app.post("/compliance/review", reviewHandler);
  app.post("/compliance/materials/review", reviewHandler);

  app.get("/compliance/console", (_req, res) => {
    res.type("html").send(complianceConsoleHtml());
  });

  app.get("/compliance/health", (_req, res) => {
    if (!compliance) {
      res.status(503).json({ status: "unavailable" });
      return;
    }
    res.json(compliance.health());
  });

  app.get("/compliance/reviews", (req, res) => {
    const service = ensureCompliance();
    const limit = Number(req.query.limit ?? 20);
    res.json({ items: service.listReviews(limit) });
  });

  app.get("/compliance/reviews/:reviewId", (req, res) => {
    const service = ensureCompliance();
    const review = service.getReview(String(req.params.reviewId || ""));
    if (!review) {
      res.status(404).json({ detail: "合规审查记录不存在" });
      return;
    }
    res.json(review);
  });

  app.post("/compliance/reviews/:reviewId/human-decision", (req, res) => {
    const service = ensureCompliance();
    const decision = parseHumanDecision(req.body);
    res.json(service.recordHumanDecision(String(req.params.reviewId || ""), decision));
  });

  app.get("/trace/tool/:requestId", (req, res) => {
    const requestId = String(req.params.requestId || "");
    const trace = orchestrator.getToolTrace(requestId);
    res.json({ request_id: requestId, found: Boolean(trace), trace: trace ?? {} });
  });

  app.get("/trace/tools", (req, res) => {
    const rawLimit = Number(req.query.limit ?? 20);
    const traceMax = appConfig.toolTraceMax ?? 200;
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(Math.floor(rawLimit), traceMax))
      : Math.min(20, traceMax);
    res.json({ items: orchestrator.getRecentToolTraces(limit) });
  });

  // 意图评测专用的无副作用入口。默认只跑确定性规则，不访问 Python、Agent 或知识库。
  // 如需测试低置信度的 LLM 路由，可显式传 use_llm=true，但这会产生一次模型调用。
  app.post("/intent", async (req, res) => {
    const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!message) {
      res.status(400).json({ detail: "message 不能为空" });
      return;
    }
    if (req.body?.use_llm === true) {
      const history = Array.isArray(req.body?.history) ? req.body.history : [];
      res.json(await orchestrator.recognizeIntent(message, history));
      return;
    }
    res.json(recognizeByRules(message));
  });

  app.post("/chat", async (req, res) => {
    const parsed = readMessage(req.body);
    if ("error" in parsed) {
      res.status(parsed.error.includes("超过") ? 413 : 400).json({ detail: parsed.error });
      return;
    }
    const message = parsed.message;
    const result = await orchestrator.chat({
      message,
      user_id: typeof req.body?.user_id === "string" ? req.body.user_id : "anonymous",
      conv_id: typeof req.body?.conv_id === "string" ? req.body.conv_id : null,
      idempotency_key: req.get("Idempotency-Key") || undefined,
      compliance_mode: readComplianceMode(req.body),
      compliance_context: readComplianceContext(req.body),
    });
    res.json(result);
  });

  app.post("/chat/stream", async (req, res) => {
    const parsed = readMessage(req.body);
    if ("error" in parsed) {
      res.status(parsed.error.includes("超过") ? 413 : 400).json({ detail: parsed.error });
      return;
    }
    const message = parsed.message;
    res.status(200);
    res.setHeader("content-type", "text/event-stream; charset=utf-8");
    res.setHeader("cache-control", "no-cache, no-transform");
    res.setHeader("connection", "keep-alive");
    res.flushHeaders();
    const cancelled = new AbortController();
    res.on("close", () => { if (!res.writableEnded) cancelled.abort(); });
    const send = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const complianceMode = readComplianceMode(req.body);
    if (complianceMode === "enforce") {
      send("compliance_pending", { mode: "enforce", message: "回复将在合规审查完成后返回" });
    }
    try {
      const result = await orchestrator.chat({
        message,
        user_id: typeof req.body?.user_id === "string" ? req.body.user_id : "anonymous",
        conv_id: typeof req.body?.conv_id === "string" ? req.body.conv_id : null,
        idempotency_key: req.get("Idempotency-Key") || undefined,
        compliance_mode: complianceMode,
        compliance_context: readComplianceContext(req.body),
      }, (event) => {
        // enforce 模式禁止把未经审查的 token 提前推向客户端；最终结果放在 done 事件。
        if (complianceMode === "enforce" && event.type === "text_delta") return;
        send(event.type, event);
      }, cancelled.signal);
      send("done", result);
    } catch (error) {
      send("error", { detail: error instanceof Error ? error.message : "流式对话失败" });
    } finally {
      res.end();
    }
  });

  app.all("/mcp", async (req, res) => {
    await handleMcpHttpRequest(req, res, infrastructure);
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (!(error instanceof ComplianceError && error.status < 500)) console.error(error);
    if (!res.headersSent) {
      res.status(error instanceof ModelBudgetError ? 413 : error instanceof ComplianceError ? error.status : error instanceof InfrastructureError ? error.status ?? 503 : 500).json({ detail: error instanceof Error ? error.message : "内部服务错误" });
    }
  });
  return app;
}
