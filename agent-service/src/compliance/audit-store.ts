import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ComplianceError,
  type ComplianceContext,
  type ComplianceReviewRecord,
  type ComplianceReviewRequest,
  type ComplianceReviewResult,
  type HumanReviewDecision,
} from "./types.js";

interface ReviewRow {
  review_id: string;
  content_title: string | null;
  masked_content: string;
  context_json: string;
  review_json: string;
  created_at: string;
}

interface HumanDecisionRow {
  decision: "approved" | "rejected" | "revise_requested";
  reviewer_id: string;
  comment: string | null;
  decided_at: string;
}

function parseJson<T>(value: string): T {
  return JSON.parse(value) as T;
}

export class ComplianceAuditStore {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ":memory:") {
      this.db.exec("PRAGMA journal_mode = WAL;");
    }
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS compliance_reviews (
        review_id TEXT PRIMARY KEY,
        scene TEXT NOT NULL,
        decision TEXT NOT NULL,
        risk_level TEXT NOT NULL,
        input_hash TEXT NOT NULL,
        content_title TEXT,
        masked_content TEXT NOT NULL,
        context_json TEXT NOT NULL,
        review_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_compliance_reviews_created_at
        ON compliance_reviews(created_at DESC);
      CREATE TABLE IF NOT EXISTS compliance_human_decisions (
        review_id TEXT PRIMARY KEY,
        decision TEXT NOT NULL,
        reviewer_id TEXT NOT NULL,
        comment TEXT,
        decided_at TEXT NOT NULL,
        FOREIGN KEY(review_id) REFERENCES compliance_reviews(review_id)
      );
    `);
  }

  save(
    review: ComplianceReviewResult,
    request: ComplianceReviewRequest,
    maskedContent: string,
    context: ComplianceContext,
  ): void {
    this.db.prepare(`
      INSERT OR REPLACE INTO compliance_reviews
        (review_id, scene, decision, risk_level, input_hash, content_title, masked_content, context_json, review_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      review.review_id,
      review.scene,
      review.decision,
      review.risk_level,
      review.input_hash,
      request.content.title ?? null,
      maskedContent,
      JSON.stringify(context),
      JSON.stringify(review),
      review.created_at,
    );
  }

  get(reviewId: string): ComplianceReviewRecord | undefined {
    const row = this.db.prepare(`
      SELECT review_id, content_title, masked_content, context_json, review_json, created_at
      FROM compliance_reviews WHERE review_id = ?
    `).get(reviewId) as ReviewRow | undefined;
    if (!row) return undefined;
    return this.toRecord(row, this.humanDecision(reviewId));
  }

  list(limit = 20): ComplianceReviewRecord[] {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit) || 20));
    const rows = this.db.prepare(`
      SELECT review_id, content_title, masked_content, context_json, review_json, created_at
      FROM compliance_reviews ORDER BY created_at DESC LIMIT ?
    `).all(safeLimit) as unknown as ReviewRow[];
    return rows.map((row) => this.toRecord(row, this.humanDecision(row.review_id)));
  }

  recordHumanDecision(reviewId: string, decision: HumanReviewDecision): ComplianceReviewRecord {
    const exists = this.db.prepare("SELECT review_id FROM compliance_reviews WHERE review_id = ?").get(reviewId);
    if (!exists) throw new ComplianceError("合规审查记录不存在", 404);
    this.db.prepare(`
      INSERT OR REPLACE INTO compliance_human_decisions
        (review_id, decision, reviewer_id, comment, decided_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(reviewId, decision.decision, decision.reviewer_id, decision.comment ?? null, decision.decided_at);
    const record = this.get(reviewId);
    if (!record) throw new ComplianceError("合规审查记录不存在", 404);
    return record;
  }

  count(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM compliance_reviews").get() as { count?: number } | undefined;
    return Number(row?.count ?? 0);
  }

  close(): void {
    this.db.close();
  }

  private humanDecision(reviewId: string): HumanReviewDecision | undefined {
    const row = this.db.prepare(`
      SELECT decision, reviewer_id, comment, decided_at
      FROM compliance_human_decisions WHERE review_id = ?
    `).get(reviewId) as HumanDecisionRow | undefined;
    if (!row) return undefined;
    return {
      decision: row.decision,
      reviewer_id: row.reviewer_id,
      comment: row.comment ?? undefined,
      decided_at: row.decided_at,
    };
  }

  private toRecord(row: ReviewRow, humanDecision: HumanReviewDecision | undefined): ComplianceReviewRecord {
    return {
      ...parseJson<ComplianceReviewResult>(row.review_json),
      content_title: row.content_title ?? undefined,
      masked_content: row.masked_content,
      context: parseJson<ComplianceContext>(row.context_json),
      human_decision: humanDecision,
    };
  }
}
