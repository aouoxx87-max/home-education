import pytest

from app.subjects.math.papers import storage


def test_refuses_old_library_without_opening_it(tmp_path):
    legacy = tmp_path / "papers.sqlite3"
    legacy.write_bytes(b"untouched")
    with pytest.raises(RuntimeError, match="独立目录"):
        storage.initialize()
    assert (
        legacy.read_bytes() == b"untouched"
        and not (tmp_path / "vision.sqlite3").exists()
    )
