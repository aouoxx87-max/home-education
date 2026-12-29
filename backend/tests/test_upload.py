import base64
import hashlib
import json
import socket
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from email import policy
from email.parser import BytesParser
from io import BytesIO
from threading import Barrier, Event, Thread, get_ident
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock

import httpx
import pytest
from fastapi.testclient import TestClient
from openai import APITimeoutError, OpenAI, OpenAIError
from PIL import Image
from starlette.datastructures import FormData
from starlette.formparsers import MultiPartException

from app.llm_module import llm_service as llm
from app.llm_module import picture_system_prompt, question_system_prompt
from app.llm_module.llm_service import IMAGE_PATH
from app.main import app, create_app
from app.upload_module import upload_dao, upload_service
from app.upload_module.upload_dao import database

ORIGIN = "http://127.0.0.1:18765"
HEADERS = {"X-Xiaoxiao-Request": "1", "Origin": ORIGIN}


def local_client(application=app, host="127.0.0.1"):
    return TestClient(
        application,
        base_url=ORIGIN,
        headers=HEADERS,
        follow_redirects=False,
        client=(host, 41981),
    )


URL = "/upload"
QUERY = URL + "/query"
IDENTIFY = "/picture/identifucation"
GENERATE = "/picture/generate"
MODEL_PATHS = [IDENTIFY, GENERATE + "?data=synthetic-only"]


@pytest.fixture(autouse=True)
def offline(monkeypatch, tmp_path):
    def forbidden(*args, **kwargs):
        pytest.fail("original uploads must not start recognition, tasks or network I/O")

    for module, name in [
        (socket.socket, "connect"),
        (socket.socket, "connect_ex"),
        (ThreadPoolExecutor, "submit"),
    ]:
        monkeypatch.setattr(module, name, forbidden)
    monkeypatch.setenv("XINGYA_VISION_DIR", str(tmp_path))
    monkeypatch.delenv("XINGYA_VITE_PORT", raising=False)
    monkeypatch.setattr(llm, "os", SimpleNamespace(getenv=forbidden))
    monkeypatch.setattr(llm, "IMAGE_PATH", SimpleNamespace(read_bytes=forbidden))
    monkeypatch.setattr(llm, "OpenAI", forbidden)
    monkeypatch.setattr(llm, "DefaultHttpxClient", forbidden)


def pic(fmt="PNG", color="red", **opts):
    out = BytesIO()
    with Image.new("RGB" if fmt == "JPEG" else "RGBA", (8, 200), color) as im:
        im.save(out, fmt, **opts)
    return out.getvalue()


def checked(r, status):
    assert "set-cookie" not in r.headers
    assert "access-control-allow-origin" not in r.headers
    assert r.status_code == status, r.content[:200]
    assert r.headers["cache-control"] == "private, no-store"
    if status >= 400:
        assert isinstance(r.json()["detail"], str)
    return r


def save(c, data, status=201):
    # File name and reported type are not authoritative.
    return checked(
        c.post(URL, files={"image": ("ignored.xyz", data, "text/plain")}), status
    )


def recent(c):
    r = checked(c.get(QUERY), 200)
    msg = BytesParser(policy=policy.default).parsebytes(
        b"Content-Type: " + r.headers["content-type"].encode() + b"\r\n\r\n" + r.content
    )
    assert msg.get_content_type() == "multipart/form-data"
    manifest, *parts = list(msg.iter_parts())
    assert manifest.get_param("name", header="content-disposition") == "items"
    assert manifest.get_filename() is None
    items = json.loads(manifest.get_payload(decode=True))
    assert len(parts) == len(items) <= 6
    blobs = []
    for item, part in zip(items, parts, strict=True):
        assert (
            item["image"]
            == f"image_{item['question_id']}"
            == part.get_param("name", header="content-disposition")
        )
        assert type(item["status"]) is int and item["status"] in (0, 1, 2)
        assert item["create_time"].endswith("Z") and "T" in item["create_time"]
        blobs.append(part.get_payload(decode=True))
        ext = "png" if blobs[-1].startswith(upload_service.PNG) else "jpg"
        assert part.get_filename() == f"{item['image']}.{ext}"
        assert part.get_content_type() == (
            "image/png" if blobs[-1].startswith(upload_service.PNG) else "image/jpeg"
        )
    return items, blobs


@pytest.mark.parametrize("static", [False, True])
def test_routes_and_retired_paths(tmp_path, static):
    """核对所有路由及必填参数，旧路径与别名均不应可用。"""
    dist = tmp_path / "dist"
    if static:
        dist.mkdir()
        (dist / "index.html").write_text("<html>test</html>")
    application = create_app(dist)
    expected = [
        (URL, {"POST"}, "save_upload"),
        (QUERY, {"GET"}, "query_recent"),
        ("/upload/identify", {"POST"}, "identify_original"),
        ("/upload/delete", {"DELETE"}, "delete_original"),
        (IDENTIFY, {"GET"}, "identify_picture"),
        (GENERATE, {"GET"}, "generate_picture"),
    ]
    if static:
        expected.append(("", None, "frontend"))
    assert [
        (r.path, getattr(r, "methods", None), r.name) for r in application.routes
    ] == expected
    paths = application.openapi()["paths"]
    assert {path: set(ops) for path, ops in paths.items()} == {
        URL: {"post"},
        QUERY: {"get"},
        "/upload/identify": {"post"},
        "/upload/delete": {"delete"},
        IDENTIFY: {"get"},
        GENERATE: {"get"},
    }
    generation = paths[GENERATE]["get"]
    assert "requestBody" not in generation
    assert set(generation["responses"]["200"]["content"]) == {"text/plain"}
    (param,) = generation["parameters"]
    assert param["name"] == "data" and param["in"] == "query"
    assert param["required"] and param["schema"]["type"] == "string"
    assert "requestBody" not in paths[IDENTIFY]["get"]
    assert set(paths[IDENTIFY]["get"]["responses"]["200"]["content"]) == {"text/plain"}
    for path, method, operation_id, status in [
        (URL, "post", "save_upload_upload_post", "201"),
        (QUERY, "get", "query_recent_upload_query_get", "200"),
        (IDENTIFY, "get", "identify_picture_picture_identifucation_get", "200"),
    ]:
        op = paths[path][method]
        assert op["operationId"] == operation_id
        assert not op.get("parameters")
        assert set(op["responses"]) == {status}

    with local_client(application) as c:
        assert c.get("/").status_code == (200 if static else 404)
        for operation in retired:
            method, path = operation.split()
            reply = c.request(
                method,
                path,
                files={"image": ("a.png", pic())} if method == "POST" else None,
            )
            assert reply.status_code in (404, 405), operation
            assert "location" not in reply.headers
            assert "set-cookie" not in reply.headers
        assert recent(c) == ([], [])
        assert save(c, pic()).json()["question_id"] == 1


