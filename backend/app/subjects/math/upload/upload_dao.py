import logging
from pathlib import Path
from tempfile import TemporaryDirectory

from app.subjects.math.papers.storage import database_at

from .entity import OriginalQuestion


def save_original(path: Path, data: bytes) -> OriginalQuestion:
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        path.stat()
    except FileNotFoundError:
        # Publish only a committed and closed database. A hard link is atomic
        # and cannot replace a competing first writer's file. Clean up only our
        # own staging directory, never the public library or its journal.
        staging = TemporaryDirectory(prefix=".creating-", dir=path.parent)
        try:
            candidate = Path(staging.name) / "initial.sqlite3"
            original = insert_original(candidate, data, initialize=True)
            try:
                path.hardlink_to(candidate)
            except FileExistsError:
                # Use the committed canonical row, not the candidate's row.
                return insert_original(path, data)
            return original
        finally:
            try:
                staging.cleanup()
            except OSError:
                # Cleanup is housekeeping: preserve both the business result
                # and any original commit/publish failure. Do not log paths.
                logging.getLogger(__name__).warning("截图私有暂存目录清理未完成")
    return insert_original(path, data)


def insert_original(
    path: Path, data: bytes, *, initialize: bool = False
) -> OriginalQuestion:
    with database_at(path) as db:
        db.execute("BEGIN IMMEDIATE")
        if initialize:
            db.execute("""CREATE TABLE t_original_question(
                question_id INTEGER PRIMARY KEY AUTOINCREMENT, image BLOB NOT NULL,
                create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
            db.execute("""CREATE INDEX original_recent
                ON t_original_question(create_time DESC, question_id DESC)""")
        key = db.execute(
            "INSERT INTO t_original_question(image) VALUES (?)", (data,)
        ).lastrowid
        created = db.execute(
            "SELECT create_time FROM t_original_question WHERE question_id=?", (key,)
        ).fetchone()[0]
    return OriginalQuestion(question_id=key, image=data, create_time=created)


def query_recent(path: Path) -> list[OriginalQuestion]:
    try:
        path.stat()
    except FileNotFoundError:
        return []
    with database_at(path, readonly=True) as db:
        rows = db.execute("""SELECT question_id,create_time,image FROM t_original_question
            ORDER BY create_time DESC,question_id DESC LIMIT 3""")
        return [OriginalQuestion(**row) for row in rows]
