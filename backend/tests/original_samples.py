"""Small synthetic image fixtures shared by the HTTP and browser tests."""

import sys
from io import BytesIO

from PIL import Image


def sample(kind):
    out = BytesIO()
    exif = Image.Exif()
    exif[274] = 6
    with Image.new("CMYK" if kind == "cmyk" else "RGB", (1024, 768), "teal") as im:
        im.save(
            out,
            "JPEG",
            exif=exif,
            progressive=kind == "progressive",
            restart_marker_rows=2 if kind == "restart" else 0,
        )
    jpeg = out.getvalue()
    return jpeg[: len(jpeg) // 2] + jpeg[-2:] if kind == "short-scan" else jpeg


if __name__ == "__main__":
    sys.stdout.buffer.write(sample(sys.argv[1]))
