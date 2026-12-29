import re
import sqlite3

from .notebook_model import ListQuery, ReviewChange

SUBJECT = "COALESCE(NULLIF(trim(subject, :spaces), ''), '未分类')"
SPACES = " \t\r\n\v\f\u00a0\u3000"
COUNTS = """
    COUNT(*) AS total,
    COUNT(*) FILTER (WHERE review_status='pending') AS pending,
    COUNT(*) FILTER (WHERE review_status='reviewing') AS reviewing,
    COUNT(*) FILTER (WHERE review_status='mastered') AS mastered"""
CARD = f"""id, origin_id, {SUBJECT} AS subject, review_status, review_revision, create_time,
    COALESCE(question_text, '') AS question_text, COALESCE(tags, '') AS tags,
    difficulty_stars, svg"""
LATEST = "create_time DESC, id DESC"
ORDER = {
    "latest": LATEST,
    "earliest": "create_time ASC, id ASC",
    "difficulty": f"difficulty_stars DESC NULLS LAST, {LATEST}",
}


def overview(db: sqlite3.Connection) -> tuple[list, list]:
    """同一读快照按学科聚合，独立取跨科最新三题，不关联原图。"""
    db.execute("BEGIN")
    params = {"spaces": SPACES}
    subjects = db.execute(
        f"""SELECT {SUBJECT} AS subject, {COUNTS} FROM t_question
            GROUP BY 1 ORDER BY MIN(id)""",
        params,
    ).fetchall()
    recent = db.execute(
        f"SELECT {CARD} FROM t_question ORDER BY {LATEST} LIMIT 3", params
    ).fetchall()
    return subjects, recent


def split_tags(value: str) -> list[str]:
    """统一知识点选项、完整标签筛选和题卡的分隔及空白规则。"""
    return [tag for part in re.split("[,，]", value) if (tag := part.strip())]


def question_page(db: sqlite3.Connection, query: ListQuery) -> dict:
    """先取学科选项，再按共同条件计数，最后限定状态、排序和分页。"""
    db.create_function("has_tag", 2, lambda tags, tag: tag in split_tags(tags or ""))
    db.execute("BEGIN")
    params = {**query.model_dump(), "spaces": SPACES}
    scope = f"WHERE {SUBJECT} = :subject" if query.subject else "WHERE 1"
    rows = db.execute(
        f"SELECT tags, count(*) FROM t_question {scope} GROUP BY tags", params
    ).fetchall()
    tags = sorted({tag for row in rows for tag in split_tags(row[0] or "")})

    if query.keyword:
        scope += """ AND (instr(lower(question_text), lower(:keyword))
                       OR instr(lower(tags), lower(:keyword)))"""
    if query.tag:
        scope += " AND has_tag(tags, :tag)"
    if query.difficulty:
        scope += " AND difficulty_stars = :difficulty"
    counts = dict(db.execute(f"SELECT {COUNTS} FROM t_question {scope}", params).fetchone())
    if query.review_status:
        scope += " AND review_status = :review_status"
    items = db.execute(
        f"""SELECT {CARD} FROM t_question {scope} ORDER BY {ORDER[query.sort]}
            LIMIT :page_size OFFSET (:page - 1) * :page_size""",
        params,
    ).fetchall()
    return {
        "items": items,
        "scope_total": sum(row[1] for row in rows),
        "tags": tags,
        "counts": counts,
        "total": counts[query.review_status or "total"],
    }


def change_status(db: sqlite3.Connection, change: ReviewChange) -> int | None:
    """仅匹配所见状态和版本，返回实际更新后的版本；未命中返回 None。"""
    row = db.execute(
        """UPDATE t_question SET review_status=:to_status, review_revision=review_revision+1
           WHERE id=:id AND review_status=:from_status AND review_revision=:review_revision
           RETURNING review_revision""",
        change.model_dump(),
    ).fetchone()
    return row[0] if row else None


def review_state(db: sqlite3.Connection, question_id: int) -> sqlite3.Row | None:
    """在条件更新持有的同一写事务中区分状态冲突与缺题。"""
    return db.execute(
        "SELECT review_status, review_revision FROM t_question WHERE id=?", (question_id,)
    ).fetchone()


def delete_question(db: sqlite3.Connection, question_id: int) -> bool:
    """仅使用本次实际删行返回的来源，防止旧请求复位重新识别后的原图。"""
    row = db.execute(
        "DELETE FROM t_question WHERE id=? RETURNING origin_id", (question_id,)
    ).fetchone()
    if row is None:
        return False
    db.execute(
        "UPDATE t_original_question SET status=0 WHERE question_id=?", (row["origin_id"],)
    )
    return True


def lesson_material(db: sqlite3.Connection, question_id: int) -> sqlite3.Row | None:
    """按主键读取四项原值和动画缓存，不加载识别原文、原图或记录。"""
    return db.execute(
        """SELECT id, question_text, answer_text, analysis, svg, svg_animation
           FROM t_question WHERE id=?""",
        (question_id,),
    ).fetchone()


def save_animation(db: sqlite3.Connection, question_id: int, svg_animation: str) -> None:
    """在复核版本的同一写锁内只写入本题动画。"""
    db.execute("UPDATE t_question SET svg_animation=? WHERE id=?", (svg_animation, question_id))


def update_stem(db: sqlite3.Connection, question_id: int, text: str) -> None:
    """在已核对版本的写事务内只改题干和更新时间。"""
    db.execute(
        "UPDATE t_question SET question_text=?, update_time=CURRENT_TIMESTAMP WHERE id=?",
        (text, question_id),
    )


def update_record(db: sqlite3.Connection, question_id: int, text: str) -> bool:
    """仅替换本题的个人记录，题目不存在时不补写。"""
    return db.execute(
        "UPDATE t_question SET record_text=? WHERE id=?", (text, question_id)
    ).rowcount == 1
