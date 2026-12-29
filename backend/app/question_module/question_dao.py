import sqlite3
from collections.abc import Iterator
from dataclasses import fields

from .question_model import Question, ReviewEdit

# 建表、追加列和定位待回填字段共用同一份列定义。
CONTEXT_COLUMNS = {
    "difficulty_stars": """INTEGER CHECK (difficulty_stars IS NULL OR
        (typeof(difficulty_stars) = 'integer' AND difficulty_stars BETWEEN 1 AND 5))""",
    "sub_questions": "TEXT",
    "question_text": "TEXT",
    "answer_text": "TEXT",
    "analysis": "TEXT",
}


def ensure_schema(db: sqlite3.Connection) -> None:
    """在启动事务中追加缺失列，成功绘图提示词不参与历史提取。"""
    optional = {
        **CONTEXT_COLUMNS,
        "user_prompt": "TEXT",
        "svg_animation": "TEXT",
        "record_text": "TEXT NOT NULL DEFAULT ''",
        "review_status": """TEXT NOT NULL DEFAULT 'pending'
            CHECK (review_status IN ('pending', 'reviewing', 'mastered'))""",
        "review_revision": "INTEGER NOT NULL DEFAULT 0",
    }
    definitions = ", ".join(f"{name} {sql}" for name, sql in optional.items())
    # 原图可独立删除，origin_id 仅保留来源编号。
    db.execute(f"""CREATE TABLE IF NOT EXISTS t_question(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        origin_id BIGINT NOT NULL UNIQUE,
        subject VARCHAR,
        tags VARCHAR,
        context TEXT NOT NULL,
        svg TEXT,
        create_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        update_time TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        {definitions})""")
    columns = {row[1] for row in db.execute("PRAGMA table_info(t_question)")}
    if {field.name for field in fields(Question)} - optional.keys() - columns:
        raise RuntimeError("题目表结构不兼容，请检查已有数据库")
    for name, sql in optional.items():
        if name not in columns:
            db.execute(f"ALTER TABLE t_question ADD COLUMN {name} {sql}")

    # 详情改题、审核保存和配图再生成共用失效条件。审核页把缺失文本显示为空串。
    db.execute("""CREATE TRIGGER IF NOT EXISTS invalidate_question_animation
        AFTER UPDATE OF question_text, answer_text, analysis, svg ON t_question
        WHEN OLD.svg_animation IS NOT NULL AND (
            COALESCE(OLD.question_text, '') IS NOT COALESCE(NEW.question_text, '') OR
            COALESCE(OLD.answer_text, '') IS NOT COALESCE(NEW.answer_text, '') OR
            COALESCE(OLD.analysis, '') IS NOT COALESCE(NEW.analysis, '') OR
            OLD.svg IS NOT NEW.svg)
        BEGIN
            UPDATE t_question SET svg_animation=NULL WHERE id=NEW.id;
        END""")


def incomplete_questions(
    db: sqlite3.Connection,
) -> Iterator[tuple[int, int, str, tuple[str, ...]]]:
    """按主键分批读取有空列的历史题目；读完一批再交给调用方更新。"""
    if db.execute("PRAGMA user_version").fetchone()[0] >= 1:
        return
    flags = [f"{name} IS NULL" for name in CONTEXT_COLUMNS]
    after_id = None
    while True:
        seek = "AND id > ?" if after_id is not None else ""
        rows = db.execute(
            f"""SELECT id, origin_id, context, {', '.join(flags)} FROM t_question
                WHERE ({' OR '.join(flags)}) AND typeof(context) = 'text' {seek}
                ORDER BY id LIMIT 64""",
            (after_id,) if after_id is not None else (),
        ).fetchall()
        if not rows:
            # 和加列、回填共用启动事务，失败时版本号也回滚。
            db.execute("PRAGMA user_version = 1")
            return
        for key, origin_id, context, *nulls in rows:
            missing = tuple(name for name, empty in zip(CONTEXT_COLUMNS, nulls) if empty)
            yield key, origin_id, context, missing
        after_id = rows[-1][0]


