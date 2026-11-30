# DMG Resources

Background art for the `YEN.dmg` installer window.
The frozen window layout and packaging rules are in `_docs/05-infrastructure.md` → DMG; change both in the same commit.

| File | Size | Role |
|------|------|------|
| `background.png` | 600x600 | Finder background, animated PNG |
| `background@2x.png` | 1200x1200 | Still 2x frame |

Both must be opaque RGB (PNG color type 2): with an alpha channel, Finder's `set background picture` silently stores a background color instead of the image.
The art carries no baked label text.
It has a mid-gray pill under each Finder label and one chevron between the `YEN.app` and `Applications` icons.
The pill rectangles match Finder's label boxes at icon size `108` and text size `12`; move them if the layout changes.

`background.png` is an animated PNG (APNG): the chevron pulses, fading and dropping a few pixels on a 1.6 second loop.
Finder plays APNG backgrounds and only reads `background.png`; `background@2x.png` is the bright frame as a still.
Do not use a GIF: its 256-color palette flattens the keyboard shading.
A viewer without APNG support shows the first frame, which is the bright one.
`sips` reports `hasAlpha: yes` for any APNG, so read the PNG header color type instead.

## Regenerating

The source frame is `public/dmg-frame.png`.
The art is drawn at 2x and then downscaled for 1x.

```bash
OUT=yen-terminal/customizations/dmg-resources
TMP=$(mktemp -d)
P="stroke-linecap round stroke-linejoin round"
magick public/dmg-frame.png -resize 1200x1200 \
  -fill '#8e8e8e' -stroke none \
  -draw "roundrectangle 536,604 664,644 20,20" \
  -draw "roundrectangle 514,961 686,1001 20,20" \
  -alpha off "$TMP/base.png"
N=20
for i in $(seq 0 $((N - 1))); do
  # t runs 1 -> 0 -> 1, so frame 0 is the bright frame.
  t=$(awk -v i="$i" -v n="$N" 'BEGIN { print (1 + cos(2 * 3.14159265 * i / n)) / 2 }')
  a=$(awk -v t="$t" 'BEGIN { printf "%.3f", 0.30 + 0.70 * t }')
  dy=$(awk -v t="$t" 'BEGIN { printf "%d", 8 * t }')
  C="$P polyline 572,$((680 + dy)) 600,$((708 + dy)) 628,$((680 + dy))"
  F=$(printf "%s/f%02d" "$TMP" "$i")
  magick "$TMP/base.png" \
    \( -size 1200x1200 xc:none -fill none -strokewidth 7 \
       -stroke "rgba(0,0,0,$(awk -v a="$a" 'BEGIN { print 0.6 * a }'))" \
       -draw "$C" -blur 0x3 -roll +0+3 \) -compose over -composite \
    \( -size 1200x1200 xc:none -fill none -strokewidth 16 \
       -stroke "rgba(157,253,202,$(awk -v a="$a" 'BEGIN { print 0.45 * a * a }'))" \
       -draw "$C" -blur 0x6 \) -compose screen -composite \
    -fill none -strokewidth 7 -stroke "rgba(157,253,202,$a)" -draw "$C" \
    -alpha off "$F@2x.png"
  magick "$F@2x.png" -resize 600x600 -alpha off "$F.png"
done
magick "$TMP/f00@2x.png" -alpha off -strip "$OUT/background@2x.png"
magick -delay 8 -loop 0 "$TMP"/f??.png -alpha off -strip -define png:color-type=2 "apng:$OUT/background.png"
sips -g pixelWidth -g pixelHeight "$OUT/background.png"
sips -g pixelWidth -g pixelHeight -g hasAlpha "$OUT/background@2x.png"
xxd -s 25 -l 1 -p "$OUT/background.png"  # PNG color type: must print 02 (RGB)
grep -c acTL "$OUT/background.png"          # must print 1 (animated)
```

Then run `scripts/manual/14-verify-dmg-layout.sh` against a fresh packaging build.
