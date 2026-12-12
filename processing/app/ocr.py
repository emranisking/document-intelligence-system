"""Tesseract OCR with image clean-up for poor scans."""
import re

import cv2
import numpy as np
import pytesseract
from PIL import Image, ImageOps

from .config import settings
from .errors import ProcessingError
from .layout import words_to_text


def _deskew(gray: np.ndarray) -> np.ndarray:
    """Find the rotation (within 8 degrees) that makes text rows sharpest."""
    scale = 800 / max(gray.shape)
    small = cv2.resize(gray, None, fx=scale, fy=scale) if scale < 1 else gray
    binary = cv2.threshold(small, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)[1]

    def score(angle: float) -> float:
        h, w = binary.shape
        matrix = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1)
        return float(np.var(cv2.warpAffine(binary, matrix, (w, h)).sum(axis=1)))

    best = max(np.arange(-8, 8.01, 0.5), key=score)
    if abs(best) < 0.5:
        return gray
    h, w = gray.shape
    matrix = cv2.getRotationMatrix2D((w / 2, h / 2), float(best), 1)
    return cv2.warpAffine(gray, matrix, (w, h), flags=cv2.INTER_CUBIC, borderValue=255)


def _base(image: Image.Image) -> np.ndarray:
    gray = np.array(ImageOps.exif_transpose(image).convert("L"))
    if max(gray.shape) < 2200:
        factor = 2200 / max(gray.shape)
        gray = cv2.resize(gray, None, fx=factor, fy=factor, interpolation=cv2.INTER_CUBIC)
    return _deskew(gray)


def _restore(image: Image.Image) -> np.ndarray:
    """For noisy, shadowed scans: denoise at the original resolution first, then flatten and enlarge."""
    gray = np.array(ImageOps.exif_transpose(image).convert("L"))
    flat = _flatten(cv2.fastNlMeansDenoising(gray, h=15))
    factor = max(2.0, 2200 / max(flat.shape)) if max(flat.shape) < 2600 else 1.0
    return _deskew(cv2.resize(flat, None, fx=factor, fy=factor, interpolation=cv2.INTER_CUBIC))


def repair_numbers(text: str) -> str:
    """Put back separators that OCR commonly loses in amounts, e.g. "2.400 00" -> "2,400.00"."""
    text = re.sub(r"(?m)(?<![\d.,])(\d{1,3}(?:[., ]\d{3})+|\d{1,3}) (\d{2})(?=\s{2,}|$)", r"\1.\2", text)
    return re.sub(r"(?<![\d.,])(\d{1,3}(?:[., ]\d{3})+)\.(\d{2})(?![\d.,])",
                  lambda m: re.sub(r"[. ]", ",", m[1]) + "." + m[2], text)


def _enhanced(gray: np.ndarray) -> np.ndarray:
    denoised = cv2.fastNlMeansDenoising(gray, h=15)
    contrast = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(denoised)
    return cv2.adaptiveThreshold(contrast, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, 41, 15)


def _flatten(gray: np.ndarray) -> np.ndarray:
    """Remove shadows and uneven lighting."""
    background = cv2.medianBlur(cv2.dilate(gray, np.ones((7, 7), np.uint8)), 31)
    return cv2.normalize(cv2.divide(gray, background, scale=255), None, 0, 255, cv2.NORM_MINMAX)


def _recognise(gray: np.ndarray, psm: int = 4) -> tuple[str, float]:
    data = pytesseract.image_to_data(gray, lang=settings.ocr_lang, config=f"--psm {psm}",
                                     output_type=pytesseract.Output.DICT, timeout=120)
    words, weighted, length = [], 0.0, 0
    for i, text in enumerate(data["text"]):
        confidence = float(data["conf"][i])
        if not text.strip() or confidence < 0:
            continue
        x, y = data["left"][i], data["top"][i]
        words.append((x, y, x + data["width"][i], y + data["height"][i], text))
        weighted += confidence * len(text)
        length += len(text)
    return words_to_text(words), (weighted / length if length else 0.0)


def _rotate_upright(gray: np.ndarray) -> np.ndarray:
    try:
        osd = pytesseract.image_to_osd(gray, output_type=pytesseract.Output.DICT, timeout=60)
    except pytesseract.TesseractError:
        return gray  # too little text to decide
    turns = {90: cv2.ROTATE_90_CLOCKWISE, 180: cv2.ROTATE_180, 270: cv2.ROTATE_90_COUNTERCLOCKWISE}
    return cv2.rotate(gray, turns[osd["rotate"]]) if osd.get("rotate") in turns else gray


def ocr_image(image: Image.Image) -> tuple[str, float]:
    """Return (text, mean confidence 0-100). Extra passes only run when the first is weak."""
    if image.width * image.height > settings.max_image_pixels:
        raise ProcessingError("FILE_TOO_LARGE", "Image resolution exceeds the safe limit", status=413)
    try:
        gray = _base(image)
        best = _recognise(gray)
        if best[1] < settings.ocr_min_confidence + 10:
            upright = _rotate_upright(gray)
            if upright is not gray:
                gray = _deskew(upright)
                best = max(best, _recognise(gray), key=_quality)
        for variant in (lambda: _restore(image), lambda: _flatten(gray), lambda: _enhanced(gray)):
            if best[1] >= settings.ocr_min_confidence + 10:
                break
            best = max(best, _recognise(variant()), key=_quality)
        return repair_numbers(best[0]), best[1]
    except pytesseract.TesseractNotFoundError as exc:
        raise ProcessingError("OCR_UNAVAILABLE", "Tesseract is not installed", transient=True, status=503) from exc
    except RuntimeError as exc:  # pytesseract timeout
        raise ProcessingError("OCR_TIMEOUT", str(exc), transient=True, status=503) from exc


def _quality(result: tuple[str, float]) -> float:
    text, confidence = result
    return confidence * min(len(text), 600)
