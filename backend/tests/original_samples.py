"""Small synthetic image fixtures shared by the HTTP and browser tests."""

import sys
from io import BytesIO

from PIL import Image, PngImagePlugin


def sample(kind):
    out = BytesIO()
    if kind in {"cmyk-limit", "cmyk-over"}:
        width = 6000 if kind == "cmyk-limit" else 6001
        with Image.new("CMYK", (width, 4000), "darkred") as im:
            im.save(out, "JPEG")
        return out.getvalue()
    if kind in {"apng-default", "text-crc"}:
        with Image.new("RGBA", (32, 16), (2, 4, 8, 0)) as im:
            if kind == "apng-default":
                im.save(
                    out,
                    "PNG",
                    save_all=True,
                    default_image=True,
                    append_images=[Image.new("RGBA", im.size, "blue")],
                )
                return out.getvalue()
            meta = PngImagePlugin.PngInfo()
            meta.add_text("Comment", "hello")
            im.save(out, "PNG", pnginfo=meta)
        data = bytearray(out.getvalue())
        pos = data.index(b"tEXtComment\0hello") + len(b"tEXtComment\0hello")
        data[pos] ^= 1  # change only the stored CRC, not the text or pixels
        return bytes(data)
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
