import hashlib
import json
import socket
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from email import policy
from email.parser import BytesParser
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread, current_thread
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
    return hashlib.sha256(c.cookies["paper_library"].encode()).hexdigest()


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
            ("cookie", LIBRARY_COOKIE),
        ]
        assert set(op["responses"]) == {status, "422"}
        assert "requestBody" not in op


def denied(c):
    checked(c.get(QUERY), 401)
    checked(c.post(URL, content=b"invalid form"), 401)


def test_session_before_binding(tmp_path, monkeypatch):
    with TestClient(app) as a, TestClient(app) as b:
        denied(a)
        login(a)
        login(b)
        a.cookies.set(
            "paper_library",
            b.cookies["paper_library"],
            domain="testserver.local",
            path="/",
        )
        denied(a)
        monkeypatch.setattr(service, "monotonic", lambda: float("inf"))
        denied(b)
        assert not (tmp_path / "originals").exists()


def test_isolation_bytes_order_retention_and_restart(tmp_path):
    exif = Image.Exif()
    exif[274] = 6
    exif[270] = "synthetic orientation fixture"
    blobs = [pic(), pic(color=(2, 5, 7, 0)), pic("JPEG", exif=exif), pic(color="teal")]
    with TestClient(app) as a, TestClient(app) as b:
        owner = login(a)
        assert recent(a) == ([], [])
        assert not (tmp_path / "originals").exists()
        for key, data in enumerate(blobs, 1):
            saved = save(a, data).json()
            assert saved["question_id"] == key
            assert {k: v for k, v in recent(a)[0][0].items() if k != "image"} == saved
        path = tmp_path / "originals" / (owner + ".sqlite3")
        with storage.database_at(path) as db:
            assert [
                x[1] for x in db.execute("PRAGMA table_info(t_original_question)")
            ] == ["question_id", "image", "create_time"]
            assert [
                x[0]
                for x in db.execute(
                    "SELECT image FROM t_original_question ORDER BY question_id"
                )
            ] == blobs
            db.execute(
                "UPDATE t_original_question SET create_time='2025-01-01 00:00:00'"
            )
        items, images = recent(a)
        assert [i["question_id"] for i in items] == [4, 3, 2]
        assert images == blobs[3:0:-1]
        assert login(b) != owner
        assert recent(b) == ([], [])
        save(b, pic(color="green"))
        assert len(recent(b)[0]) == 1
        assert recent(a)[1] == images
        a.delete("/api/session")
        denied(a)
        assert login(a) == owner
        assert recent(a)[1] == images
        jar = dict(a.cookies)
        a.cookies.clear()
        assert login(a) != owner and recent(a) == ([], [])
    service.end_session(jar["session"])  # process restart loses in-memory sessions
    with TestClient(app) as reboot:
        reboot.cookies.set(
            "paper_library", jar["paper_library"], domain="testserver.local", path="/"
        )
        assert login(reboot) == owner
        assert recent(reboot)[1] == images
        with storage.database() as db:
            assert db.execute("SELECT count(*) FROM papers").fetchone()[0] == 0
            assert db.execute("SELECT count(*) FROM bank_questions").fetchone()[0] == 0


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


def test_jpeg_scan_integrity(tmp_path):
    from original_samples import sample

    with TestClient(app) as c:
        login(c)
        save(c, sample("short-scan"), 422)
        assert recent(c) == ([], [])
        for kind in ("baseline", "progressive", "restart", "cmyk"):
            data = sample(kind)
            save(c, data)
            assert recent(c)[1][0] == data


def test_form_format_and_limits(tmp_path):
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
        assert not (tmp_path / "originals").exists()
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


def test_storage_failure_is_not_an_empty_library(tmp_path):
    (tmp_path / "originals").write_bytes(b"not a directory")
    with TestClient(app) as c:
        login(c)
        assert str(tmp_path) not in checked(c.get(QUERY), 500).text
        assert str(tmp_path) not in save(c, pic(), 500).text


