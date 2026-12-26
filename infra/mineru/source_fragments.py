"""Addresses into one immutable source and its local preparation."""
import json
import re


SOURCE_FRAGMENTS = 'source-fragments.json'
MAX_FRAGMENT_BYTES = 384 * 1024
MAX_FRAGMENTS = 4096
MAX_TEXT = 4000


def bbox(value):
    if value and len(value) == 4:
        left, top, right, bottom = value
        if 0 <= left < right <= 1 and 0 <= top < bottom <= 1:
            return list(value)
    return None


def at(position, bounds):
    bounds = bbox(bounds)
    return {**position, 'bbox': bounds} if bounds else position


class Fragments:
    def __init__(self):
        self.items = []
        self.size = 0
        self.truncated = False

    def add(self, identity, kind, position, origin, **content):
        if self.truncated:
            return None
        if len(content.get('text', '')) > MAX_TEXT:
            content['text'] = content['text'][:MAX_TEXT]
            content['partial'] = True
        item = {'id': identity, 'kind': kind, 'position': position, 'origin': origin, **content}
        size = len(json.dumps(item, ensure_ascii=False, separators=(',', ':')).encode()) + 1
        if len(self.items) >= MAX_FRAGMENTS or self.size + size > MAX_FRAGMENT_BYTES - 128:
            self.truncated = True
            return None
        self.items.append(item)
        self.size += size
        return identity

    def attach_image(self, items, path):
        extra = len(f',"imagePath":"{path}"'.encode())
        for item in items:
            if self.size + extra > MAX_FRAGMENT_BYTES - 128:
                break
            item['imagePath'] = path
            self.size += extra

    def save(self, writer):
        writer.write_string(SOURCE_FRAGMENTS, json.dumps({
            'version': 1, 'fragments': self.items, 'truncated': self.truncated,
        }, ensure_ascii=False, separators=(',', ':')))


def html_rows(content):
    from lxml import html

    if not content.lstrip().lower().startswith('<table'):
        return [], True
    table = html.fromstring(content)
    rows = []
    partial = len(table.xpath('.//table')) > 0
    for row in table.xpath('./tr | ./thead/tr | ./tbody/tr | ./tfoot/tr'):
        cells = []
        for cell in row.xpath('./td | ./th'):
            text = ' '.join(cell.text_content().split())
            partial |= len(text) > MAX_TEXT or bool(cell.xpath('.//img'))
            parsed = {'text': text[:MAX_TEXT]}
            if cell.tag == 'th':
                parsed['header'] = True
            for name in ('colspan', 'rowspan'):
                value = cell.get(name, '1')
                if re.fullmatch(r'[1-9][0-9]{0,2}', value) and value != '1':
                    parsed[name] = int(value)
                elif value != '1':
                    partial = True
            cells.append(parsed)
        if cells:
            rows.append(cells)
    return rows, partial or not rows


class PdfFragments:
    def __init__(self):
        self.fragments = Fragments()
        self.last_table = None

    def page(self, parsed, number, render_block, assets, table_origins, scanned,
             selected, selected_content, unrecognized, ocr_failed, rotated, embedded_text):
        prefix = f'p{number}'
        position = {'type': 'pdf', 'page': number}
        previous_table = self.last_table
        self.last_table = None
        start = len(self.fragments.items)
        for index, block in enumerate(parsed.blocks, start=1):
            identity = f'{prefix}.b{index}'
            place = at(position, None if rotated else block.bbox)
            if block.type == 'table':
                for part, body in enumerate(
                    (part for part in block.content if part.type == 'table_body'), start=1
                ):
                    path = body.image_path
                    origin = 'native' if table_origins.get(path, {}).get('origin') == 'native' else 'unverified'
                    rows, partial = html_rows(body.content)
                    continuation = (previous_table if block.continues_prev and part == 1
                                    and self.last_table is None else None)
                    table = self.fragments.add(
                        f'{identity}.t{part}', 'table', at(place, None if rotated else body.bbox), origin,
                        **({'rows': rows} if rows else {}),
                        **({'imagePath': path} if path and path in assets else {}),
                        **({'continuationOf': continuation} if continuation else {}),
                        **({'partial': True} if partial or (block.continues_prev and not continuation) else {}),
                    )
                    self.last_table = continuation or table
                    if not rows:
                        self.fragments.add(f'{identity}.t{part}.gap', 'gap', place, 'unread', reason='table-unread')
            elif block.type == 'image':
                self.image(block, identity, place, assets, rotated)
            elif not selected_content or not any(
                overlaps(block.bbox, line['bbox']) for line in selected
            ):
                text = render_block(block).strip()
                if text:
                    self.fragments.add(identity, 'text', place, 'ocr' if scanned else 'unverified', text=text)
        for index, line in enumerate(selected, start=1):
            self.fragments.add(
                f'{prefix}.l{index}', 'text', at(position, None if rotated else line['bbox']),
                'ocr', text=line['text'],
            )
        if embedded_text:
            self.fragments.add(f'{prefix}.embedded', 'text', position, 'unverified', text=embedded_text)
        for index, line in enumerate(unrecognized, start=1):
            self.fragments.add(
                f'{prefix}.g{index}', 'gap', at(position, None if rotated else line['bbox']),
                'unread', reason='text-unread',
            )
        if ocr_failed or len(self.fragments.items) == start:
            self.fragments.add(f'{prefix}.gap', 'gap', position, 'unread', reason='text-unread')

    def image(self, block, identity, place, assets, rotated):
        for part, body in enumerate(
            (body for body in block.content if body.type == 'image_body'), start=1
        ):
            target = f'{identity}.i{part}'
            area = at(place, None if rotated else body.bbox)
            path = body.image_path
            if path and path in assets:
                self.fragments.add(target, 'image', area, 'unverified', imagePath=path)
            else:
                self.fragments.add(target, 'gap', area, 'unread', reason='image-unavailable')


def overlaps(first, second):
    if not bbox(first) or not bbox(second):
        return False
    left, top, right, bottom = second
    x = (left + right) / 2
    y = (top + bottom) / 2
    return first[0] <= x <= first[2] and first[1] <= y <= first[3]


def save_raster_fragments(writer, frames):
    from pdf_ocr import MIN_SCORE, normalized, reading_rows

    fragments = Fragments()
    for frame, lines in enumerate(frames, start=1):
        identity = f'f{frame}'
        position = {'type': 'raster', 'frame': frame}
        image = f'images/anyko-source-{frame - 1:03d}.jpg'
        fragments.add(identity, 'image', position, 'unverified', imagePath=image)
        for index, line in enumerate(
            (line for row in reading_rows(lines) for line in row), start=1
        ):
            target = f'{identity}.l{index}'
            place = at(position, line['bbox'])
            if line['confidence'] >= MIN_SCORE and normalized(line['text']):
                fragments.add(target, 'text', place, 'ocr', text=line['text'], imagePath=image)
            else:
                fragments.add(target, 'gap', place, 'unread', reason='text-unread', imagePath=image)
        if not lines:
            fragments.add(f'{identity}.gap', 'gap', position, 'unread', reason='text-unread', imagePath=image)
    fragments.save(writer)
