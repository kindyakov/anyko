"""Build a synthetic PDF with selectable text and an image of a document."""
from io import BytesIO
from pathlib import Path

from PIL import Image

root = Path(__file__).resolve().parent
photo = Image.open(root.parent / 'active' / '01-passport.png').convert('RGB')
buffer = BytesIO()
photo.save(buffer, 'JPEG', quality=85)
image = buffer.getvalue()
content = b'BT /F1 14 Tf 50 780 Td (Synthetic mixed document: text and photo) Tj ET\nq 500 0 0 320 45 390 cm /Photo Do Q\n'
objects = [
    b'<< /Type /Catalog /Pages 2 0 R >>',
    b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> /XObject << /Photo 5 0 R >> >> /Contents 6 0 R >>',
    b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    f'<< /Type /XObject /Subtype /Image /Width {photo.width} /Height {photo.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {len(image)} >>\nstream\n'.encode() + image + b'\nendstream',
    f'<< /Length {len(content)} >>\nstream\n'.encode() + content + b'endstream',
]
pdf = bytearray(b'%PDF-1.4\n')
offsets = [0]
for number, obj in enumerate(objects, 1):
    offsets.append(len(pdf))
    pdf.extend(f'{number} 0 obj\n'.encode() + obj + b'\nendobj\n')
xref = len(pdf)
pdf.extend(f'xref\n0 {len(offsets)}\n0000000000 65535 f \n'.encode())
for offset in offsets[1:]:
    pdf.extend(f'{offset:010d} 00000 n \n'.encode())
pdf.extend(f'trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode())
(root / 'mixed-text-photo.pdf').write_bytes(pdf)