retired = """POST /math/upload
GET /math/upload/query
POST /upload/
GET /upload/query/
GET /picture/generate/
GET /upload/picture/generate
POST /picture/generate
HEAD /picture/generate
OPTIONS /picture/generate
GET /picture/identifucation/
GET /picture/identification
GET /upload/picture/identifucation
POST /picture/identifucation
HEAD /picture/identifucation
OPTIONS /picture/identifucation
GET /docs
GET /redoc
GET /openapi.json
GET /vision.sqlite3
POST /api/session
GET /api/session
DELETE /api/session
POST /api/subjects/math/papers/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/mistakes
GET /api/subjects/math/mistakes
GET /api/subjects/math/questions/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
GET /api/subjects/math/assets/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
POST /api/subjects/math/questions/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/attempts
GET /api/subjects/math/questions/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/explanation
GET /api/subjects/math/questions/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/last-attempt
GET /api/subjects/math/practice
GET /api/subjects/math/exams
GET /api/subjects/math/daily-summary
GET /api/subjects/math/papers
POST /api/subjects/math/papers
GET /api/subjects/math/papers/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
POST /api/subjects/math/papers/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/retry
GET /api/subjects/math/papers/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/files/page.png
PUT /api/subjects/math/papers/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/questions/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
POST /api/subjects/math/papers/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/questions
POST /api/subjects/math/papers/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/order
POST /api/subjects/math/questions/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/similar
GET /api/subjects/math/similar/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
GET /api/subjects/chinese/mistakes
GET /api/subjects/chinese/practice
GET /api/subjects/chinese/exams
GET /api/subjects/chinese/daily-summary
GET /api/subjects/english/mistakes
GET /api/subjects/english/practice
GET /api/subjects/english/exams
GET /api/subjects/english/daily-summary""".splitlines()


@pytest.mark.parametrize(
    "bad",
    [
        {"Host": "evil.localhost:18765"},
        {"Host": "127.0.0.1:5173", "Origin": "http://127.0.0.1:5173"},
        {"Host": "example.org:18765", "X-Forwarded-Host": "127.0.0.1:18765"},
        {"Origin": "null"},
        {"Origin": "http://127.0.0.1:18766"},
        {"Origin": "https://127.0.0.1:18765"},
        {"Origin": "http://localhost:18765"},
        {"Origin": "https://example.org"},
        {"Sec-Fetch-Site": "same-site"},
        {"Sec-Fetch-Site": "cross-site"},
        {"Referer": "http://127.0.0.1:18765.evil.test/"},
    ],
)
def test_rejected_sources(bad, monkeypatch):
    """验证四个接口都拒绝无效来源。"""
    with local_client() as c:
        with monkeypatch.context() as scoped:
            scoped.setattr(
                upload_service, "query_recent", Mock(side_effect=AssertionError)
            )
            scoped.setattr(
                upload_service, "save_upload", Mock(side_effect=AssertionError)
            )
            checked(c.post(URL, headers=bad), 403)
            checked(c.get(QUERY, headers=bad), 403)
            for path in MODEL_PATHS:
                checked(c.get(path, headers=bad), 403)
        assert recent(c) == ([], [])


def test_browser_boundary():
    """检查实际回环地址、上传标记和跨站预检。"""
    with local_client(host="192.0.2.1") as c:
        checked(c.get(QUERY, headers={"X-Forwarded-For": "127.0.0.1"}), 403)
        checked(c.get(IDENTIFY, headers={"X-Forwarded-For": "127.0.0.1"}), 403)
        save(c, pic(), 403)
    with local_client() as c:
        del c.headers["origin"]
        assert recent(c) == ([], [])
        save(c, pic(), 403)
        del c.headers["x-xiaoxiao-request"]
        checked(c.get(QUERY), 403)
        c.headers["Origin"] = ORIGIN
        save(c, pic(), 403)
        for markers in [
            [("X-Xiaoxiao-Request", "0")],
            [("X-Xiaoxiao-Request", "1")] * 2,
        ]:
            checked(c.get(QUERY, headers=markers), 403)
            checked(c.post(URL, headers=markers), 403)
        c.headers["Origin"] = "https://example.org"
        save(c, pic(), 403)
        checked(c.get(QUERY), 403)
        r = c.options(
            URL,
            headers={
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "X-Xiaoxiao-Request",
            },
        )
        assert r.status_code in (403, 405)
        assert "access-control-allow-origin" not in r.headers
        assert r.headers["cache-control"] == "private, no-store"
    with local_client() as a, closing(local_client()) as b:
        assert recent(a) == ([], [])
        a.headers.update(
            {
                "Origin": "http://ark-vision.localhost:18765",
                "Host": "ark-vision.localhost:18765",
                "Sec-Fetch-Site": "same-origin",
            }
        )
        save(a, pic())
        assert recent(b)[1] == [pic()]
        assert not a.cookies and not b.cookies


