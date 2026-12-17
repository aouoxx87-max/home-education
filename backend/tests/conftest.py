import pytest


@pytest.fixture(autouse=True)
def isolated_papers(tmp_path, monkeypatch):
    monkeypatch.setenv("XINGYA_PAPER_DIR", str(tmp_path))
