"""Rebuild visual text lines from positioned words.

Both the PDF text layer and OCR give word boxes. Joining them by row, and keeping wide
horizontal gaps as several spaces, preserves label/value pairs and table columns."""


def words_to_text(words: list[tuple[float, float, float, float, str]]) -> str:
    """words: (x0, y0, x1, y1, text)."""
    rows: list[list] = []
    for word in sorted(words, key=lambda w: ((w[1] + w[3]) / 2, w[0])):
        centre, height = (word[1] + word[3]) / 2, word[3] - word[1]
        if rows and abs(centre - rows[-1][0]) <= max(height, rows[-1][1]) * 0.5:
            rows[-1][2].append(word)
        else:
            rows.append([centre, height, [word]])
    lines = []
    for _, height, row in rows:
        row.sort(key=lambda w: w[0])
        line, previous_end = "", None
        for x0, _y0, x1, _y1, text in row:
            if previous_end is not None:
                line += "   " if x0 - previous_end > height * 1.1 else " "
            line += text
            previous_end = x1
        lines.append(line)
    return "\n".join(lines)
