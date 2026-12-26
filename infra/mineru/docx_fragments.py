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
        root = parse(archive, 'word/_rels/document.xml.rels')
    except KeyError:
        return {}
    locations = {}
    for relation in root:
        identity = relation.get('Id')
        if not identity or not relation.get('Type', '').endswith('/image'):
            continue
        target = relation.get('Target')
        if identity in locations or not target or relation.get('TargetMode') == 'External':
            locations[identity] = None
            continue
        target = unquote(target)
        path = posixpath.normpath(target.lstrip('/') if target.startswith('/') else posixpath.join('word', target))
        locations[identity] = path if path.startswith('word/media/') else None
    return locations


def save_docx_fragments(data, writer, assets, prepared=None):
    from lxml import etree

    fragments = Fragments()
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        parser = etree.XMLParser(resolve_entities=False, no_network=True)

        def parse(document, path):
            entry = document.getinfo(path)
            if entry.file_size > 16 * 1024 * 1024:
                raise ValueError('DOCUMENT_VISUALS_TOO_LARGE')
            return etree.fromstring(document.read(entry), parser=parser)

        body = parse(archive, 'word/document.xml').find(WORD + 'body')
        original_pictures = image_relationships(archive, parse)
        pictures = original_pictures
        if prepared is not None:
            # Normalization can retarget a legacy image while preserving its relationship ID.
            with zipfile.ZipFile(io.BytesIO(prepared)) as processing_copy:
                pictures = image_relationships(processing_copy, parse)
        image_paths = {identity: assets.get(pictures.get(identity)) for identity in original_pictures}
        if body is None:
            fragments.add('body.gap', 'gap', {'type': 'source'}, 'unread', reason='structure-unavailable')
        else:
            add_body(fragments, body, image_paths)
        for index, name in enumerate(sorted(set(archive.namelist())), start=1):
            if name.startswith(('word/header', 'word/footer', 'word/footnotes.', 'word/endnotes.')) and name.endswith('.xml'):
                fragments.add(f'part{index}.gap', 'gap', {'type': 'source'}, 'unread', reason='structure-unavailable')
    fragments.save(writer)


def add_body(fragments, body, image_paths):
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
            paths = {image_paths[ref] for ref in refs if ref in image_paths}
            path = paths.pop() if len(paths) == 1 else None
            if path:
                fragments.add(target, 'image', place, 'unverified', imagePath=path)
            else:
                fragments.add(target, 'gap', place, 'unread', reason='image-unavailable')
