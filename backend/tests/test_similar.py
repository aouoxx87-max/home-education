import json
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from test_learning import BASE, select

from app.subjects.math import similar
from app.subjects.math.papers import storage


def payload():
    return [
        {
            "kind": "kite",
            "a": a,
            "b": 4,
            "unit": "dm",
            "answerUnit": "dm²",
            "steps": [a * 2, a * 4],
            "answer": a * 4,
            "blankId": "answer",
        }
        for a in (6, 8, 10)
    ]


@pytest.mark.parametrize(
    "bad",
    ["duplicate", "unit", "steps", "answer", "source", "count", "unknown", "blank"],
)
def test_rejects_contradictions(bad):
    qs = payload()
    if bad == "duplicate":
        qs[2] = qs[0]
    elif bad == "count":
        qs.pop()
    elif bad == "source":
        qs[0].update(a=7, b=3, steps=[10.5, 21], answer=21)
    else:
        k, v = {
            "unit": ("answerUnit", "cm²"),
            "steps": ("steps", [24]),
            "answer": ("answer", 12),
            "unknown": ("code", "ignored?"),
            "blank": ("blankId", "other"),
        }[bad]
        qs[0][k] = v
    with pytest.raises((ValueError, similar.Failure)):
        similar.validate(
            {"kind": "kite", "unit": "dm", "a": 7, "b": 3},
            json.dumps({"questions": qs}),
        )


def test_batch_failures_concurrency_and_restart(collection, monkeypatch):
    c, paper, qs = collection
    q = qs[0]
    select(c, paper, [q])
    base = f"{BASE}/questions/{q['id']}/similar"

    def start(key):
        return c.post(
            base, json={"requestId": key, "versionId": q["versionId"]}
        ).json()["batchId"]

    def get(bid):
        return c.get(BASE + "/similar/" + bid).json()

    monkeypatch.delenv("SEED_API_KEY", raising=False)
    bid = start("missing")
    assert get(bid)["code"] == "key" and start("missing") == bid

    def timeout(_):
        raise similar.Failure("timeout")

    monkeypatch.setattr(similar, "call_ark", timeout)
    assert get(start("slow"))["code"] == "timeout"
    monkeypatch.setattr(similar, "call_ark", lambda _: "bad")
    assert get(start("bad"))["code"] == "invalid"
    entered, finish = threading.Event(), threading.Event()
    calls = []

    def mock(source):
        calls.append(source)
        entered.set()
        assert finish.wait(10)
        return json.dumps({"questions": payload()})

    monkeypatch.setattr(similar, "call_ark", mock)
    with ThreadPoolExecutor(2) as pool:
        running = pool.submit(start, "new")
        assert entered.wait(5)
        bid = start("concurrent")
        assert get(bid)["status"] == "running"
        finish.set()
        assert running.result() == bid
    assert calls == [{"kind": "kite", "unit": "dm", "a": 7, "b": 3}]
    assert start("again") == bid
    select(c, paper, [qs[1]])
    assert (
        c.post(
            f"{BASE}/questions/{qs[1]['id']}/similar",
            json={"versionId": qs[1]["versionId"], "requestId": "concurrent"},
        ).status_code
        == 409
    )
    result = get(bid)
    assert len(result["items"]) == 3
    for item, ans in zip(result["items"], (24, 32, 40)):
        body = {
            "versionId": item["versionId"],
            "answers": {"answer": str(ans)},
            "submissionId": item["id"],
        }
        assert c.post(
            BASE + "/questions/" + item["id"] + "/attempts", json=body
        ).json() == {"verdict": "correct", "corrected": False}
    assert c.get(BASE + "/mistakes?status=pending").json()["total"] == 2
    with storage.database() as db:
        db.execute("UPDATE generation_batches SET status='running' WHERE id=?", (bid,))
    storage.initialize()
    assert get(bid)["code"] == "interrupted"


@pytest.mark.parametrize(
    "status,code", [(429, "rate"), (503, "upstream"), (302, "upstream"), (0, "timeout")]
)
def test_transport_never_follows_status_or_discloses_request(monkeypatch, status, code):
    monkeypatch.setenv("SEED_API_KEY", "unit-test-placeholder")

    class Transport:
        def __init__(self, host, timeout):
            assert host == "ark.cn-beijing.volces.com" and timeout > 0

        def request(self, method, path, body, headers):
            assert method == "POST" and path == "/api/v3/chat/completions"
            assert json.loads(body)["model"] == similar.MODEL
            if not status:
                raise TimeoutError()

        def getresponse(self):
            return self

        def read(self, n):
            return b"{}"

        def close(self):
            pass

    Transport.status = status
    monkeypatch.setattr(similar.http.client, "HTTPSConnection", Transport)
    with pytest.raises(similar.Failure, match=code):
        similar.call_ark({"kind": "kite", "unit": "dm", "a": 7, "b": 3})