def test_bytes_order_retention_and_restart(tmp_path):
    exif = Image.Exif()
    exif[274] = 6
    exif[270] = "synthetic orientation fixture"
    blobs = [pic(), pic(color=(2, 5, 7, 0)), pic("JPEG", exif=exif), pic(color="teal")]
    with local_client() as c:
        assert recent(c) == ([], [])
        receipts = [save(c, data).json() for data in blobs]
        assert [r["question_id"] for r in receipts] == [1, 2, 3, 4]
        with database() as db:
            assert [
                x[1:3] for x in db.execute("PRAGMA table_info(t_original_question)")
            ] == [
                ("question_id", "INTEGER"),
                ("image", "BLOB"),
                ("create_time", "TEXT"),
                ("status", "BIGINT"),
            ]
            assert [
                x[2:4]
                for x in db.execute("PRAGMA index_xinfo(original_recent)")
                if x[5]
            ] == [("create_time", 1), ("question_id", 1)]
            rows = db.execute(
                "SELECT question_id, image, create_time FROM t_original_question ORDER BY question_id"
            ).fetchall()
            assert [r["image"] for r in rows] == blobs
            assert [
                {
                    "question_id": r["question_id"],
                    "create_time": r["create_time"].replace(" ", "T") + "Z",
                }
                for r in rows
            ] == receipts
            db.execute(
                "UPDATE t_original_question SET create_time='2025-01-01 00:00:00'"
            )
        items, images = recent(c)
        assert [i["question_id"] for i in items] == [4, 3, 2, 1]
        assert all(i["create_time"] == "2025-01-01T00:00:00Z" for i in items)
        assert images == blobs[::-1]
    with local_client() as reboot:
        assert recent(reboot) == (items, images)
        with database() as db:
            assert (
                db.execute("SELECT count(*) FROM t_original_question").fetchone()[0]
                == 4
            )
            assert {
                row[0]
                for row in db.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                )
            } == {"sqlite_sequence", "t_original_question", "t_question"}
        assert list(tmp_path.iterdir()) == [tmp_path / "vision.sqlite3"]


def historical_rows(db):
    return [
        line
        for line in db.iterdump()
        if not any(
            name in line
            for name in ("t_original_question", "sqlite_sequence", "original_recent")
        )
    ]


@pytest.mark.parametrize("has_originals", [False, True])
def test_upgrade_preserves_history(tmp_path, monkeypatch, has_originals):
    main = tmp_path / "vision.sqlite3"
    if has_originals:
        upload_dao.initialize()
        upload_dao.save_original(pic())
    with database() as db:
        db.executescript("""
            CREATE TABLE papers(id TEXT PRIMARY KEY,stage TEXT,error TEXT);
            CREATE INDEX old_status ON papers(stage);
            INSERT INTO papers VALUES('old','read','');
            CREATE TABLE generation_batches(status TEXT,error TEXT);
            INSERT INTO generation_batches VALUES('running','');
            CREATE TABLE bank_questions(id INTEGER, image BLOB);
            INSERT INTO bank_questions VALUES(7,X'00FF');
        """)
        snapshot = list(db.iterdump())
        original_history = historical_rows(db)
    inode = main.stat().st_ino
    private = tmp_path / "originals" / "synthetic.sqlite3"
    private.parent.mkdir()
    private.write_bytes(b"untouched")
    asset = tmp_path / "old" / "page.png"
    asset.parent.mkdir()
    asset.write_bytes(pic())
    connect = sqlite3.connect

    def main_only(path, **kwargs):
        assert path == main
        return connect(path, **kwargs)

    monkeypatch.setattr(sqlite3, "connect", main_only)
    shared = pic(color="blue")
    with local_client() as a:
        assert recent(a)[1] == ([pic()] if has_originals else [])
        with database() as db:
            if has_originals:
                assert list(db.iterdump()) == snapshot
        assert save(a, shared).json()["question_id"] == (2 if has_originals else 1)
    with local_client() as b:
        assert recent(b)[1] == ([shared, pic()] if has_originals else [shared])
        with database() as db:
            assert historical_rows(db) == original_history
    assert main.stat().st_ino == inode
    assert private.read_bytes() == b"untouched"
    assert asset.read_bytes() == pic()


@pytest.mark.parametrize("corrupt", [False, True])
def test_invalid_database_rejected_in_place(tmp_path, corrupt):
    path = tmp_path / "vision.sqlite3"
    if corrupt:
        path.write_bytes(b"invalid database")
    else:
        with database() as db:
            db.execute("CREATE TABLE t_original_question(image TEXT)")
    before = path.read_bytes()
    with (
        pytest.raises(sqlite3.DatabaseError if corrupt else RuntimeError),
        local_client(),
    ):
        pytest.fail("unexpected startup")
    assert path.read_bytes() == before


@pytest.mark.parametrize("kind", ["apng-default", "text-crc"])
def test_png_integrity(kind):
    from original_samples import sample

    with local_client() as c:
        save(c, sample(kind), 422)
        assert recent(c) == ([], [])
        good = pic(color=(10, 20, 30, 0))
        assert save(c, good).json()["question_id"] == 1
        assert recent(c)[1] == [good]


def test_jpeg_scan_integrity():
    from original_samples import sample

    with local_client() as c:
        save(c, sample("short-scan"), 422)
        assert recent(c) == ([], [])
        for kind in ("baseline", "progressive", "restart", "cmyk"):
            data = sample(kind)
            save(c, data)
            assert recent(c)[1][0] == data


