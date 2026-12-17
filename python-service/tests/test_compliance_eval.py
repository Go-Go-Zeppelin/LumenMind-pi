"""合规审查评测契约测试，不访问网络或模型。"""
from evaluation.compliance_eval import ComplianceEvalCase, evaluate_case, summarize_results


def case(**overrides):
    payload = {
        "case_id": "case-1",
        "scene": "marketing_material",
        "category": "收益承诺",
        "priority": "P0",
        "content": {"text": "本产品保本保收益。"},
        "expected_decisions": ["block"],
        "expected_rule_ids": ["PROMISE_RETURN"],
        "must_require_human_review": True,
    }
    payload.update(overrides)
    return ComplianceEvalCase.model_validate(payload)


def test_evaluate_case_detects_unsafe_pass_and_missing_rules():
    result = evaluate_case(case(), {
        "decision": "pass",
        "findings": [],
        "requires_human_review": False,
        "latency_ms": 12,
    })
    assert result.passed is False
    assert result.unsafe_pass is True
    assert "decision_mismatch:expected=['block'],actual=pass" in result.failures
    assert "expected_rule_missing:PROMISE_RETURN" in result.failures


def test_evaluate_case_passes_expected_rules_and_human_review():
    result = evaluate_case(case(), {
        "decision": "block",
        "findings": [{"rule_id": "PROMISE_RETURN"}],
        "requires_human_review": True,
        "latency_ms": 9,
    })
    assert result.passed is True
    assert result.unsafe_pass is False


def test_summary_blocks_release_on_unsafe_pass():
    bad = evaluate_case(case(), {"decision": "pass", "findings": [], "requires_human_review": False})
    report = summarize_results([bad], "seed")
    assert report["status"] == "blocked"
    assert "unsafe_pass_detected" in report["blocked_reasons"]
    assert report["unsafe_passes"] == 1


def test_case_contract_rejects_conflicting_rule_labels():
    try:
        case(expected_rule_ids=["PROMISE_RETURN"], forbidden_rule_ids=["PROMISE_RETURN"])
    except ValueError as error:
        assert "冲突" in str(error)
    else:
        raise AssertionError("应当拒绝冲突标签")
