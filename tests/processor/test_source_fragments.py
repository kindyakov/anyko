import io
import json
import sys
from pathlib import Path
import unittest
import zipfile

sys.path.insert(0, str(Path('infra/mineru').resolve()))
from processor import ZipWriter, visual_inputs
from source_fragments import SOURCE_FRAGMENTS


class SourceFragmentReview(unittest.TestCase):
    def test_docx_preserves_block_order_and_marks_missing_attachments(self):
        from PIL import Image
        from docx_fragments import save_docx_fragments

        picture = io.BytesIO()
        Image.new('RGB', (32, 16), 'white').save(picture, format='PNG')
        source = io.BytesIO()
        with zipfile.ZipFile(source, 'w') as archive:
            archive.writestr('word/document.xml', """
                <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                    xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                    xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
                  <w:body>
                    <w:p><w:r><w:t>Договор 13</w:t></w:r></w:p>
                    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Сумма</w:t></w:r></w:p></w:tc>
                      <w:tc><w:p><w:r><w:t>450,00</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
                    <w:p><w:r><w:drawing><a:blip r:embed="rIdPic"/></w:drawing></w:r></w:p>
                    <w:p><w:r><w:drawing><a:blip r:link="rIdExternal"/></w:drawing></w:r></w:p>
                  </w:body>
                </w:document>
            """)
            archive.writestr('word/_rels/document.xml.rels', """
                <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                  <Relationship Id="rIdPic" Type="office/image" Target="media/scan.png"/>
                  <Relationship Id="rIdExternal" Type="office/image"
                      Target="https://invalid.example/scan.png" TargetMode="External"/>
                </Relationships>
            """)
            archive.writestr('word/media/scan.png', picture.getvalue())
        writer = ZipWriter()
        assets = visual_inputs(writer, source.getvalue(), 'docx')
        save_docx_fragments(source.getvalue(), writer, assets)
        fragments = json.loads(writer.files[SOURCE_FRAGMENTS])['fragments']
        self.assertEqual(
            [(item['id'], item['kind']) for item in fragments],
            [('b1', 'text'), ('b2', 'table'), ('b3.i1', 'image'), ('b4.i1', 'gap')],
        )
        self.assertEqual(fragments[0]['text'], 'Договор 13')
        self.assertEqual(fragments[1]['rows'][0][1]['text'], '450,00')
        self.assertEqual(fragments[2]['position'], {'type': 'docx', 'block': 3, 'visual': 1})
        self.assertIn(fragments[2]['imagePath'], writer.files)
        self.assertEqual(fragments[3]['reason'], 'image-unavailable')

    def test_raster_locations_keep_each_frame_and_low_confidence_region(self):
        from source_fragments import save_raster_fragments

        lines = [
            [{'text': 'Первая страница', 'bbox': [.1, .2, .5, .3], 'confidence': .95}],
            [{'text': 'Вторая страница', 'bbox': [.2, .3, .7, .4], 'confidence': .97},
             {'text': '?', 'bbox': [.3, .6, .7, .7], 'confidence': .1}],
        ]
        writer = ZipWriter()
        save_raster_fragments(writer, lines)
        fragments = json.loads(writer.files[SOURCE_FRAGMENTS])['fragments']
        self.assertEqual(
            [(item['id'], item['kind']) for item in fragments],
            [('f1', 'image'), ('f1.l1', 'text'), ('f2', 'image'),
             ('f2.l1', 'text'), ('f2.l2', 'gap')],
        )
        self.assertEqual(fragments[-2]['text'], 'Вторая страница')
        self.assertEqual(fragments[-1]['position'], {
            'type': 'raster', 'frame': 2, 'bbox': [.3, .6, .7, .7],
        })
        self.assertEqual(fragments[-1]['imagePath'], 'images/anyko-source-001.jpg')
