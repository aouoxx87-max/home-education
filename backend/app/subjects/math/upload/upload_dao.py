from app.subjects.math.papers.storage import database

from .entity import OriginalQuestion


def save_original(data: bytes) -> OriginalQuestion:
    with database() as db:
        key = db.execute(
            "INSERT INTO t_original_question(image) VALUES (?)", (data,)
        ).lastrowid
        created = db.execute(
            "SELECT create_time FROM t_original_question WHERE question_id=?", (key,)
        ).fetchone()[0]
    return OriginalQuestion(question_id=key, image=data, create_time=created)


def query_recent() -> list[OriginalQuestion]:
    with database() as db:
        rows = db.execute("""SELECT question_id,create_time,image FROM t_original_question
            ORDER BY create_time DESC,question_id DESC LIMIT 3""")
        return [OriginalQuestion(**row) for row in rows]
