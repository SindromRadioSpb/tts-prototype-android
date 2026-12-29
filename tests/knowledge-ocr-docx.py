"""Image-only OOXML regression, no model files or user data required."""
from io import BytesIO
from pathlib import Path
import sys
from zipfile import ZipFile

import fitz

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"tools"/"knowledge-local"))
from docx_scans import ImageDocument, scan_pages


def sample(target="media/scan.png",extra=""):
    data = BytesIO()
    with fitz.open() as pdf:
        page = pdf.new_page(width=320,height=240)
        page.insert_text((30,80),"test page",fontsize=30)
        png = page.get_pixmap().tobytes("png")
    with ZipFile(data,"w") as archive:
        pic = '<w:drawing><wp:inline><a:blip r:embed="rId1"/></wp:inline></w:drawing>'
        archive.writestr("word/document.xml",
             '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
             'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
             'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
             'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'
             f'<w:body><w:p/>{extra}<w:p><w:r>{pic}</w:r></w:p><w:p>{pic}{pic}</w:p></w:body></w:document>')
        archive.writestr("word/_rels/document.xml.rels",
             '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
             '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" '
             f'Target="{target}"/></Relationships>')
        archive.writestr("word/media/scan.png",png)
        archive.writestr("word/media/unreferenced.png",png)
    return data.getvalue()


def reject(fn):
    try:
        fn()
    except ValueError:
        return
    raise AssertionError("unexpected acceptance")


if __name__ == "__main__":
    data = sample()
    assert [row[1] for row in scan_pages(data)] == ["docx:2","docx:3:1","docx:3:2"]
    doc = ImageDocument(data)
    try:
        assert doc.pixels(0,"docx:2").startswith(b"P5")
        reject(lambda:doc.pixels(0,"docx:1"))
    finally:
        doc.close()
    for unsafe in ("https://invalid.example/external.png","media/../scan.png","../scan.png"):
        reject(lambda:scan_pages(sample(target=unsafe)))
    reject(lambda:scan_pages(sample(extra="<w:p><w:t>Text</w:t></w:p>")))
    print("DOCX embedded images only: paragraph positions, de-referencing, raster, blocked external targets OK")