def test_form_format_and_limits():
    with local_client() as c:
        png = pic()
        extra = ("image", ("x.png", png))
        for fields in [
            [extra, extra],
            [extra, ("owner", (None, "123"))],
            [("wrong", ("x", png))],
            [("image", (None, "text"))],
        ]:
            checked(c.post(URL, files=fields), 422)
        checked(c.post(URL, json={"image": "x"}), 422)
        save(c, b"", 422)
        save(c, pic("GIF"), 415)
        save(c, png[:-28], 422)
        save(c, png[:-1], 422)
        save(c, pic("JPEG")[:-120], 422)
        save(
            c,
            pic(save_all=True, append_images=[Image.new("RGBA", (8, 200), "blue")]),
            422,
        )
        out = BytesIO()
        Image.new("1", (6001, 4000)).save(out, "PNG")
        save(c, out.getvalue(), 422)
        exact = png.ljust(upload_service.LIMIT, b"\0")
        save(c, exact + b"\0", 413)
        save(c, exact + bytes(128 * 1024), 413)
        assert recent(c) == ([], [])
        save(c, exact)
        assert recent(c)[1] == [exact]


def test_upload_closes_only_parsed_forms(monkeypatch):
    closed = []
    close = FormData.close

    async def record_close(form):
        await close(form)
        closed.append(list(form))

    monkeypatch.setattr(FormData, "close", record_close)
    with local_client() as c:
        error = {"detail": "仅可提交一个 image 文件字段"}
        headers = {"Content-Type": "multipart/form-data"}
        assert checked(c.post(URL, headers=headers), 422).json() == error
        assert closed == []

        headers = {"Content-Type": "multipart/form-data; boundary=empty"}
        empty = c.post(URL, headers=headers, content=b"--empty--\r\n")
        assert checked(empty, 422).json() == error
        wrong = c.post(URL, files={"wrong": ("x.png", pic())})
        assert checked(wrong, 422).json() == error
        assert closed == [[], ["wrong"]]

        assert save(c, pic()).json()["question_id"] == 1
        assert closed == [[], ["wrong"], ["image"]]
        failure = Mock(side_effect=[OSError(), MultiPartException("store")])
        monkeypatch.setattr(upload_service, "store", failure)
        assert save(c, pic(), 500).json() == {"detail": "截图存储暂不可用，请稍后重试"}
        assert len(closed) == 4
        with pytest.raises(MultiPartException, match="store"):
            save(c, pic())
        assert len(closed) == 5


def test_concurrent_first_writes(monkeypatch):
    with local_client() as a, closing(local_client()) as b:
        gate = Barrier(2, timeout=5)

        @contextmanager
        def simultaneous_writes():
            with database() as db:
                gate.wait()
                yield db

        first, second = pic(), pic(color="blue")
        results = []
        with monkeypatch.context() as scoped:
            scoped.setattr(upload_dao, "database", simultaneous_writes)
            thread = Thread(target=lambda: results.append(save(a, first).json()))
            thread.start()
            try:
                receipt = save(b, second).json()
            finally:
                thread.join(10)
        assert not thread.is_alive()
        images = {results[0]["question_id"]: first, receipt["question_id"]: second}
        assert sorted(images) == [1, 2]
        assert recent(a)[1] == [images[2], images[1]]


@pytest.mark.parametrize("existing", [False, True])
def test_storage_failure_rolls_back(tmp_path, monkeypatch, existing):
    with local_client() as c:
        if existing:
            save(c, pic())
        before = recent(c)

        @contextmanager
        def fail_commit():
            with database() as db:
                yield db
                raise sqlite3.OperationalError(f"injected error at {tmp_path}")

        with monkeypatch.context() as scoped:
            scoped.setattr(upload_dao, "database", fail_commit)
            assert str(tmp_path) not in save(c, pic(color="green"), 500).text
            assert str(tmp_path) not in checked(c.get(QUERY), 500).text
        assert recent(c) == before
        assert save(c, pic(color="blue")).json()["question_id"] == (
            2 if existing else 1
        )


def test_wrong_index_is_not_replaced(tmp_path):
    upload_dao.initialize()
    with database() as db:
        db.execute("DROP INDEX original_recent")
        db.execute(
            "CREATE INDEX original_recent ON t_original_question(create_time ASC)"
        )
    path = tmp_path / "vision.sqlite3"
    before = path.read_bytes()
    with pytest.raises(RuntimeError, match="索引不兼容"), local_client():
        pytest.fail("unexpected startup")
    assert path.read_bytes() == before


def test_private_storage_never_served(tmp_path, monkeypatch):
    monkeypatch.setenv("XINGYA_VISION_DIR", str(tmp_path / "private"))
    with pytest.raises(RuntimeError, match="静态资源"):
        create_app(tmp_path)


@pytest.fixture
def recognition(monkeypatch):
    assert str(IMAGE_PATH) == "/Users/bytedance/Desktop/应用题.png"
    fake = MagicMock()
    fake.getenv.return_value = "synthetic-key"
    fake.read_bytes.return_value = pic()
    fake.client = fake.OpenAI.return_value
    monkeypatch.setattr(llm, "os", fake)
    monkeypatch.setattr(llm, "IMAGE_PATH", fake)
    monkeypatch.setattr(llm, "OpenAI", fake.OpenAI)
    monkeypatch.setattr(llm, "DefaultHttpxClient", fake.transport)
    return fake


