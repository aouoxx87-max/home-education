import json
import sqlite3

from PIL import Image

from app.subjects.math.papers import storage


def test_migrates_real_legacy_schema_twice_without_creating_mistakes(tmp_path):
    folder = tmp_path / "legacy"
    folder.mkdir()
    Image.new("RGB", (360, 240), "white").save(folder / "page.png")
    with sqlite3.connect(tmp_path / "papers.sqlite3") as db:
        db.executescript("""
        CREATE TABLE papers(id TEXT PRIMARY KEY, owner TEXT NOT NULL,digest TEXT NOT NULL,name TEXT NOT NULL,size INTEGER NOT NULL,rotation INTEGER NOT NULL,created TEXT DEFAULT CURRENT_TIMESTAMP,stage TEXT,boxes TEXT,error TEXT,UNIQUE(owner,digest,rotation));
        CREATE TABLE questions(paper TEXT REFERENCES papers(id),position INTEGER NOT NULL,content TEXT NOT NULL,confirmed INTEGER DEFAULT 0,version INTEGER DEFAULT 0,PRIMARY KEY(paper,position));
        INSERT INTO papers VALUES('legacy','lib','digest','合成.png',1000,0,'2026-01-01','ready','[]','');
        """)
        q = {
            "number": "8",
            "category": "填空题",
            "box": [0.0, 0.0, 1.0, 1.0],
            "blocks": [
                {"kind": "text", "text": "求 $x$ = ( )", "uncertain": []},
                {"kind": "figure", "box": [0.2, 0.3, 0.6, 0.7], "file": ""},
            ],
        }
        db.execute("INSERT INTO questions VALUES('legacy',0,?,1,3)", (json.dumps(q),))
    storage.initialize()
    data = storage.detail("lib", "legacy")
    storage.initialize()
    assert storage.detail("lib", "legacy") == data
    q = data["questions"][0]
    assert q["version"] == 3 and q["confirmed"]
    assert [b["kind"] for b in q["document"]["blocks"]] == ["paragraph", "image"]
    with storage.database() as db:
        assert db.execute("SELECT COUNT(*) FROM student_mistakes").fetchone()[0] == 0
        assert all(
            bytes(r[0]).startswith(b"\x89PNG")
            for r in db.execute("SELECT file_data FROM question_assets")
        )
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
