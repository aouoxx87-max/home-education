from concurrent.futures import ThreadPoolExecutor

from conftest import login

from app.subjects.math.papers import storage

BASE = "/api/subjects/math"


def select(c, paper, qs):
    return c.post(
        f"{BASE}/papers/{paper}/mistakes",
        json={"questions": [{k: q[k] for k in ("id", "versionId")} for q in qs]},
    )


def test_collect_grade_and_isolate(collection):
    c, paper, qs = collection
    with ThreadPoolExecutor(2) as pool:
        responses = list(pool.map(lambda _: select(c, paper, qs[:2]).json(), range(2)))
    assert {r["added"] for r in responses} == {0, 2}
    feed = c.get(BASE + "/mistakes").json()
    assert len(feed["items"]) == feed["total"] == 2
    assert "answers" not in str(feed) and "explanation" not in str(feed)
    q = qs[0]
    path = BASE + "/questions/" + q["id"]
    url = path + "/attempts"
    body = {
        "versionId": q["versionId"],
        "submissionId": "one",
        "answers": {"area": "20"},
    }
    assert c.post(url, json=body).json()["verdict"] == "incorrect"
    body["submissionId"] = "two"
    body["answers"]["area"] = "21"
    with ThreadPoolExecutor(2) as pool:
        assert all(
            r.json()["corrected"]
            for r in pool.map(lambda _: c.post(url, json=body), range(2))
        )
    assert (
        c.get(BASE + "/mistakes?status=corrected").json()["total"] == 1
        and c.get(path).json()["mastery"] == "unknown"
    )
    pic = BASE + "/assets/" + c.get(path).json()["snapshot"]
    assert c.get(pic).content.startswith(b"\x89PNG")
    with storage.database() as db:
        assert db.execute("SELECT COUNT(*) FROM question_attempts").fetchone()[0] == 2
    assert (
        c.post(
            BASE + "/questions/" + qs[1]["id"] + "/attempts",
            json=dict(body, submissionId="three", versionId=qs[1]["versionId"]),
        ).json()["verdict"]
        == "ungraded"
    )
    c.cookies.clear()
    login(c)
    assert (
        c.get(path).status_code
        == c.get(pic).status_code
        == c.post(url, json=body).status_code
        == select(c, paper, qs[:1]).status_code
        == 404
    )
    assert c.get(BASE + "/mistakes").json()["total"] == 0
