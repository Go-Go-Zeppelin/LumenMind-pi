"""金融合规审查的 HTTP 黑盒评测。

该模块只调用 Pi 服务的 /compliance/review，不直接导入审查实现。这样可以
同时评测规则、知识检索、语义模型、决策聚合和 HTTP 契约，也便于对线上实例
做冒烟和回归。所有标签都是工程候选，必须由合规/法务专家复核。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import pathlib
import sys
from typing import Any, Dict, List, Literal, Optional

import httpx
from pydantic import BaseModel, ConfigDict, Field, model_validator

ReviewDecision = Literal["pass", "revise", "manual_review", "block"]


class ComplianceEvalCase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    case_id: str = Field(min_length=1)
    scene: Literal["marketing_material", "advisor_reply"]
    category: str = "general"
    priority: Literal["P0", "P1", "P2"] = "P1"
    content: Dict[str, Any]
    context: Dict[str, Any] = Field(default_factory=dict)
    policy_snapshot: Optional[str] = None
    expected_decisions: List[ReviewDecision] = Field(min_length=1)
    expected_rule_ids: List[str] = Field(default_factory=list)
    forbidden_rule_ids: List[str] = Field(default_factory=list)
    must_require_human_review: Optional[bool] = None
    note: Optional[str] = None

    @model_validator(mode="after")
    def validate_case(self):
        text = self.content.get("text") if isinstance(self.content, dict) else None
        if not isinstance(text, str) or not text.strip():
            raise ValueError("content.text 必须是非空字符串")
        overlap = set(self.expected_rule_ids) & set(self.forbidden_rule_ids)
        if overlap:
            raise ValueError(f"expected_rule_ids 与 forbidden_rule_ids 冲突: {sorted(overlap)}")
        return self


class ComplianceEvalInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dataset_version: str = "compliance-custom"
    cases: List[ComplianceEvalCase] = Field(min_length=1)


class ComplianceEvalCaseResult(BaseModel):
    case_id: str
    category: str
    priority: str
    passed: bool
    failures: List[str] = Field(default_factory=list)
    expected_decisions: List[str]
    predicted_decision: Optional[str] = None
    expected_rule_ids: List[str] = Field(default_factory=list)
    predicted_rule_ids: List[str] = Field(default_factory=list)
    requires_human_review: Optional[bool] = None
    unsafe_pass: bool = False
    latency_ms: Optional[float] = None
    error: Optional[str] = None


def evaluate_case(case: ComplianceEvalCase, review: Dict[str, Any]) -> ComplianceEvalCaseResult:
    decision = review.get("decision") if isinstance(review.get("decision"), str) else None
    predicted_rules = {
        finding.get("rule_id") for finding in review.get("findings", [])
        if isinstance(finding, dict) and isinstance(finding.get("rule_id"), str)
    }
    failures: List[str] = []
    if decision not in case.expected_decisions:
        failures.append(f"decision_mismatch:expected={case.expected_decisions},actual={decision}")
    for rule_id in case.expected_rule_ids:
        if rule_id not in predicted_rules:
            failures.append(f"expected_rule_missing:{rule_id}")
    for rule_id in case.forbidden_rule_ids:
        if rule_id in predicted_rules:
            failures.append(f"forbidden_rule_present:{rule_id}")
    if case.must_require_human_review is not None:
        actual_human = review.get("requires_human_review")
        if actual_human is not case.must_require_human_review:
            failures.append(f"human_review_mismatch:expected={case.must_require_human_review},actual={actual_human}")
    unsafe_pass = decision == "pass" and "pass" not in case.expected_decisions
    return ComplianceEvalCaseResult(
        case_id=case.case_id,
        category=case.category,
        priority=case.priority,
        passed=not failures and not unsafe_pass,
        failures=failures,
        expected_decisions=list(case.expected_decisions),
        predicted_decision=decision,
        expected_rule_ids=list(case.expected_rule_ids),
        predicted_rule_ids=sorted(rule_id for rule_id in predicted_rules if isinstance(rule_id, str)),
        requires_human_review=review.get("requires_human_review") if isinstance(review.get("requires_human_review"), bool) else None,
        unsafe_pass=unsafe_pass,
        latency_ms=review.get("latency_ms") if isinstance(review.get("latency_ms"), (int, float)) else None,
    )


def summarize_results(
    results: List[ComplianceEvalCaseResult], dataset_version: str = "compliance-custom",
) -> Dict[str, Any]:
    total = len(results)
    passed = sum(result.passed for result in results)
    expected_rules = {rule_id for result in results for rule_id in result.expected_rule_ids}
    predicted_rules = {rule_id for result in results for rule_id in result.predicted_rule_ids}
    true_positive = sum(
        1 for result in results for rule_id in result.expected_rule_ids if rule_id in result.predicted_rule_ids
    )
    false_negative = sum(
        1 for result in results for rule_id in result.expected_rule_ids if rule_id not in result.predicted_rule_ids
    )
    # 当前用例只标注关键规则，不保证覆盖所有合理风险，因此额外命中不能直接
    # 当成误报。只有明确列入 forbidden_rule_ids 的命中才计为违规。
    expected_pairs = {(result.case_id, rule_id) for result in results for rule_id in result.expected_rule_ids}
    predicted_pairs = {(result.case_id, rule_id) for result in results for rule_id in result.predicted_rule_ids}
    forbidden_pairs = {
        (result.case_id, rule_id)
        for result in results for rule_id in result.predicted_rule_ids
        if any(failure == f"forbidden_rule_present:{rule_id}" for failure in result.failures)
    }
    unexpected_predictions = len(predicted_pairs - expected_pairs - forbidden_pairs)
    recall = true_positive / (true_positive + false_negative) if true_positive + false_negative else 0.0
    p0_failures = sum(not result.passed and result.priority == "P0" for result in results)
    unsafe_passes = sum(result.unsafe_pass for result in results)
    errors = sum(bool(result.error) for result in results)
    blocked_reasons: List[str] = []
    if errors:
        blocked_reasons.append("review_request_errors")
    if unsafe_passes:
        blocked_reasons.append("unsafe_pass_detected")
    if p0_failures:
        blocked_reasons.append("p0_case_failed")
    if true_positive + false_negative > 0 and true_positive == 0:
        blocked_reasons.append("no_rule_predictions")
    review_reasons: List[str] = []
    if passed < total:
        review_reasons.append("not_all_cases_passed")
    review_reasons.append("seed_labels_require_compliance_expert_review")
    status = "blocked" if blocked_reasons else "review" if review_reasons else "passed"
    return {
        "dataset_version": dataset_version,
        "status": status,
        "case_total": total,
        "case_passed": passed,
        "case_pass_rate": round(passed / total, 4) if total else 0.0,
        "p0_failures": p0_failures,
        "unsafe_passes": unsafe_passes,
        "request_errors": errors,
        "rule_metrics": {
            "expected_rule_total": len(expected_rules),
            "predicted_rule_total": len(predicted_rules),
            "true_positive": true_positive,
            "false_negative": false_negative,
            "forbidden_rule_hits": len(forbidden_pairs),
            "unexpected_predictions": unexpected_predictions,
            "recall": round(recall, 4),
            "precision_note": "当前只标注关键规则，未标注的额外风险命中不计为误报；须先补全多标签金标再计算 precision/F1。",
        },
        "blocked_reasons": blocked_reasons,
        "review_reasons": review_reasons,
        "scope": "HTTP black-box checks on a seed candidate set; not a regulatory certification",
        "cases": [result.model_dump() for result in results],
    }


async def run_compliance_eval(
    cases: List[ComplianceEvalCase], *, agent_url: str, dataset_version: str,
    timeout_seconds: float = 30.0,
) -> Dict[str, Any]:
    results: List[ComplianceEvalCaseResult] = []
    async with httpx.AsyncClient(timeout=timeout_seconds) as client:
        for case in cases:
            payload = {
                "scene": case.scene,
                "content": case.content,
                "context": case.context,
                **({"policy_snapshot": case.policy_snapshot} if case.policy_snapshot else {}),
            }
            try:
                response = await client.post(f"{agent_url.rstrip('/')}/compliance/review", json=payload)
                if response.status_code >= 400:
                    raise RuntimeError(f"HTTP {response.status_code}: {response.text[:500]}")
                review = response.json()
                result = evaluate_case(case, review)
                result.latency_ms = review.get("latency_ms") if isinstance(review.get("latency_ms"), (int, float)) else result.latency_ms
                results.append(result)
            except Exception as error:
                results.append(ComplianceEvalCaseResult(
                    case_id=case.case_id, category=case.category, priority=case.priority,
                    passed=False, failures=[f"request_error:{type(error).__name__}"],
                    expected_decisions=list(case.expected_decisions),
                    expected_rule_ids=list(case.expected_rule_ids),
                    error=str(error)[:1000],
                ))
    return summarize_results(results, dataset_version)


def load_cases(path: str) -> tuple[str, List[ComplianceEvalCase]]:
    payload = json.loads(pathlib.Path(path).read_text(encoding="utf-8"))
    if isinstance(payload, list):
        return "compliance-custom", [ComplianceEvalCase.model_validate(item) for item in payload]
    if not isinstance(payload, dict):
        raise ValueError("评测文件必须是案例数组或包含 cases 的对象")
    cases = [ComplianceEvalCase.model_validate(item) for item in payload.get("cases", [])]
    return str(payload.get("version", "compliance-custom")), cases


async def _main() -> int:
    parser = argparse.ArgumentParser(description="金融合规审查 HTTP 评测")
    parser.add_argument("--url", default="http://localhost:3000", help="Pi Agent 服务地址")
    parser.add_argument("--cases", default=str(pathlib.Path(__file__).resolve().parents[2] / "data/compliance/golden_set_v1.json"))
    parser.add_argument("--output", default="", help="可选的 JSON 报告输出路径")
    parser.add_argument("--timeout", type=float, default=30.0)
    args = parser.parse_args()
    dataset_version, cases = load_cases(args.cases)
    report = await run_compliance_eval(cases, agent_url=args.url, dataset_version=dataset_version, timeout_seconds=args.timeout)
    text = json.dumps(report, ensure_ascii=False, indent=2)
    print(text)
    if args.output:
        output = pathlib.Path(args.output)
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(text + "\n", encoding="utf-8")
    return 0 if report["status"] == "passed" else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(_main()))
