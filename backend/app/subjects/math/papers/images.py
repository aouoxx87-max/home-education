import hashlib
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageOps

from .models import Figure, Question


def correct(folder: Path, rotation: int) -> np.ndarray:
    with Image.open(folder / "original") as source:
        photo = ImageOps.exif_transpose(source)
        photo.thumbnail((2200, 2200))
        if photo.has_transparency_data:
            canvas = Image.new("RGB", photo.size, "white")
            canvas.paste(photo, mask=photo.convert("RGBA").getchannel("A"))
            photo = canvas
        page = np.array(photo.convert("RGB").rotate(-rotation, expand=True))
    page = deskew(flatten_page(page))
    Image.fromarray(page).save(folder / "page.png")
    return page


def flatten_page(page: np.ndarray) -> np.ndarray:
    height, width = page.shape[:2]
    grey = cv2.cvtColor(page, cv2.COLOR_RGB2GRAY)
    _, mask = cv2.threshold(cv2.GaussianBlur(grey, (9, 9), 0), 0, 255, cv2.THRESH_OTSU)
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return page
    outline = max(contours, key=cv2.contourArea)
    corners = cv2.approxPolyDP(outline, 0.02 * cv2.arcLength(outline, True), True)
    if (
        len(corners) != 4
        or not cv2.isContourConvex(corners)
        or not 0.35 < cv2.contourArea(outline) / (width * height) < 0.98
    ):
        return page
    points = corners[:, 0].astype(np.float32)
    order = points.sum(axis=1)
    diff = points[:, 0] - points[:, 1]
    indices = [order.argmin(), diff.argmax(), order.argmax(), diff.argmin()]
    if len(set(indices)) < 4:
        return page
    src = points[indices]
    w, h = (
        np.linalg.norm(src - np.roll(src, 1, axis=0), axis=1)
        .reshape(2, 2)
        .max(axis=0)[::-1]
        .astype(int)
    )
    dst = np.float32([[0, 0], [w - 1, 0], [w - 1, h - 1], [0, h - 1]])
    return cv2.warpPerspective(
        page, cv2.getPerspectiveTransform(src, dst), (int(w), int(h))
    )


def deskew(page: np.ndarray) -> np.ndarray:
    height, width = page.shape[:2]
    mask = ink(page)
    kernel = np.ones((3, max(8, width // 30)), np.uint8)
    lines, _ = cv2.findContours(
        cv2.dilate(mask, kernel), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE
    )
    angles = []
    for line in lines:
        _, (a, b), angle = cv2.minAreaRect(line)
        angle = angle if a > b else angle - 90
        if max(a, b) > max(3 * min(a, b), width * 0.12) and abs(angle) < 18:
            angles.append(angle)
    if not angles or abs(angle := float(np.median(angles))) < 0.25:
        return page
    transform = cv2.getRotationMatrix2D((width / 2, height / 2), angle, 1)
    size = np.ceil(np.abs(transform[:, :2]) @ [width, height]).astype(int)
    transform[:, 2] += (size - [width, height]) / 2
    return cv2.warpAffine(page, transform, tuple(size), borderValue=(255, 255, 255))


def ink(page):
    gray = cv2.cvtColor(page, cv2.COLOR_RGB2GRAY)
    return cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 35, 15
    )


def save_figures(folder: Path, question: Question):
    figures = [b for b in question.blocks if isinstance(b, Figure)]
    if not figures:
        return
    with Image.open(folder / "page.png") as page:
        for figure in figures:
            bounds = tuple(
                int(np.floor(v * n) if i < 2 else np.ceil(v * n))
                for i, (v, n) in enumerate(zip(figure.box, page.size * 2))
            )
            name = hashlib.sha256(str(bounds).encode()).hexdigest() + ".png"
            if not (folder / name).exists():
                page.crop(bounds).save(folder / name)
            figure.file = name