def fill_missing(
    db: sqlite3.Connection, key: int, question: Question, missing: tuple[str, ...]
) -> None:
    """在初始化写锁内只更新历史行中为空且能从原文提取的列。"""
    values = {
        name: getattr(question, name)
        for name in CONTEXT_COLUMNS
        if name in missing and getattr(question, name) is not None
    }
    if values:
        assignments = ", ".join(f"{name} = :{name}" for name in values)
        db.execute(
            f"UPDATE t_question SET {assignments} WHERE id = :id", {**values, "id": key}
        )


def save_question(db: sqlite3.Connection, question: Question) -> None:
    """在调用方的完成事务中插入题目原文及解析结果，禁止覆盖已有题目。"""
    result = db.execute(
        """INSERT INTO t_question(origin_id, subject, tags, context, svg, user_prompt,
                                  difficulty_stars, sub_questions, question_text, answer_text, analysis)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            question.origin_id,
            question.subject,
            question.tags,
            question.context,
            question.svg,
            question.user_prompt,
            question.difficulty_stars,
            question.sub_questions,
            question.question_text,
            question.answer_text,
            question.analysis,
        ),
    )
    if result.rowcount != 1:
        raise sqlite3.IntegrityError("题目写入未完成")


def query_review(db: sqlite3.Connection, origin_id: int) -> sqlite3.Row | None:
    """按唯一来源读取审核字段与配图，缺失提示词时供服务层提取原题干。"""
    return db.execute(
        """SELECT id, origin_id, review_status, review_revision, record_text, svg_animation, difficulty_stars, svg, user_prompt,
                  CASE WHEN user_prompt IS NULL THEN context END AS prompt_context,
                  COALESCE(tags, '') AS tags,
                  COALESCE(question_text, '') AS question_text,
                  COALESCE(answer_text, '') AS answer_text, COALESCE(analysis, '') AS analysis
           FROM t_question WHERE origin_id = ?""",
        (origin_id,),
    ).fetchone()


def query_image(db: sqlite3.Connection, origin_id: int) -> sqlite3.Row | None:
    """从题目关联原图，区分题目不存在和仅原图已删除。"""
    return db.execute(
        """SELECT o.image FROM t_question AS q
           LEFT JOIN t_original_question AS o ON o.question_id = q.origin_id
           WHERE q.origin_id = ?""",
        (origin_id,),
    ).fetchone()


def update_review(db: sqlite3.Connection, edit: ReviewEdit) -> int | None:
    """仅更新已有题目的四个可编辑字段和 UTC 时间，返回题目主键。"""
    row = db.execute(
        """UPDATE t_question SET tags=?, question_text=?, answer_text=?, analysis=?,
                                 update_time=CURRENT_TIMESTAMP
           WHERE id=? AND origin_id=? RETURNING id""",
        (edit.tags, edit.question_text, edit.answer_text, edit.analysis, edit.id, edit.origin_id),
    ).fetchone()
    return row[0] if row else None


def review_exists(db: sqlite3.Connection, origin_id: int) -> bool:
    """在保存未命中的事务内检查该来源是否已换题，不加载正文。"""
    return db.execute("SELECT 1 FROM t_question WHERE origin_id=?", (origin_id,)).fetchone() is not None


def drawing_snapshot(db: sqlite3.Connection, origin_id: int) -> sqlite3.Row | None:
    """在发起绘图前读取题目、当前配图版本及其唯一绑定的原图。"""
    return db.execute(
        """SELECT q.id, q.origin_id, q.svg, q.user_prompt, o.image
           FROM t_question AS q LEFT JOIN t_original_question AS o
           ON o.question_id = q.origin_id WHERE q.origin_id = ?""",
        (origin_id,),
    ).fetchone()


def replace_drawing(
    db: sqlite3.Connection, previous: sqlite3.Row, svg: str, user_prompt: str
) -> bool:
    """只在双编号、原图字节和旧配图记录均未变化时原子替换配图与提示词。"""
    result = db.execute(
        """UPDATE t_question SET svg=?, user_prompt=?, update_time=CURRENT_TIMESTAMP
           WHERE id=? AND origin_id=? AND svg IS ? AND user_prompt IS ?
             AND EXISTS (SELECT 1 FROM t_original_question AS o
                         WHERE o.question_id=t_question.origin_id AND o.image=?)""",
        (
            svg, user_prompt, previous["id"], previous["origin_id"],
            previous["svg"], previous["user_prompt"], previous["image"],
        ),
    )
    return result.rowcount == 1