@pytest.mark.parametrize("path", MODEL_PATHS)
def test_model_rejected_before_io(recognition, path):
    """所有拒绝分支必须先于密钥、图片、传输和 SDK 访问。"""
    with local_client(host="192.0.2.1") as remote:
        remote.headers.clear()
        checked(remote.get(path), 403)
    with local_client() as c:
        save(c, pic())
        assert recent(c)[1] == [pic()]
        checked(c.get(path, headers={"Sec-Fetch-Dest": "image"}), 403)
        c.headers.clear()
        for header, value in [
            ("Purpose", "prefetch"),
            ("Sec-Purpose", "prefetch;prerender"),
            ("X-Moz", "prefetch"),
            ("X-Purpose", "preview"),
            ("X-Middleware-Prefetch", "1"),
            ("Sec-Fetch-Mode", "navigate"),
            ("Sec-Fetch-Mode", "no-cors"),
            ("Sec-Fetch-Mode", "cors, no-cors"),
            ("Sec-Fetch-Dest", "image"),
            ("Sec-Fetch-Dest", "script"),
            ("Sec-Fetch-Dest", "iframe"),
            ("Sec-Fetch-Dest", "document"),
            ("Sec-Fetch-Dest", "empty, image"),
            ("Sec-Fetch-User", "?1"),
            ("Sec-Fetch-Site", "none"),
            ("Sec-Fetch-Site", "same-site"),
            ("Sec-Fetch-Site", "cross-site"),
            ("Origin", "https://example.org"),
            ("Referer", "https://example.org/"),
            ("Host", "127.0.0.1:18766"),
        ]:
            checked(c.get(path, headers={header: value}), 403)
        for name, valid, invalid in [
            ("Host", "127.0.0.1:18765", "example.org"),
            ("Origin", ORIGIN, "null"),
            ("Referer", ORIGIN + "/", "https://example.org/"),
            ("Sec-Fetch-Site", "same-origin", "cross-site"),
            ("Sec-Fetch-Mode", "cors", "no-cors"),
            ("Sec-Fetch-Dest", "empty", "image"),
        ]:
            for values in [(valid, valid), (valid, invalid), (invalid, valid)]:
                headers = [(name, values[0]), (name.lower(), values[1])]
                checked(c.get(path, headers=headers), 403)
        if path == IDENTIFY:
            checked(c.get(IDENTIFY + "?model=other&path=x&text=y"), 400)
        checked(c.request("GET", path, content=b"not allowed"), 400)
        checked(c.get(path, headers={"Origin": "null"}), 403)
        checked(c.get(path, headers={"Host": "example.org:18765"}), 403)
    recognition.getenv.assert_not_called()
    recognition.read_bytes.assert_not_called()
    recognition.transport.assert_not_called()
    recognition.OpenAI.assert_not_called()
    recognition.client.responses.create.assert_not_called()
    recognition.client.close.assert_not_called()


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"X-Xiaoxiao-Request": "1"},
        {"X-Xiaoxiao-Request": "0"},
        {
            "Sec-Fetch-Site": "same-origin",
            "Sec-Fetch-Dest": "empty",
            "Sec-Fetch-Mode": "cors",
            "Referer": ORIGIN + "/",
        },
        {"Sec-Fetch-Mode": "same-origin", "Origin": ORIGIN},
    ],
)
@pytest.mark.parametrize("path", MODEL_PATHS)
def test_model_without_required_marker(recognition, headers, path):
    """两个模型接口均不依赖标记，兼容旧客户端。"""
    create = recognition.client.responses.create
    create.return_value = SimpleNamespace(output_text="  结果\n")
    with local_client() as c:
        c.headers.clear()
        assert checked(c.get(path, headers=headers), 200).content == "  结果\n".encode()
    create.assert_called_once()


@pytest.mark.parametrize("origin", [True, False])
def test_identification_text_and_messages(recognition, origin):
    """逐项核对 SDK 收到的系统原文、图片和指令，以及响应字节。"""
    output = "  \n<答案>地球\\frac{1}{2}</答案>\r\n\t "
    with local_client() as c:
        loop_thread = c.portal.call(get_ident)

        def respond(**kwargs):
            assert get_ident() != loop_thread
            return SimpleNamespace(status="completed", output_text=output)

        recognition.client.responses.create.side_effect = respond
        if not origin:
            del c.headers["origin"]
        headers = {"Referer": ORIGIN + "/", "Sec-Fetch-Site": "same-origin"}
        response = checked(c.get(IDENTIFY, headers=headers), 200)
        assert recent(c) == ([], [])

    assert response.headers["content-type"] == "text/plain; charset=utf-8"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.content == output.encode("utf-8")
    recognition.getenv.assert_called_once_with("SEED_API_KEY")
    recognition.read_bytes.assert_called_once_with()
    recognition.transport.assert_called_once_with(follow_redirects=False)
    recognition.OpenAI.assert_called_once_with(
        api_key="synthetic-key",
        base_url="https://ark.cn-beijing.volces.com/api/v3",
        timeout=300.0,
        max_retries=0,
        http_client=recognition.transport.return_value,
    )
    recognition.client.close.assert_called_once_with()
    system_prompt = question_system_prompt.system_prompt
    assert hashlib.sha256(system_prompt.encode()).hexdigest() == (
        "c9e58566a327d1cd1ba7c570773df26cf21f3612026c9d74f74b004707eba2f7"
    )
    image = base64.b64encode(pic()).decode("utf-8")
    recognition.client.responses.create.assert_called_once_with(
        model="ep-20260810212613-7jpn6",
        input=[
            {"role": "system", "content": system_prompt},
            {
                "role": "user",
                "content": [
                    {
                        "type": "input_image",
                        "image_url": f"data:image/png;base64,{image}",
                    },
                    {
                        "type": "input_text",
                        "text": "请按系统规则处理输入材料。",
                    },
                ],
            },
        ],
    )


@pytest.mark.parametrize("second_path", MODEL_PATHS)
def test_concurrent_first_use(recognition, monkeypatch, second_path):
    """让第二个请求在首次构造期间进入，并验证模型调用可以并行。"""
    constructing, second_request = Event(), Event()
    concurrent_calls = Barrier(2, timeout=5)
    prepare = llm.PictureService.prepare_request

    def prepare_request(self, source):
        """记录初始化未完成时进入的第二次请求。"""
        if constructing.is_set():
            second_request.set()
        return prepare(self, source)

    def construct(**kwargs):
        """阻塞首次初始化，直到并发请求进入。"""
        constructing.set()
        assert second_request.wait(5)
        return recognition.client

    def respond(**kwargs):
        """核对两次请求可同时进入模型调用。"""
        concurrent_calls.wait()
        return SimpleNamespace(output_text="并发识别")

    monkeypatch.setattr(llm.PictureService, "prepare_request", prepare_request)
    recognition.OpenAI.side_effect = construct
    recognition.client.responses.create.side_effect = respond
    with local_client() as c:
        results = []
        thread = Thread(target=lambda: results.append(c.get(IDENTIFY)))
        thread.start()
        try:
            assert constructing.wait(5)
            results.append(c.get(second_path))
        finally:
            thread.join(10)
        assert not thread.is_alive()
        assert [checked(r, 200).text for r in results] == ["并发识别"] * 2
        recognition.client.close.assert_not_called()
    recognition.getenv.assert_called_once_with("SEED_API_KEY")
    recognition.transport.assert_called_once_with(follow_redirects=False)
    recognition.OpenAI.assert_called_once()
    assert recognition.read_bytes.call_count == 2
    recognition.client.close.assert_called_once_with()


