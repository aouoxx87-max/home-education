import hashlib
import json
import socket
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from email import policy
from email.parser import BytesParser
from io import BytesIO
from threading import Barrier, Thread
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from starlette.datastructures import FormData
from starlette.formparsers import MultiPartException

from app.main import app
from app.session import service
from app.session.router import LIBRARY_COOKIE, SESSION_COOKIE
from app.subjects.math import papers
from app.subjects.math.papers import storage, vision
from app.subjects.math.upload import upload_dao, upload_service

URL = "/math/upload"
QUERY = URL + "/query"


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("original uploads must not start recognition, tasks or network I/O")

    for module, name in [
        (socket.socket, "connect"),
        (socket.socket, "connect_ex"),
        (papers, "process"),
        (storage, "process"),
        (vision, "prepare"),
        (vision, "transcribe"),
        (ThreadPoolExecutor, "submit"),
    ]:
        monkeypatch.setattr(module, name, forbidden)
    monkeypatch.setenv("SEED_API_KEY", "")


def login(c):
    r = c.post("/api/session", json={"account": "star", "password": "123456"})
    assert r.status_code == 200
    assert all(cookie.path == "/" for cookie in c.cookies.jar)


def pic(fmt="PNG", color="red", **opts):
    out = BytesIO()
    with Image.new("RGB" if fmt == "JPEG" else "RGBA", (8, 200), color) as im:
        im.save(out, fmt, **opts)
    return out.getvalue()


def checked(r, status):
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
    assert len(parts) == len(items) <= 3
    blobs = []
    for item, part in zip(items, parts, strict=True):
        assert (
            item["image"]
            == f"image_{item['question_id']}"
            == part.get_param("name", header="content-disposition")
        )
        assert item["create_time"].endswith("Z") and "T" in item["create_time"]
        blobs.append(part.get_payload(decode=True))
        ext = "png" if blobs[-1].startswith(upload_service.PNG) else "jpg"
        assert part.get_filename() == f"{item['image']}.{ext}"
        assert part.get_content_type() == (
            "image/png" if blobs[-1].startswith(upload_service.PNG) else "image/jpeg"
        )
    return items, blobs


def test_original_upload_openapi_contract():
    paths = app.openapi()["paths"]
    assert {p for p in paths if p.startswith(URL)} == {URL, QUERY}
    for path, method, operation_id, status in [
        (URL, "post", "save_upload_math_upload_post", "201"),
        (QUERY, "get", "query_recent_math_upload_query_get", "200"),
    ]:
        assert set(paths[path]) == {method}
        op = paths[path][method]
        assert op["operationId"] == operation_id
        assert [(p["in"], p["name"]) for p in op["parameters"]] == [
            ("cookie", SESSION_COOKIE),
        ]
        assert set(op["responses"]) == {status, "422"}
        assert "requestBody" not in op


def denied(c):
    checked(c.get(QUERY), 401)
    checked(c.post(URL, content=b"invalid form"), 401)


def test_session_required_before_parsing(monkeypatch):
    with TestClient(app) as c:
        denied(c)
        login(c)
        c.delete("/api/session")
        denied(c)
        login(c)
        monkeypatch.setattr(service, "monotonic", lambda: float("inf"))
        denied(c)


def test_shared_across_sessions_without_library_cookie(tmp_path):
    with TestClient(app) as a, TestClient(app) as b:
        login(a)
        login(b)
        assert a.cookies[SESSION_COOKIE] != b.cookies[SESSION_COOKIE]
        assert a.cookies[LIBRARY_COOKIE] != b.cookies[LIBRARY_COOKIE]
        first, second = pic(), pic(color="blue")
        save(a, first)
        assert recent(b)[1] == [first]
        del b.cookies[LIBRARY_COOKIE]
        save(b, second)
        assert recent(a) == recent(b)
        assert recent(a)[1] == [second, first]
        assert b.get("/api/subjects/math/papers").status_code == 401
        assert not (tmp_path / "originals").exists()


