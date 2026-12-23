import base64
import io
import json

import pytest
from PIL import Image
from test_vision import candidate

from app.subjects.math.papers import vision


class Upstream:
    status = 200
    finish = "stop"
    content = json.dumps(
        {"schemaVersion": 1, "questions": [candidate()], "warnings": []}
    )
    fail = False
    calls = 0

    def __init__(self, host, timeout):
        assert host == "ark.cn-beijing.volces.com" and timeout > 0

    def request(self, method, path, body, headers):
        type(self).calls += 1
        assert method == "POST" and path == "/api/v3/chat/completions"
        assert headers["Authorization"] == "Bearer only-test-value"
        payload = json.loads(body)
        assert payload["model"] == "ep-20260810212613-7jpn6"
        uri = payload["messages"][1]["content"][1]["image_url"]["url"]
        with Image.open(io.BytesIO(base64.b64decode(uri.split(",")[1]))) as im:
            assert im.size == (160, 201) and not im.getexif()
        if self.fail:
            raise TimeoutError

    def getresponse(self):
        return self

    def getheader(self, name):
        return "8" if name == "Retry-After" else None

    def read(self, n):
        return json.dumps(
            {
                "choices": [
                    {"finish_reason": self.finish, "message": {"content": self.content}}
                ]
            }
        ).encode()

    def close(self):
        pass


@pytest.mark.parametrize(
    "status,finish,content,fail,error",
    [
        (200, "stop", Upstream.content, False, None),
        (200, "length", "", False, "truncated"),
        (200, "stop", "not json", False, "invalid_json"),
        (401, "stop", "", False, "configuration"),
        (403, "stop", "", False, "configuration"),
        (429, "stop", "", False, "rate_limit"),
        (503, "stop", "", False, "upstream_503"),
        (400, "stop", "", False, "upstream_400"),
        (200, "stop", "", True, "timeout"),
    ],
)
def test_single_call(monkeypatch, caplog, status, finish, content, fail, error):
    for k, v in {
        "status": status,
        "finish": finish,
        "content": content,
        "fail": fail,
        "calls": 0,
    }.items():
        monkeypatch.setattr(Upstream, k, v)
    monkeypatch.setattr(vision.http.client, "HTTPSConnection", Upstream)
    monkeypatch.setenv("SEED_API_KEY", "only-test-value")
    im = Image.new("RGB", (160, 201), "white")
    if error:
        with pytest.raises(vision.Fault) as exc:
            vision.transcribe(im, "page")
        assert exc.value.code == error
        if error == "rate_limit":
            assert exc.value.wait == 8
    else:
        assert len(vision.transcribe(im, "page")[0]) == 1
    assert (
        Upstream.calls == 1
        and "only-test-value" not in caplog.text
        and "base64" not in caplog.text
    )


def test_missing_key_never_connects(monkeypatch):
    monkeypatch.delenv("SEED_API_KEY", raising=False)
    monkeypatch.setattr(
        vision.http.client, "HTTPSConnection", lambda *_: pytest.fail("不应建立连接")
    )
    with pytest.raises(vision.Fault) as exc:
        vision.transcribe(None, "single")
    assert exc.value.code == "configuration"