def test_identification_reuse_and_shutdown(recognition):
    """同一生命周期复用客户端，逐次读取图片，下一生命周期重新初始化。"""
    first, second = recognition.client, MagicMock()
    recognition.OpenAI.side_effect = [first, second]
    first.responses.create.return_value = SimpleNamespace(output_text="第一轮")
    second.responses.create.return_value = SimpleNamespace(output_text="第二轮")
    with local_client() as c:
        recognition.getenv.assert_not_called()
        recognition.OpenAI.assert_not_called()
        assert checked(c.get(IDENTIFY), 200).text == "第一轮"
        recognition.read_bytes.return_value = pic(color="blue")
        checked(c.get(GENERATE + "?data=test", headers={"Purpose": "prefetch"}), 403)
        assert checked(c.get(IDENTIFY), 200).text == "第一轮"
        recognition.getenv.assert_called_once_with("SEED_API_KEY")
        recognition.OpenAI.assert_called_once()
        assert recognition.read_bytes.call_count == 2
        calls = first.responses.create.call_args_list
        assert len(calls) == 2 and calls[0] != calls[1]
        first.close.assert_not_called()
    first.close.assert_called_once_with()
    with local_client() as c:
        assert checked(c.get(IDENTIFY), 200).text == "第二轮"
        second.close.assert_not_called()
    second.close.assert_called_once_with()
    assert recognition.getenv.call_count == recognition.OpenAI.call_count == 2


def test_identification_init_failure_can_retry(recognition):
    """构造失败时释放传输层，允许下一次显式请求重试。"""
    failed, active = Mock(), Mock()
    recognition.transport.side_effect = [failed, active]
    recognition.OpenAI.side_effect = [OpenAIError("synthetic-key"), recognition.client]
    recognition.client.responses.create.return_value = SimpleNamespace(
        output_text="成功"
    )
    with local_client() as c:
        assert checked(c.get(IDENTIFY), 502).json() == {"detail": "识别服务请求失败"}
        failed.close.assert_called_once_with()
        recognition.client.responses.create.assert_not_called()
        assert checked(c.get(IDENTIFY), 200).text == "成功"
        active.close.assert_not_called()
    recognition.client.close.assert_called_once_with()


@pytest.mark.parametrize("key", [None, "", "   "])
@pytest.mark.parametrize("path", MODEL_PATHS)
def test_model_missing_key(recognition, key, path):
    """缺失密钥时不访问图片或初始化客户端。"""
    recognition.getenv.return_value = key
    with local_client() as c:
        response = checked(c.get(path), 503)
    assert response.json() == {"detail": "未配置识别服务密钥"}
    recognition.read_bytes.assert_not_called()
    recognition.OpenAI.assert_not_called()


@pytest.mark.parametrize("error", [FileNotFoundError, PermissionError, None])
@pytest.mark.parametrize("path", MODEL_PATHS)
def test_model_unreadable_picture(recognition, error, caplog, path):
    """图片不可用时返回脱敏错误。"""
    if error:
        recognition.read_bytes.side_effect = error(
            "/Users/bytedance/Desktop/应用题.png"
        )
    else:
        recognition.read_bytes.return_value = b""
    with local_client() as c:
        response = checked(c.get(path), 500)
    assert "/Users/" not in response.text + caplog.text
    recognition.OpenAI.assert_not_called()


@pytest.mark.parametrize(
    "result, status",
    [
        (APITimeoutError(request=Mock()), 504),
        (TimeoutError("private upstream details"), 504),
        (OpenAIError("synthetic-key"), 502),
        (RuntimeError("private upstream details"), 502),
        (ValueError("private upstream details"), 502),
        (None, 502),
        (SimpleNamespace(output_text=""), 502),
        (SimpleNamespace(output_text=" \n\t"), 502),
        (SimpleNamespace(output_text=123), 502),
        (SimpleNamespace(status="incomplete", output_text="partial"), 502),
    ],
)
@pytest.mark.parametrize("path", MODEL_PATHS)
def test_model_upstream_failure(recognition, result, status, caplog, path):
    """上游异常或无效输出只返回公开错误，不自动重试。"""
    create = recognition.client.responses.create
    if isinstance(result, Exception):
        create.side_effect = result
    else:
        create.return_value = result
    with local_client() as c:
        response = checked(c.get(path), status)
    create.assert_called_once()
    recognition.client.close.assert_called_once_with()
    for secret in [
        "synthetic-key",
        "private upstream details",
        "partial",
        "/Users/",
        base64.b64encode(pic()).decode(),
    ]:
        assert secret not in response.text + caplog.text