def test_first_commit_failure_does_not_publish(tmp_path, monkeypatch):
    with TestClient(app) as c:
        owner = login(c)

        @contextmanager
        def fail_before_commit(path, **kwargs):
            with storage.database_at(path, **kwargs) as db:
                yield db
                raise sqlite3.OperationalError("simulated transaction failure")

        with monkeypatch.context() as m:
            m.setattr(upload_dao, "database_at", fail_before_commit)
            save(c, pic(), 500)
        assert recent(c) == ([], [])
        assert save(c, pic()).json()["question_id"] == 1
        assert list((tmp_path / "originals").iterdir()) == [
            upload_service.path_for(owner)
        ]


def intercept_staging_cleanup(monkeypatch, parent, observe):
    original = TemporaryDirectory._rmtree

    def rmtree(name, *args, **kwargs):
        staging = Path(name)
        if staging.parent == parent:
            observe(staging)
        return original(name, *args, **kwargs)

    monkeypatch.setattr(TemporaryDirectory, "_rmtree", staticmethod(rmtree))


def stored_records(path):
    with storage.database_at(path, readonly=True) as db:
        return [
            ({"question_id": key, "create_time": created.replace(" ", "T") + "Z"}, data)
            for key, created, data in db.execute(
                "SELECT question_id,create_time,image FROM t_original_question ORDER BY question_id"
            )
        ]


def assert_records(c, path, records):
    assert stored_records(path) == records
    items, blobs = recent(c)
    assert [
        ({"question_id": i["question_id"], "create_time": i["create_time"]}, blob)
        for i, blob in zip(items, blobs, strict=True)
    ] == records[::-1]


def test_cleanup_error_after_first_publish(monkeypatch):
    with TestClient(app) as c:
        path = upload_service.path_for(login(c))
        other = path.parent / ".creating-other-test"
        other.mkdir(parents=True)
        marker = other / "marker"
        marker.write_bytes(b"independent staging")
        attempts = []

        def fail(staging):
            attempts.append(staging)
            raise OSError("simulated cleanup failure")

        intercept_staging_cleanup(monkeypatch, path.parent, fail)
        data = pic()
        response = c.post(URL, files={"image": ("first.png", data)})
        assert recent(c)[1] == [data]  # The link and commit already happened.
        receipt = checked(response, 201).json()
        assert receipt["question_id"] == 1
        assert_records(c, path, [(receipt, data)])
        assert len(attempts) == 1 and attempts[0] != other
        assert marker.read_bytes() == b"independent staging"


def test_publish_failure_with_cleanup_error(monkeypatch):
    with TestClient(app) as c:
        path = upload_service.path_for(login(c))

        def fail_cleanup(staging):
            raise OSError("simulated cleanup failure")

        def fail_link(self, candidate):
            assert self == path and candidate.parent.parent == path.parent
            raise OSError("simulated publish failure")

        with monkeypatch.context() as m:
            intercept_staging_cleanup(m, path.parent, fail_cleanup)
            m.setattr(Path, "hardlink_to", fail_link)
            save(c, pic(), 500)
            with pytest.raises(OSError, match="simulated publish failure"):
                upload_service.store(path, BytesIO(pic()))
        assert not path.exists()
        assert recent(c) == ([], [])
        assert save(c, pic()).json()["question_id"] == 1


