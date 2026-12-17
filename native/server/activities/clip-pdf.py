"""Find a short, contiguous printed passage and crop only the actual PDF pixels."""
import base64
from contextlib import closing
import io
import json
import re
import resource
import sys

resource.setrlimit(resource.RLIMIT_CPU, (4, 4))
import pypdfium2 as pdfium
from PIL import Image

meta = json.loads(sys.stdin.buffer.readline(8192))
pdf = pdfium.PdfDocument(sys.stdin.buffer.read(6_000_000))
wanted = int(meta.get("page") or 0) - 1
terms = set(meta["terms"])
best = None
starts = {"for", "without", "with", "upon", "each", "the", "a", "an", "any", "within", "after",
          "before", "all", "if", "until", "every", "during", "when", "this", "in", "at"}
invalid = starts | {"to", "and", "or", "one", "more", "which", "of", "be", "but", "are",
                    "is", "that", "shall", "by", "from", "will", "would", "must", "as", "have"}


def candidates(body):
    # Search across printed line wraps. Keep the page boundary and original
    # glyph offsets, so a crop never needs reconstructed type or invented words.
    matches = list(re.finditer(r"\S+", body))
    words = [m.group() for m in matches]
    normalized = [w.strip('.,;:!?()"').lower() for w in words]
    for i, word in enumerate(words):
        front = i == 0 or words[i - 1][-1] in ".!?"
        if not front and normalized[i] not in starts and words[i - 1][-1] not in ".,:;":
            continue
        if i and words[i - 1].endswith("-"):
            continue
        relevant = set()
        for j in range(i, min(len(words), i+20)):
            current = words[j]
            terminal = current.endswith((".", "!", "?"))
            if current.endswith("-"):
                break
            if normalized[j] in terms:
                relevant.add(normalized[j])
            if j-i >= 7 and relevant and normalized[j] not in invalid:
                if terminal or current.endswith((",", ";", ":")) or normalized[j] in {"hours", "days", "minutes", "weeks", "years"}:
                    score = sum(6 if t.isdigit() else 2 for t in relevant)
                    score += (4 if terminal else 0) + (3 if front else 0)
                    score += 2 if normalized[i] == "within" and terminal else 0
                    score -= abs(j-i-13)*0.06
                    excerpt = " ".join(words[i:j+1])
                    if len(excerpt) <= 220:
                        yield score, matches[i].start(), matches[j].end(), excerpt
            if terminal:
                break


for i in dict.fromkeys([wanted] + list(range(min(48, len(pdf))))):
    if not 0 <= i < len(pdf):
        continue
    with closing(pdf[i]) as page:
        text = page.get_textpage()
        body = text.get_text_range(0, min(30000, text.count_chars()))
        text.close()
        for rank, start, end, snippet in candidates(body):
            score = rank + (2 if i == wanted else 0)
            if best is None or best[0] < score:
                best = (score, i, start, end, snippet)

if not best:
    raise ValueError("Missing match")
_, index, start, end, snippet = best
with closing(pdf[index]) as page:
    text = page.get_textpage()
    # Reject bad character mappings rather than exposing unrelated text.
    if ' '.join(text.get_text_range(start, end-start).split()) != snippet:
        raise ValueError('Mismatched PDF text coordinates')
    rows = []
    for i in range(start, end):
        if text.get_text_range(i, 1).isspace():
            continue
        x, y, x2, y2 = text.get_charbox(i)
        if not rows or abs(y - rows[-1][1]) > 6:
            rows.append([x, y, x2, y2])
        else:
            a, b, c, d = rows[-1]
            rows[-1] = [min(x, a), min(y, b), max(x2, c), max(y2, d)]
    width, height = page.get_size()
    if not 1 <= len(rows) <= 6 or max(width, height) > 3200:
        raise ValueError('Invalid page geometry')
    # A narrow column may cross several lines. Stack the unmodified slices left
    # aligned to remove empty gutters instead of shrinking an entire page.
    clips = []
    for x, y, x2, y2 in rows:
        if not 1 < x2 - x < 2300 or not 1 < y2 - y < 110:
            raise ValueError('Invalid crop bounds')
        crop = max(0, x-1), max(0, y-1), max(0, width-x2-1), max(0, height-y2-1)
        clips.append(page.render(scale=2.5, crop=crop, may_draw_forms=False).to_pil().convert('RGB'))
    image = Image.new('RGB', (max(im.width for im in clips)+20, sum(im.height+4 for im in clips)+16), 'white')
    y = 8
    for im in clips:
        image.paste(im, (10, y))
        y += im.height + 4
    image.thumbnail((900, 500))
    out = io.BytesIO()
    image.save(out, format='WEBP', quality=87)
    print(json.dumps({'method': 'pdf', 'locator': 'Page '+str(index+1)+' · line crops',
                      'snippet': snippet, 'crop': 'data:image/webp;base64,'+base64.b64encode(out.getvalue()).decode('ascii')}))
