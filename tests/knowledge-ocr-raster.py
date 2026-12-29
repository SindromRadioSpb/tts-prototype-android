"""Offline acceptance of two raster-only Hebrew PDF pages. Requires user-selected models."""
import argparse
import asyncio
import io
import json
from pathlib import Path
import re
import sys

import fitz
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"tools"/"knowledge-local"))
from ocr import Engine, grade, raster

MARKERS = [("ספרייה מקומית", "472815"), ("תעשיית הנייר", "936254")]


def make_sample(font_path):
    font = ImageFont.truetype(font_path, 110, layout_engine=ImageFont.Layout.BASIC)
    with fitz.open() as output:
        for words, number in MARKERS:
            image = Image.new("L", (1800, 1050), color=255)
            draw = ImageDraw.Draw(image)
            for y, text in [(150, words[::-1]), (350, number), (550, "מחקר איכות המוצר בישראל"[::-1])]:
                draw.text((900,y),text,font=font,fill=0,anchor="ma")
            data = io.BytesIO()
            image.save(data,format="PNG")
            page = output.new_page(width=648, height=378)
            page.insert_image(page.rect,stream=data.getvalue())
        return output.tobytes()


async def run(args):
    sample = make_sample(args.font)
    with fitz.open(stream=sample, filetype="pdf") as doc:
        assert len(doc) == 2 and all(not p.get_text().strip() for p in doc)
    missing = Engine(Path(args.models) / "absent", args.languages)
    try:
        await missing.start()
        raise AssertionError("missing model unexpectedly accepted")
    except json.JSONDecodeError:
        pass
    finally:
        await missing.close()
    worker = Engine(args.models,args.languages)
    try:
        await worker.start()
        for n,(words, number) in enumerate(MARKERS):
            with fitz.open(stream=sample, filetype="pdf") as reopened:
                page = reopened.load_page(n)
                assert page.number + 1 == n + 1
                pixels = raster(reopened,n)
            text, confidence = await worker.read(pixels)
            normalized = re.sub("[\u200e\u200f\u202a-\u202e\u2066-\u2069]","",text)
            print(json.dumps(dict(physical=n+1,empty_layer=True,missing_model_rejected=True,
                                  quality=confidence,grade=grade(text,confidence),words=words in normalized,
                                  digits=number in normalized,synthetic_output=normalized)))
            assert grade(text,confidence) == "ok"
            assert words in normalized and number in normalized
            assert MARKERS[1-n][1] not in normalized
    finally:
        await worker.close()
    if args.output:
        with open(args.output,"xb") as f:
            f.write(sample)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--models",required=True)
    parser.add_argument("--font",default="arial.ttf")
    parser.add_argument("--languages",default="heb_rivok")
    parser.add_argument("--output")
    asyncio.run(run(parser.parse_args()))
