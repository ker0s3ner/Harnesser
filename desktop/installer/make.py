# Composes the installer art from the drawings in this folder (see CREDITS.md). Run: python3 make.py
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFont, ImageOps

HERE = Path(__file__).parent
ICON = HERE.parent / "app-icon.png"
CROP = {"church": (.25, .08, .94, .95), "mountains": (.11, .10, .945, .87), "horse": (.015, .035, .975, .97), "valley": (.02, .03, .975, .965)}

def mono(px):
    for name in ("/System/Library/Fonts/SFNSMono.ttf", "/System/Library/Fonts/Menlo.ttc", "DejaVuSansMono.ttf"):
        try: return ImageFont.truetype(name, px)
        except OSError: pass
    return ImageFont.load_default(px)

def drawing(name, width):
    im = Image.open(HERE / f"{name}.jpg").convert("RGB")
    l, t, r, b = CROP[name]
    im = im.crop((int(l * im.width), int(t * im.height), int(r * im.width), int(b * im.height)))
    im = im.resize((width, round(width * im.height / im.width)), Image.LANCZOS)
    if name == "church":  # pencil on cream paper: lift the paper to white, keep the lines
        return ImageOps.grayscale(im).point(lambda v: 255 if v > 205 else max(0, int((v - 90) * 255 / 115))).convert("RGB")
    im = ImageOps.autocontrast(im, cutoff=1)
    return ImageEnhance.Brightness(ImageEnhance.Color(im).enhance(1.1)).enhance(1.12)

def taped(canvas, name, centre, width, angle):
    """A drawing stuck on the page with a strip of tape."""
    art = drawing(name, width)
    edge = 10
    card = Image.new("RGBA", (art.width + 2 * edge, art.height + 2 * edge), (255, 255, 255, 255))
    card.paste(art, (edge, edge))
    ImageDraw.Draw(card).rectangle([0, 0, card.width - 1, card.height - 1], outline=(226, 224, 218, 255), width=2)
    sheet = Image.new("RGBA", (card.width + 60, card.height + 60))
    sheet.paste(card, (30, 30))
    tape = Image.new("RGBA", sheet.size)
    ImageDraw.Draw(tape).rectangle([sheet.width // 2 - 38, 16, sheet.width // 2 + 38, 48], fill=(232, 214, 160, 170))
    sheet = Image.alpha_composite(sheet, tape).rotate(angle, Image.BICUBIC, expand=True)
    canvas.alpha_composite(sheet, (centre[0] - sheet.width // 2, centre[1] - sheet.height // 2))

def critter(draw, x, y, px):
    """Our fox buddy, running from the app to the Applications folder."""
    rows = ["..........#.#", "..........###", "#........##o#", "##..########+", ".###########.", "..#########..", "..#.#..#..#..", ".#..#...#..#."]
    colour = {"#": (217, 119, 87), "o": (30, 28, 34), "+": (242, 196, 180)}
    for j, row in enumerate(rows):
        for i, c in enumerate(row):
            if c in colour:
                draw.rectangle([x + i * px, y + j * px, x + (i + 1) * px - 1, y + (j + 1) * px - 1], fill=colour[c])

# ---- macOS disk image window: 660×440 points, drawn at 2×
W, H = 1320, 880
page = Image.new("RGBA", (W, H), "white")
d = ImageDraw.Draw(page)
d.rectangle([330, 130, 660, 460], fill=(250, 249, 245))
for x in (330, 660, 990): d.line([x, 0, x, H], fill=(232, 231, 227), width=2)
for y in (130, 460, 790): d.line([0, y, W, y], fill=(232, 231, 227), width=2)
taped(page, "mountains", (168, 290), 250, 4)
taped(page, "church", (1125, 280), 320, -3)
taped(page, "horse", (240, 640), 340, -4)
taped(page, "valley", (1140, 650), 250, 5)
d = ImageDraw.Draw(page)
critter(d, 615, 405, 7)
small = mono(19)
for text, at in (("HARNESSER", (34, 78)), ("DRAG IT ACROSS", (680, 480)), ("YOUR TOOLS, YOUR SIGN-INS", (680, 72))):
    d.text(at, text, font=small, fill=(150, 148, 142))
page.convert("RGB").save(HERE / "dmg-background.png", dpi=(144, 144))

# ---- Windows installer: sidebar 164×314 and header 150×57 bitmaps
icon = Image.open(ICON).convert("RGBA")
side = Image.new("RGBA", (492, 942), "white")
side.alpha_composite(icon.resize((230, 230), Image.LANCZOS), (131, 40))
taped(side, "mountains", (246, 420), 340, -4)
taped(side, "church", (246, 720), 330, 3)
side.convert("RGB").resize((164, 314), Image.LANCZOS).save(HERE / "nsis-sidebar.bmp")
head = Image.new("RGBA", (450, 171), "white")
taped(head, "mountains", (170, 86), 170, -5)
head.alpha_composite(icon.resize((150, 150), Image.LANCZOS), (290, 10))
head.convert("RGB").resize((150, 57), Image.LANCZOS).save(HERE / "nsis-header.bmp")
