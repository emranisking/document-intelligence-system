"""Settings, all overridable through environment variables."""
import os
from decimal import Decimal
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent


def _int(name: str, default: int) -> int:
    return int(os.getenv(name, default))


class Settings:
    llm_provider = os.getenv("LLM_PROVIDER", "rules")  # rules | openai | anthropic
    llm_model = os.getenv("LLM_MODEL", "")
    llm_api_key = os.getenv("LLM_API_KEY", "")
    llm_base_url = os.getenv("LLM_BASE_URL", "")
    llm_timeout = _int("LLM_TIMEOUT_SECONDS", 90)
    llm_max_retries = _int("LLM_MAX_RETRIES", 3)
    llm_concurrency = _int("LLM_CONCURRENCY", 4)
    llm_max_chars = _int("LLM_MAX_CHARS", 60_000)

    internal_token = os.getenv("INTERNAL_TOKEN", "")
    ocr_lang = os.getenv("OCR_LANG", "eng")
    ocr_dpi = _int("OCR_DPI", 300)
    ocr_min_confidence = _int("OCR_MIN_CONFIDENCE", 70)
    date_order = os.getenv("DATE_ORDER", "DMY")  # used only to resolve ambiguous dates
    tolerance = Decimal(os.getenv("AMOUNT_TOLERANCE", "0.05"))

    max_file_bytes = _int("MAX_FILE_MB", 50) * 1024 * 1024
    max_pdf_pages = _int("MAX_PDF_PAGES", 1500)
    max_sheet_rows = _int("MAX_SHEET_ROWS", 50_000)
    max_image_pixels = _int("MAX_IMAGE_PIXELS", 80_000_000)
    model_dir = Path(os.getenv("EMBEDDING_MODEL_DIR", BASE / "models" / "minilm"))


settings = Settings()