@pytest.mark.parametrize(
    "role,append_failure", [("winner", False), ("loser", False), ("loser", True)]
)
def test_cleanup_during_publish_race(monkeypatch, role, append_failure):
    with TestClient(app) as a, TestClient(app) as b:
        path = upload_service.path_for(login(a))
        b.cookies.update(a.cookies)
        fast, slow = pic(color="blue"), pic(color="green")
        ready, resume = Event(), Event()
        roles, observations, results = {}, [], []
        insert = upload_dao.insert_original

        def insert_with_gate(target, data, *, initialize=False):
            if append_failure and target == path and data == slow:
                raise sqlite3.OperationalError("simulated append failure")
            receipt = insert(target, data, initialize=initialize)
            if initialize:
                roles[target.parent] = "loser" if data == slow else "winner"
                if data == slow:
                    ready.set()
                    assert resume.wait(10)
            return receipt

        def cleanup(staging):
            if roles[staging] == role:
                observations.append(
                    [receipt["question_id"] for receipt, _ in stored_records(path)]
                )
                raise OSError("simulated cleanup failure")

        monkeypatch.setattr(upload_dao, "insert_original", insert_with_gate)
        intercept_staging_cleanup(monkeypatch, path.parent, cleanup)
        thread = Thread(
            target=lambda: results.append(
                b.post(URL, files={"image": ("slow.png", slow)})
            )
        )
        thread.start()
        try:
            assert ready.wait(5)
            winner = a.post(URL, files={"image": ("fast.png", fast)})
            assert recent(a)[1] == [fast]
        finally:
            resume.set()
            thread.join(10)
        assert not thread.is_alive() and len(results) == 1
        first = checked(winner, 201).json()
        assert first["question_id"] == 1
        records = [(first, fast)]
        if append_failure:
            checked(results[0], 500)
        else:
            second = checked(results[0], 201).json()
            assert second["question_id"] == 2
            records.append((second, slow))
        assert_records(a, path, records)
        assert observations == (
            [[1]] if role == "winner" or append_failure else [[1, 2]]
        )


def test_damaged_existing_library_is_preserved():
    with TestClient(app) as c:
        owner = login(c)
        path = upload_service.path_for(owner)
        path.parent.mkdir()
        with storage.database_at(path) as db:
            db.execute("CREATE TABLE unrelated(value TEXT)")
        before = path.read_bytes()
        checked(c.get(QUERY), 500)
        save(c, pic(), 500)
        assert path.read_bytes() == before


@pytest.mark.parametrize("rollback", [True, False])
def test_concurrent_initialization(monkeypatch, rollback):

    with TestClient(app) as c:
        path = upload_service.path_for(login(c))
        paused, resume = Event(), Event()
        result = []
        slow, fast = pic(color="green"), pic(color="blue")

        @contextmanager
        def hold_before_commit(path, **kwargs):
            with storage.database_at(path, **kwargs) as db:
                yield db
                if (
                    current_thread().name == "paused-initializer"
                    and not paused.is_set()
                ):
                    paused.set()
                    assert resume.wait(10)
                    if rollback:
                        raise sqlite3.OperationalError("simulated transaction failure")

        def writer():
            try:
                result.append(upload_service.store(path, BytesIO(slow))["question_id"])
            except sqlite3.OperationalError:
                result.append("rollback")

        monkeypatch.setattr(upload_dao, "database_at", hold_before_commit)
        thread = Thread(target=writer, name="paused-initializer")
        thread.start()
        try:
            assert paused.wait(5)
            assert recent(c) == ([], [])
            assert save(c, fast).json()["question_id"] == 1
            assert recent(c)[1] == [fast]
        finally:
            resume.set()
            thread.join(5)
        assert not thread.is_alive()
        assert result == (["rollback"] if rollback else [2])
        assert recent(c)[1] == ([fast] if rollback else [slow, fast])
        assert list(path.parent.iterdir()) == [path]


def test_storage_failure_rolls_back(tmp_path, monkeypatch):
    with TestClient(app) as c:
        login(c)
        first = pic()
        save(c, first)

        @contextmanager
        def fail_commit(path, **kwargs):
            with storage.database_at(path, **kwargs) as db:
                yield db
                raise sqlite3.OperationalError(f"injected error at {path}")

        with monkeypatch.context() as scoped:
            scoped.setattr(upload_dao, "database_at", fail_commit)
            assert str(tmp_path) not in save(c, pic(color="green"), 500).text
            assert str(tmp_path) not in checked(c.get(QUERY), 500).text
        assert recent(c)[1] == [first]
