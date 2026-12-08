import os, struct, sys

# Packs PNG icons from an iconset directory into a standard Windows multi-resolution .ico file
iconset = sys.argv[1]
out_ico = sys.argv[2]
out_png = sys.argv[3]

candidates = [
    (16, "icon_16x16.png"),
    (32, "icon_16x16@2x.png"),
    (64, "icon_32x32@2x.png"),
    (128, "icon_128x128.png"),
    (256, "icon_128x128@2x.png"),
]

frames = []
for size, fname in candidates:
    p = os.path.join(iconset, fname)
    if os.path.exists(p):
        with open(p, "rb") as f:
            frames.append((size, f.read()))

if not frames:
    raise RuntimeError("No PNG icons found in " + iconset)

os.makedirs(os.path.dirname(out_ico), exist_ok=True)

# Copy 512px PNG for window/tray icon
big_png = os.path.join(iconset, "icon_256x256@2x.png")
if not os.path.exists(big_png):
    big_png = os.path.join(iconset, "icon_128x128@2x.png")
with open(big_png, "rb") as src, open(out_png, "wb") as dst:
    dst.write(src.read())

# Write ICO header + ICONDIRENTRY table + raw PNG payloads
header = struct.pack("<HHH", 0, 1, len(frames))
offset = 6 + 16 * len(frames)
entries = bytearray()
payloads = bytearray()

for size, data in frames:
    w_byte = 0 if size >= 256 else size
    h_byte = 0 if size >= 256 else size
    entries += struct.pack("<BBBBHHII", w_byte, h_byte, 0, 0, 1, 32, len(data), offset)
    payloads += data
    offset += len(data)

with open(out_ico, "wb") as f:
    f.write(header)
    f.write(entries)
    f.write(payloads)

print(f"Generated Windows icon: {out_ico} ({len(frames)} sizes) & {out_png}")