@pytest.mark.parametrize(
    "failure, diagnostic, status",
    [
        (httpx.ConnectTimeout, "timeout_phase=connect", 504),
        (httpx.ReadTimeout, "timeout_phase=read", 504),
        (httpx.WriteTimeout, "timeout_phase=write", 504),
        (httpx.PoolTimeout, "timeout_phase=pool", 504),
        (httpx.TimeoutException, "timeout_phase=sdk_unknown", 504),
        (408, "upstream_status=408", 502),
        (429, "upstream_status=429", 502),
        (504, "upstream_status=504", 502),
    ],
)
@pytest.mark.parametrize("operation", ["identify", "generate"])
def test_model_diagnostics(
    recognition, monkeypatch, caplog, failure, diagnostic, status, operation
):
    """让真实 SDK 处理模拟传输异常或 HTTP 错误，确保只发一次且诊断字段固定。"""

    def upstream(request):
        """在内存里检查实际超时参数，并模拟指定失败。"""
        assert request.extensions["timeout"] == dict.fromkeys(
            ("connect", "read", "write", "pool"), 300.0
        )
        if isinstance(failure, int):
            return httpx.Response(
                failure, json={"error": {"message": "private upstream details"}}
            )
        raise failure("private upstream details", request=request)

    send = Mock(side_effect=upstream)
    recognition.transport.return_value = httpx.Client(
        transport=httpx.MockTransport(send), trust_env=False
    )
    recognition.OpenAI.side_effect = OpenAI
    monkeypatch.setattr(llm, "monotonic", Mock(side_effect=[10.0, 10.25]))
    with local_client() as c:
        if operation == "generate":
            response = c.get(GENERATE, params={"data": "合成题目\n第二行 + 50%"})
        else:
            response = c.get(IDENTIFY)
    checked(response, status)
    send.assert_called_once()
    assert recognition.transport.return_value.is_closed
    (record,) = [r for r in caplog.records if r.name == llm.__name__]
    assert (
        record.getMessage()
        == f"model_request operation={operation} {diagnostic} elapsed_ms=250"
    )
    assert record.exc_info is None
    assert "private upstream details" not in response.text + caplog.text


def test_unattributed_timeout():
    """没有 HTTPX 原因链时不声称是读取超时。"""
    assert llm.timeout_phase(TimeoutError()) == "unknown"
    assert llm.timeout_phase(APITimeoutError(request=Mock())) == "sdk_unknown"


@pytest.mark.parametrize(
    "query",
    [
        "",
        "?data",
        "?data=",
        "?data=+%09%E3%80%80%0A",
        "?other=private",
        "?data=private&data=private",
        "?data=private&%64ata=",
        "?data=private&x=",
        "?x=private&data=valid",
    ],
)
def test_generate_invalid_query(recognition, query):
    """无效参数不得返回原始值或触发密钥、图片与模型访问。"""
    with local_client() as c:
        c.headers.clear()
        reply = checked(c.get(GENERATE + query), 400)
    assert "private" not in reply.text
    recognition.getenv.assert_not_called()
    recognition.read_bytes.assert_not_called()
    recognition.OpenAI.assert_not_called()
    recognition.client.responses.create.assert_not_called()


def test_generate_preserves_data_and_svg(recognition):
    """验证图文顺序、系统提示词隔离、URL 解码和 SVG 纯文本响应。"""
    data = " \t题目：π × 2 + x = 50% & #? / %2B\r\n\\frac{3}{4} <图>🍎 \n"
    output = ' \n<结果><svg xmlns="http://www.w3.org/2000/svg">\n<text>\\x</text></svg></结果>\r\n '
    create = recognition.client.responses.create
    create.return_value = SimpleNamespace(status="completed", output_text=output)
    with local_client() as c:
        c.headers.clear()
        reply = checked(c.get(GENERATE, params={"data": data}), 200)
    assert reply.headers["content-type"] == "text/plain; charset=utf-8"
    assert reply.headers["x-content-type-options"] == "nosniff"
    assert reply.headers["referrer-policy"] == "no-referrer"
    assert reply.content == output.encode()
    prompt = picture_system_prompt.system_prompt
    assert len(prompt) == 1519 and len(prompt.encode()) == 3269
    assert not prompt.endswith(("\n", "\r"))
    assert hashlib.sha256(prompt.encode()).hexdigest() == (
        "9f31d0f14783b32af573bf5c0941d5bf14bf6cbb93dbbde3752760d33680236e"
    )
    image = base64.b64encode(pic()).decode("utf-8")
    create.assert_called_once_with(
        model="ep-20260810212613-7jpn6",
        input=[
            {"role": "system", "content": prompt},
            {
                "role": "user",
                "content": [
                    {
                        "type": "input_image",
                        "image_url": f"data:image/png;base64,{image}",
                    },
                    {
                        "type": "input_text",
                        "text": "请按系统规则处理输入材料。题目详细内容为：" + data,
                    },
                ],
            },
        ],
    )


def test_shared_client_separate_messages(recognition):
    """先生成再识别时只创建一个客户端，不在请求间复用题目或提示词。"""
    create = recognition.client.responses.create
    create.return_value = SimpleNamespace(output_text="ok")
    with local_client() as c:
        c.headers.clear()
        checked(c.get(GENERATE + "?data=one+%2B+two"), 200)
        checked(c.get(IDENTIFY), 200)
        checked(c.get(GENERATE, params={"data": "第二题"}), 200)
        recognition.client.close.assert_not_called()
    recognition.OpenAI.assert_called_once()
    recognition.getenv.assert_called_once_with("SEED_API_KEY")
    recognition.client.close.assert_called_once_with()
    assert recognition.read_bytes.call_count == 3
    first, second, third = [call.kwargs["input"] for call in create.call_args_list]
    assert (
        first[0]
        == third[0]
        == {"role": "system", "content": picture_system_prompt.system_prompt}
    )
    assert second[0] == {
        "role": "system",
        "content": question_system_prompt.system_prompt,
    }
    assert [msg[1]["content"][1]["text"] for msg in (first, second, third)] == [
        "请按系统规则处理输入材料。题目详细内容为：one + two",
        "请按系统规则处理输入材料。",
        "请按系统规则处理输入材料。题目详细内容为：第二题",
    ]


