import io
import json

import pytest
from PIL import Image

from app.subjects.math.papers import vision


def candidate():
    return {
        "id": "one",
        "number": "7",
        "category": "应用题",
        "bbox": [10, 100, 980, 999],
        "blocks": [{"kind": "text", "text": "如图。"}, {"kind": "figure", "ref": "a"}],
        "figures": [{"id": "a", "owner": "one", "bbox": [30, 120, 600, 500]}],
        "warnings": [],
    }


def parse(*questions, mode="page"):
    return vision.parse(
        json.dumps({"schemaVersion": 1, "questions": questions, "warnings": []}), mode
    )


def test_prepare_and_remove_metadata():
    im = Image.new("RGB", (130, 250), "white")
    exif = Image.Exif()
    exif[274] = 6
    exif[315] = "metadata test"
    buf = io.BytesIO()
    im.save(buf, "JPEG", exif=exif)
    pg, o = vision.prepare(buf.getvalue(), 0)
    assert pg.size == (250, 130) and o == 6 and not pg.info and not pg.getexif()
    assert vision.prepare(buf.getvalue(), 90)[0].size == im.size


@pytest.mark.parametrize(
    "bad",
    [
        [1, 2, 1, 3],
        [-1, 2, 9, 3],
        [1, 2, 1001, 3],
        [1, 2, float("nan"), 3],
        [False, 2, 9, 3],
    ],
)
def test_local_validation(bad):
    q = candidate()
    other = dict(candidate(), bbox=bad)
    questions, warnings = parse(q, other)
    assert len(questions) == 1 and warnings
    assert questions[0]["blocks"][1]["box"] == [0.03, 0.12, 0.6, 0.5]
    q["figures"][0]["bbox"] = bad
    item = parse(q)[0][0]
    assert item["warnings"] and len(item["blocks"]) == 1


def test_ownership_duplicates_and_modes():
    q = candidate()
    q["figures"][0]["owner"] = "other"
    item = parse(q)[0][0]
    assert item["warnings"] and len(item["blocks"]) == 1
    q = candidate()
    questions, _ = parse(q, q)
    assert all(i["warnings"] for i in questions)
    with pytest.raises(vision.Fault):
        parse(q, q, mode="single")
    with pytest.raises(vision.Fault):
        vision.parse("{", "page")
    assert vision.cooldown("2") == 2


def test_each_png_is_exact_oriented_source_pixels():
    from app.subjects.math.papers.bank import encode_assets

    im = Image.new("RGB", (401, 303))
    im.putdata(
        [
            (x % 255, y % 255, (x + y) % 255)
            for y in range(im.height)
            for x in range(im.width)
        ]
    )
    e = parse(candidate())[0][0]
    png = encode_assets(im, e)[1][-1]
    with Image.open(io.BytesIO(png)) as crop:
        assert (
            crop.size == (229, 116)
            and crop.tobytes() == im.crop((12, 36, 241, 152)).tobytes()
        )
