"""Addresses in the original OOXML body. Block numbers are independent of pagination."""
import io
import posixpath
from urllib.parse import unquote
import zipfile

from docx_media import REL_ATTRIBUTES, WORD
from source_fragments import Fragments, MAX_TEXT


def word_value(node, path, default=None):
    child = node.find(path.replace('w:', WORD))
    return child.get(WORD + 'val', default) if child is not None else default


def text_of(node):
    paragraphs = [node] if node.tag == WORD + 'p' else list(node.iter(WORD + 'p'))
    return '\n'.join(''.join(
        (part.text or '') if part.tag == WORD + 't' else ' '
        for part in paragraph.iter() if part.tag in {WORD + 't', WORD + 'tab', WORD + 'br'}
    ).strip() for paragraph in paragraphs).strip()


def table_rows(node):
    rows = []
    merges = {}
    partial = len(node.findall('.//' + WORD + 'tbl')) > 0
    for row in node.findall(WORD + 'tr'):
        header = row.find(WORD + 'trPr/' + WORD + 'tblHeader')
        is_header = header is not None and header.get(WORD + 'val') not in {'0', 'false', 'off'}
        cells = []
        column = 0
        active = {}
        for cell in row.findall(WORD + 'tc'):
            width = word_value(cell, 'w:tcPr/w:gridSpan', '1')
            span = int(width) if width.isascii() and width.isdecimal() and len(width) <= 3 else 1
            span = max(1, span)
            merge = word_value(cell, 'w:tcPr/w:vMerge', 'continue')
            previous = merges.get((column, span))
            if merge == 'continue' and previous is not None:
                previous['rowspan'] = previous.get('rowspan', 1) + 1
                active[column, span] = previous
            else:
                text = text_of(cell)
                partial |= len(text) > MAX_TEXT or merge == 'continue'
                value = {'text': text[:MAX_TEXT]}
                if is_header:
                    value['header'] = True
                if span > 1:
                    value['colspan'] = span
                if merge == 'restart':
                    active[column, span] = value
                cells.append(value)
            column += span
        rows.append(cells)
        merges = active
    return rows, partial or not rows


def image_relationships(archive, parse):
    try:
        root = parse('word/_rels/document.xml.rels')
    except KeyError:
        return set()
    locations = set()
    names = set(archive.namelist())
    supported = {'.png', '.jpeg', '.jpg', '.webp', '.gif', '.bmp'}
    for relation in root:
        target = relation.get('Target')
        if (not target or relation.get('TargetMode') == 'External'
                or not relation.get('Type', '').endswith('/image')):
            continue
        target = unquote(target)
        path = posixpath.normpath(target.lstrip('/') if target.startswith('/') else posixpath.join('word', target))
        if path.startswith('word/media/') and path in names and posixpath.splitext(path)[1].lower() in supported:
            locations.add(relation.get('Id'))
    return locations


def save_docx_fragments(data, writer):
    from lxml import etree

    fragments = Fragments()
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        parser = etree.XMLParser(resolve_entities=False, no_network=True)

        def parse(path):
            entry = archive.getinfo(path)
            if entry.file_size > 16 * 1024 * 1024:
                raise ValueError('DOCUMENT_VISUALS_TOO_LARGE')
            return etree.fromstring(archive.read(entry), parser=parser)

        body = parse('word/document.xml').find(WORD + 'body')
        pictures = image_relationships(archive, parse)
        if body is None:
            fragments.add('body.gap', 'gap', {'type': 'source'}, 'unread', reason='structure-unavailable')
        else:
            add_body(fragments, body, pictures)
        for index, name in enumerate(sorted(set(archive.namelist())), start=1):
            if name.startswith(('word/header', 'word/footer', 'word/footnotes.', 'word/endnotes.')) and name.endswith('.xml'):
                fragments.add(f'part{index}.gap', 'gap', {'type': 'source'}, 'unread', reason='structure-unavailable')
    fragments.save(writer)


def add_body(fragments, body, pictures):
    for block, node in enumerate(body, start=1):
        if node.tag == WORD + 'sectPr':
            continue
        identity = f'b{block}'
        position = {'type': 'docx', 'block': block}
        if node.tag == WORD + 'p':
            text = text_of(node)
            if text:
                fragments.add(identity, 'text', position, 'native', text=text)
        elif node.tag == WORD + 'tbl':
            rows, partial = table_rows(node)
            fragments.add(identity, 'table', position, 'native', rows=rows,
                          **({'partial': True} if partial else {}))
        else:
            fragments.add(identity, 'gap', position, 'unread', reason='structure-unavailable')
        for number, visual in enumerate(
            (element for element in node.iter() if element.tag in {WORD + 'drawing', WORD + 'pict'}), start=1
        ):
            target = f'{identity}.i{number}'
            place = {**position, 'visual': number}
            refs = {part.get(name) for part in visual.iter() for name in REL_ATTRIBUTES}
            if refs & pictures:
                fragments.add(target, 'image', place, 'unverified')
            else:
                fragments.add(target, 'gap', place, 'unread', reason='image-unavailable')
