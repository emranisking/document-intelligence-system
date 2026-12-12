"""Split a multi-page document into one group of pages per invoice."""
from .extraction.rules import NUMBER_LABEL


def _number(text: str) -> str | None:
    for line in text.splitlines():
        m = NUMBER_LABEL.search(line)
        if m and any(c.isdigit() for c in m[1]):
            return m[1].rstrip(".-/").upper()
    return None


def segment(pages: list[dict]) -> list[list[dict]]:
    """A new invoice starts when a page shows a different invoice number. Pages without one
    (continuations) stay with the invoice before them."""
    groups: list[list[dict]] = []
    current = None
    for page in pages:
        number = _number(page["text"])
        if not groups or (number and current and number != current):
            groups.append([])
        groups[-1].append(page)
        current = number or current
    return groups
