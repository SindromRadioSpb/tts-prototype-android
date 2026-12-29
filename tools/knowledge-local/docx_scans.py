"""Image-only Word documents. Index only embedded inline image relationships.

No page numbers are inferred for reflowable OOXML. Paragraphs follow the same
one-based w:p count as the text extractor. If a paragraph has several embedded
pictures the last locator component is their one-based drawing ordinal.
"""
from io import BytesIO
from math import sqrt
import re
from xml.etree import ElementTree as ET
from zipfile import ZipFile, ZIP_STORED, ZIP_DEFLATED

import fitz

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
WP = "{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
REL = "{http://schemas.openxmlformats.org/package/2006/relationships}Relationship"
MIB = 1024 * 1024


def read_part(archive, name, limit):
    info = archive.getinfo(name)
    if info.file_size > limit or info.flag_bits & 1 or info.compress_type not in (ZIP_STORED,ZIP_DEFLATED):
        raise ValueError("docx-part")
    with archive.open(info) as part:
        data = part.read(limit + 1)
    if not data or len(data) != info.file_size:
        raise ValueError("docx-length")
    return data


def xml(archive,name):
    data = read_part(archive,name,8*MIB).decode("utf-8-sig")
    if "<!DOCTYPE" in data or "<!ENTITY" in data:
        raise ValueError("docx-xml")
    return ET.fromstring(data)


def references(archive):
    parts = archive.namelist()
    if len(parts) > 20000 or len(set(parts)) != len(parts):
        raise ValueError("docx-archive")
    main = xml(archive,"word/document.xml")
    if main.tag != W+"document" or any((item.text or "").strip() for item in main.iter(W+"t")):
        raise ValueError("not-image-only")
    links = {}
    for rel in xml(archive,"word/_rels/document.xml.rels").iter(REL):
        if rel.get("Type") != R+"/image":
            continue
        key, target = rel.get("Id"), rel.get("Target","")
        if not key or key in links or rel.get("TargetMode","Internal") != "Internal":
            raise ValueError("docx-relationship")
        if not re.fullmatch(r"media/[^/:\\?#]+\.(?:jpe?g|png)",target,re.I):
            raise ValueError("docx-target")
        links[key] = "word/" + target
    images = []
    for paragraph,p in enumerate(main.iter(W+"p"),1):
        refs = [el.get("{"+R+"}embed") for drawing in p.iter(WP+"inline") for el in drawing.iter(A+"blip")]
        for ordinal,key in enumerate(refs,1):
            if key not in links or links[key] not in archive.NameToInfo or len(images) >= 10000:
                raise ValueError("docx-drawing")
            anchor = f"docx:{paragraph}" + (f":{ordinal}" if len(refs)>1 else "")
            images.append((anchor,links[key]))
    if not images:
        raise ValueError("no-drawings")
    return images


def scan_pages(data):
    with ZipFile(BytesIO(data)) as archive:
        images = references(archive)
    return [(i,anchor,None,"",1,None) for i,(anchor,_) in enumerate(images)]


class ImageDocument:
    def __init__(self,data):
        self.archive = ZipFile(BytesIO(data))
        self.images = references(self.archive)

    def __len__(self):
        return len(self.images)

    def close(self):
        self.archive.close()

    def pixels(self,n,anchor):
        locator,name = self.images[n]
        if locator != anchor:
            raise ValueError("docx-locator")
        data = read_part(self.archive,name,32*MIB)
        kind = "png" if name.lower().endswith(".png") else "jpeg"
        if not data.startswith(b"\x89PNG\r\n\x1a\n" if kind == "png" else b"\xff\xd8\xff"):
            raise ValueError("docx-image")
        with fitz.open(stream=data,filetype=kind) as image:
            page = image[0]
            info = page.get_image_info()[0]
            width,height = info["width"],info["height"]
            if not 0 < width * height <= 32_000_000:
                raise ValueError("docx-dimensions")
            scale = min(1,4096/max(width,height),sqrt(6_000_000/(width*height)))
            sx,sy = width * scale / page.rect.width,height * scale / page.rect.height
            pix = page.get_pixmap(matrix=fitz.Matrix(sx,sy),colorspace=fitz.csGRAY,alpha=False,annots=False)
            raw = pix.samples
            return None if not raw or raw.count(raw[0]) == len(raw) else pix.tobytes("pnm")
