import pytest
from fastapi.testclient import TestClient

from app.main import app

subjects = {"math": "36 + 24", "chinese": "假期", "english": "兔子"}
sections = ("mistakes", "practice", "exams", "daily-summary")


@pytest.fixture
def student():
    with TestClient(app) as client:
        client.post("/api/session", json={"account": "star", "password": "123456"})
        yield client
        client.delete("/api/session")


@pytest.mark.parametrize("subject", subjects)
@pytest.mark.parametrize("section", sections)
def test_requires_session(subject, section):
    with TestClient(app) as client:
        assert client.get(f"/api/subjects/{subject}/{section}").status_code == 401


@pytest.mark.parametrize("subject", subjects)
def test_question_bank(student, subject):
    data = student.get(f"/api/subjects/{subject}/mistakes").json()
    if subject == "math":
        assert data["items"] == [] and data["total"] == 0
        return
    questions = data["questions"]
    assert len({q["id"] for q in questions}) == len(questions) == 6
    assert subjects[subject] in questions[0]["prompt"]
    assert sum(q["mastered"] for q in questions) == 2
    for question in questions:
        assert question["answer"] in question["options"]
        assert str(question["source"]) in data["lessons"]


@pytest.mark.parametrize("subject", subjects)
@pytest.mark.parametrize(
    ("section", "kind"), [("practice", "最近练习"), ("exams", "近期考试")]
)
def test_records_by_subject(student, subject, section, kind):
    base = f"/api/subjects/{subject}"
    data = student.get(f"{base}/{section}").json()
    lessons = data["lessons"]
    assert len(lessons) == 2
    assert {record["kind"] for record in lessons.values()} == {kind}
    if subject == "math":
        assert data["questions"]
        return
    all_questions = student.get(f"{base}/mistakes").json()["questions"]
    assert data["questions"] == [
        question for question in all_questions if str(question["source"]) in lessons
    ]


@pytest.mark.parametrize("subject", subjects)
def test_summary_filters_local_ids(student, subject):
    path = f"/api/subjects/{subject}/daily-summary"
    assert student.get(path).json() == {"lessons": {}, "questions": []}
    data = student.get(path, params={"solved": [1, 1, 3, 999]}).json()
    assert [q["id"] for q in data["questions"]] == [1, 3]
    assert subjects[subject] in data["questions"][0]["prompt"]
    assert all(q["mastered"] for q in data["questions"])
    assert set(data["lessons"]) == {"0", "1"}
    bank = student.get(f"/api/subjects/{subject}/mistakes").json()
    if subject != "math":
        assert not bank["questions"][0]["mastered"]
    assert student.get(path, params={"solved": "invalid"}).status_code == 422
