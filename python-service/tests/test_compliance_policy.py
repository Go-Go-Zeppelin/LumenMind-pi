"""合规制度知识库的 metadata 与过滤契约。"""
import sys
import types

if "chromadb" not in sys.modules:
    sys.modules["chromadb"] = types.ModuleType("chromadb")

from mcp.knowledge_base import KnowledgeBase


class Collection:
    def __init__(self):
        self.calls = []
        self.rows = [
            ("a", "投顾营销材料不得承诺收益。投资有风险。", {"title": "营销口径", "doc_id": "A", "version": "v1", "channel": "wechat_article", "product_type": "fund", "effective_from": "2025-01-01", "effective_to": "2099-12-31"}),
            ("b", "适当性程序应在推荐前完成。", {"title": "适当性制度", "doc_id": "B", "version": "v2", "channel": "app_chat", "product_type": "fund", "effective_from": "2025-01-01", "effective_to": "2099-12-31"}),
            ("c", "客户个人信息处理应遵循最小必要原则。", {"title": "数据合规", "doc_id": "C", "version": "v1", "channel": "all", "product_type": "all", "effective_from": "2020-01-01", "effective_to": "2099-12-31"}),
        ]

    def count(self):
        return len(self.rows)

    def query(self, **_kwargs):
        return {
            "ids": [[row[0] for row in self.rows]],
            "documents": [[row[1] for row in self.rows]],
            "metadatas": [[row[2] for row in self.rows]],
            "distances": [[0.1, 0.2, 0.3]],
        }

    def upsert(self, ids, documents, metadatas):
        self.calls.append({"ids": ids, "documents": documents, "metadatas": metadatas})


def knowledge():
    kb = KnowledgeBase.__new__(KnowledgeBase)
    kb._collection = Collection()
    kb.retrieval_mode = "dense"
    return kb


def test_add_documents_preserves_compliance_metadata():
    kb = knowledge()
    count = kb.add_documents([{
        "title": "营销审查口径",
        "content": "不得承诺收益。",
        "metadata": {
            "doc_id": "POLICY-1",
            "version": "v3",
            "channel": "wechat_article",
            "product_type": "fund",
            "effective_from": "2025-01-01",
            "ignored_object": {"bad": True},
        },
    }])
    assert count == 1
    stored = kb._collection.calls[0]["metadatas"][0]
    assert stored["doc_id"] == "POLICY-1"
    assert stored["version"] == "v3"
    assert stored["channel"] == "wechat_article"
    assert "ignored_object" not in stored


def test_compliance_search_filters_channel_and_preserves_metadata():
    kb = knowledge()
    results = kb.search_compliance(
        "投顾营销合规要求", 10, channel="wechat_article", product_type="fund",
        policy_as_of="2026-01-01",
    )
    ids = {item["id"] for item in results}
    assert "a" in ids
    assert "c" in ids
    assert "b" not in ids
    marketing = next(item for item in results if item["id"] == "a")
    assert marketing["metadata"]["version"] == "v1"
    assert marketing["metadata"]["channel"] == "wechat_article"


def test_compliance_search_filters_out_inactive_policy():
    kb = knowledge()
    kb._collection.rows[0] = (
        "a", "旧制度", {"title": "旧制度", "doc_id": "A", "version": "v0", "channel": "all", "product_type": "all",
                      "effective_from": "2020-01-01", "effective_to": "2021-01-01"}
    )
    results = kb.search_compliance("旧制度", 10, policy_as_of="2026-01-01")
    assert "a" not in {item["id"] for item in results}


def test_compliance_policy_search_http_contract(monkeypatch):
    from fastapi.testclient import TestClient
    from api import main

    class FakeComplianceKnowledge:
        async def search_compliance_async(self, query, top_k, *, channel=None, product_type=None, policy_as_of=None):
            return [{
                "id": "chunk-1", "title": "营销口径", "content": "不得承诺收益。",
                "score": 0.9, "metadata": {"channel": channel, "product_type": product_type, "version": "v1"},
            }]

        async def doc_count_async(self):
            return 1

    monkeypatch.setattr(main, "_compliance_knowledge", FakeComplianceKnowledge())
    client = TestClient(main.app)
    response = client.post("/compliance/policy/search", json={
        "query": "收益承诺", "top_k": 5, "channel": "wechat_article",
        "product_type": "fund", "policy_as_of": "2026-10-01",
    })
    assert response.status_code == 200
    payload = response.json()
    assert payload["results"][0]["id"] == "chunk-1"
    assert payload["policy_filters"] == {
        "channel": "wechat_article", "product_type": "fund", "policy_as_of": "2026-10-01",
    }
