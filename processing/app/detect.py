"""Identify files by their content, not only by their extension."""
import zipfile
from io import BytesIO

from .errors import ProcessingError

EXTENSIONS = {"pdf": "pdf", "jpg": "jpg", "jpeg": "jpg", "png": "png",
              "tif": "tiff", "tiff": "tiff", "xlsx": "xlsx", "xls": "xls", "csv": "csv"}


def detect_type(filename: str, data: bytes) -> str:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    declared = EXTENSIONS.get(ext)
    if not declared:
        raise ProcessingError("UNSUPPORTED_FORMAT", f"Unsupported file extension: .{ext}", status=415)
    if not data:
        raise ProcessingError("EMPTY_FILE", "The file is empty")
    ok = {
        "pdf": lambda: b"%PDF-" in data[:1024],
        "jpg": lambda: data[:3] == b"\xff\xd8\xff",
        "png": lambda: data[:8] == b"\x89PNG\r\n\x1a\n",
        "tiff": lambda: data[:4] in (b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+"),
        "xlsx": lambda: _is_xlsx(data),
        "xls": lambda: data[:8] == b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1",
        "csv": lambda: b"\x00" not in data[:65536],
    }[declared]()
    if not ok:
        raise ProcessingError("CORRUPTED_FILE", f"File content does not match the .{ext} format")
    return declared


def _is_xlsx(data: bytes) -> bool:
    if data[:4] != b"PK\x03\x04":
        return False
    try:
        with zipfile.ZipFile(BytesIO(data)) as archive:
            if sum(i.file_size for i in archive.infolist()) > 500 * 1024 * 1024:
                raise ProcessingError("FILE_TOO_LARGE", "Workbook expands beyond the safe limit", status=413)
            return "xl/workbook.xml" in archive.namelist()
    except zipfile.BadZipFile:
        return False