def test_bytes_order_retention_and_restart(tmp_path):
    exif = Image.Exif()
    exif[274] = 6
    exif[270] = "synthetic orientation fixture"
    blobs = [pic(), pic(color=(2, 5, 7, 0)), pic("JPEG", exif=exif), pic(color="teal")]
    with TestClient(app) as c:
        login(c)
        assert recent(c) == ([], [])
        receipts = [save(c, data).json() for data in blobs]
        assert [r["question_id"] for r in receipts] == [1, 2, 3, 4]
        with storage.database() as db:
            assert [
                x[1:3] for x in db.execute("PRAGMA table_info(t_original_question)")
            ] == [
                ("question_id", "INTEGER"),
                ("image", "BLOB"),
                ("create_time", "TEXT"),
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
        assert [i["question_id"] for i in items] == [4, 3, 2]
        assert all(i["create_time"] == "2025-01-01T00:00:00Z" for i in items)
        assert images == blobs[3:0:-1]
    with TestClient(app) as reboot:
        login(reboot)
        assert recent(reboot) == (items, images)
        with storage.database() as db:
            assert (
                db.execute("SELECT count(*) FROM t_original_question").fetchone()[0]
                == 4
            )
            assert db.execute("SELECT count(*) FROM papers").fetchone()[0] == 0
            assert db.execute("SELECT count(*) FROM bank_questions").fetchone()[0] == 0
        assert list(tmp_path.iterdir()) == [tmp_path / "vision.sqlite3"]


def test_upgrade_preserves_papers_and_ignores_private_originals(tmp_path, monkeypatch):
    library = "synthetic-library"
    owner = hashlib.sha256(library.encode()).hexdigest()
    storage.initialize()
    with storage.database() as db:
        # 在合成库中还原升级前的表结构。
        db.execute("DROP TABLE t_original_question")
        db.execute(
            """INSERT INTO papers(id,owner,digest,name,size,rotation,stage)
            VALUES('old',?,'digest','old.png',100,0,'ready')""",
            (owner,),
        )
    main = tmp_path / "vision.sqlite3"
    inode = main.stat().st_ino
    legacy = tmp_path / "originals" / f"{owner}.sqlite3"
    legacy.parent.mkdir()
    with closing(sqlite3.connect(legacy)) as db, db:
        db.execute("""CREATE TABLE t_original_question(question_id INTEGER PRIMARY KEY,
            image BLOB NOT NULL, create_time TEXT DEFAULT CURRENT_TIMESTAMP)""")
        db.execute("INSERT INTO t_original_question(image) VALUES(?)", (pic(),))
    before = legacy.read_bytes()
    connect = sqlite3.connect

    def main_only(path, **kwargs):
        assert path == main
        return connect(path, **kwargs)

    monkeypatch.setattr(sqlite3, "connect", main_only)
    with TestClient(app) as a, TestClient(app) as b:
        a.cookies.set(LIBRARY_COOKIE, library, domain="testserver.local", path="/")
        login(a)
        login(b)
        assert recent(a) == ([], [])
        shared = pic(color="blue")
        save(a, shared)
        assert recent(b)[1] == [shared]
        papers_url = "/api/subjects/math/papers"
        assert [p["id"] for p in a.get(papers_url).json()] == ["old"]
        assert b.get(papers_url).json() == []
    assert main.stat().st_ino == inode
    assert list(legacy.parent.iterdir()) == [legacy]
    assert legacy.read_bytes() == before


@pytest.mark.parametrize("kind", ["apng-default", "text-crc"])
def test_png_integrity(kind):
    from original_samples import sample

    with TestClient(app) as c:
        login(c)
        save(c, sample(kind), 422)
        assert recent(c) == ([], [])
        good = pic(color=(10, 20, 30, 0))
        assert save(c, good).json()["question_id"] == 1
        assert recent(c)[1] == [good]


def test_jpeg_scan_integrity():
    from original_samples import sample

    with TestClient(app) as c:
        login(c)
        save(c, sample("short-scan"), 422)
        assert recent(c) == ([], [])
        for kind in ("baseline", "progressive", "restart", "cmyk"):
            data = sample(kind)
            save(c, data)
            assert recent(c)[1][0] == data


def test_form_format_and_limits():
    with TestClient(app) as c:
        login(c)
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
    with TestClient(app) as c:
        login(c)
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
    with TestClient(app) as a, TestClient(app) as b:
        login(a)
        login(b)
        gate = Barrier(2, timeout=5)

        @contextmanager
        def simultaneous_writes():
            with storage.database() as db:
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
    with TestClient(app) as c:
        login(c)
        if existing:
            save(c, pic())
        before = recent(c)

        @contextmanager
        def fail_commit():
            with storage.database() as db:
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