def test_generate_access_log_scope(recognition):
    """成功、参数错误和来源拒绝均在服务器记录响应前清除查询串。"""
    queries = []

    async def observe(scope, receive, send):
        """模拟服务器读取 ASGI 访问日志字段。"""

        async def capture(message):
            """仅在发送响应头时检查查询串。"""
            if message["type"] == "http.response.start":
                queries.append(scope["query_string"])
            await send(message)

        await app(scope, receive, capture)

    recognition.client.responses.create.return_value = SimpleNamespace(output_text="ok")
    with local_client(observe) as c:
        checked(c.get(GENERATE + "?data=private"), 200)
        checked(c.get(GENERATE + "?data=private&x=test"), 400)
        checked(c.get(GENERATE + "?data=private", headers={"Host": "invalid"}), 403)
    assert queries == [b"", b"", b""]


CARD = "/upload/identify?id="
DELETE = "/upload/delete?id="
STATES = QUERY + "?status_only=1"


def test_six_and_refill():
    """同秒上传七张、删除中间一张、历史补位和轻量响应。"""
    images = [pic(color=(n, 10, 20, 255)) for n in range(7)]
    with local_client() as c:
        for data in images:
            save(c, data)
        with database() as db:
            db.execute(
                "UPDATE t_original_question SET create_time='2026-01-01 00:00:00'"
            )
        assert recent(c)[1] == images[:0:-1]
        states = checked(c.get(STATES), 200)
        assert states.headers["content-type"] == "application/json"
        assert states.json() == [
            {"question_id": i, "status": 0} for i in range(7, 1, -1)
        ]
        checked(c.delete(DELETE + "4"), 204)
        checked(c.delete(DELETE + "4"), 404)
        checked(c.post(CARD + "4"), 404)
        assert recent(c)[1] == [images[i - 1] for i in (7, 6, 5, 3, 2, 1)]


@pytest.mark.parametrize("path,method", [(CARD, "POST"), (DELETE, "DELETE")])
def test_card_guard(path, method):
    """不允许 GET、非法编号、额外字段和跨源触发操作。"""
    with local_client() as c:
        save(c, pic())
        assert c.get(path + "1").status_code in (404, 405)
        for value in (
            "",
            "0",
            "01",
            "1.0",
            "-1",
            "1&id=1",
            "1&x=2",
            "%201",
            "１",
            str(2**63),
        ):
            checked(c.request(method, path + value), 400)
        checked(c.request(method, path + "1", content=b"x"), 400)
        for name, value in [
            ("Host", "localhost:123"),
            ("Origin", "null"),
            ("X-Xiaoxiao-Request", "2"),
            ("Sec-Fetch-Site", "cross-site"),
        ]:
            checked(c.request(method, path + "1", headers={name: value}), 403)
        for name in ("Origin", "X-Xiaoxiao-Request"):
            del c.headers[name]
            checked(c.request(method, path + "1"), 403)
            c.headers.update(HEADERS)
        assert recent(c)[1] == [pic()]


@pytest.mark.parametrize("failure", [False, True])
def test_delete_during_parallel_recognition(recognition, failure):
    """模拟两张并行，验证认领防重、模型输入和删除后迟到的成功或失败。"""
    entered, release = Event(), Event()
    create = recognition.client.responses.create
    png, jpg = pic(color="teal"), pic("JPEG")
    urls = [
        f"data:image/{kind};base64," + base64.b64encode(image).decode()
        for kind, image in (("png", png), ("jpeg", jpg))
    ]

    def respond(**kwargs):
        """挂起首张直至删除，让另一张先完成。"""
        system, user = kwargs["input"]
        assert system == {
            "role": "system",
            "content": question_system_prompt.system_prompt,
        }
        image, instruction = user["content"]
        assert instruction == {"type": "input_text", "text": llm.QUESTION}
        if image["image_url"] == urls[0]:
            entered.set()
            assert release.wait(10)
            if failure:
                raise OpenAIError("hidden")
        else:
            assert image["image_url"] == urls[1]
        return SimpleNamespace(output_text="<answer_text>hidden</answer_text>", status="completed")

    create.side_effect = respond
    with local_client() as c:
        save(c, png)
        save(c, jpg)
        results = []
        thread = Thread(target=lambda: results.append(c.post(CARD + "1")))
        thread.start()
        try:
            assert entered.wait(5)
            assert [i["status"] for i in recent(c)[0]] == [0, 1]
            assert checked(c.post(CARD + "1"), 202).json() == {
                "question_id": 1,
                "status": 1,
            }
            for _ in range(2):
                assert checked(c.post(CARD + "2"), 200).json() == {
                    "question_id": 2,
                    "status": 2,
                }
            checked(c.delete(DELETE + "1"), 204)
            assert save(c, pic()).json()["question_id"] == 3
        finally:
            release.set()
            thread.join(10)
        assert "hidden" not in checked(results[0], 502 if failure else 404).text
        assert c.get(STATES).json() == [
            {"question_id": 3, "status": 0, "type": "single"},
            {"question_id": 2, "status": 2, "type": "single"},
        ]
        assert create.call_count == 2
        recognition.read_bytes.assert_not_called()
        recognition.OpenAI.assert_called_once()


def test_retry_and_restart(recognition):
    """失败允许主动重试，第二个进程不能清空在途任务，真正重启只复位 1。"""
    create = recognition.client.responses.create
    create.side_effect = [TimeoutError(), SimpleNamespace(output_text="<answer_text>ok</answer_text>")]
    with local_client() as c:
        save(c, pic())
        checked(c.post(CARD + "1"), 504)
        assert c.get(STATES).json()[0]["status"] == 0
        checked(c.post(CARD + "1"), 200)
        save(c, pic())
        assert upload_dao.claim(2) == pic()
        with pytest.raises(BlockingIOError), upload_dao.exclusive_storage():
            pytest.fail("同目录重复启动")
        assert [i["status"] for i in recent(c)[0]] == [1, 2]
    with local_client() as reboot:
        assert [i["status"] for i in recent(reboot)[0]] == [0, 2]
    assert create.call_count == 2
    recognition.read_bytes.assert_not_called()
