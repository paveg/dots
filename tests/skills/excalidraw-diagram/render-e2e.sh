#!/usr/bin/env bash
# End-to-end check of the excalidraw-diagram renderer; needs Chrome and a built renderer.
set -uo pipefail
cd "$(dirname "$0")" || exit 1
RENDER="${EXCALIDRAW_RENDER:-$(cd ../../.. && pwd)/home/dot_claude/skills/excalidraw-diagram/renderer/render.mjs}"

workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT

fail=0
check() {
  if [[ $2 != "$3" ]]; then
    fail=1
    echo "FAIL: $1 (expected: $2, actual: $3)" >&2
  fi
}

stdout=$(node "$RENDER" fixtures/minimal.excalidraw --output "$workdir/minimal.png" 2>"$workdir/minimal.err")
check "minimal fixture exits 0" 0 $?
check "minimal fixture prints the PNG path" "$workdir/minimal.png" "$stdout"
check "minimal fixture writes a PNG" "89504e47" "$(head -c 4 "$workdir/minimal.png" | od -An -tx1 | tr -d ' \n')"

node "$RENDER" fixtures/outbound-request.excalidraw --output "$workdir/outbound.png" >/dev/null 2>"$workdir/outbound.err"
check "outbound request exits 1" 1 $?
check "outbound request is reported" 1 "$(grep -c 'https://example.invalid/pixel.png' "$workdir/outbound.err")"
check "outbound request writes nothing" "no" "$([[ -e $workdir/outbound.png ]] && echo yes || echo no)"

node "$RENDER" fixtures/minimal.excalidraw --output "$workdir/missing-dir/x.png" >/dev/null 2>"$workdir/write.err"
check "unwritable output exits 1" 1 $?
check "unwritable output is reported without a stack trace" "1:0" "$(grep -c 'could not write output' "$workdir/write.err"):$(grep -c 'node:internal' "$workdir/write.err")"

node "$RENDER" fixtures/minimal.excalidraw --output "$workdir/kept.png" --svg "$workdir/missing-dir/x.svg" >/dev/null 2>&1
check "unwritable SVG exits 1" 1 $?
check "unwritable SVG leaves no PNG behind" "no" "$([[ -e $workdir/kept.png ]] && echo yes || echo no)"

png_width() { od -An -tu1 -j16 -N4 "$1" | awk 'NF { print $1 * 16777216 + $2 * 65536 + $3 * 256 + $4 }'; }
png_color_type() { od -An -tu1 -j25 -N1 "$1" | tr -d ' '; }

node "$RENDER" fixtures/minimal.excalidraw --output "$workdir/sized.png" --png-width 640 --svg "$workdir/sized.svg" >/dev/null 2>&1
check "--png-width sets the PNG width exactly" 640 "$(png_width "$workdir/sized.png")"
check "the SVG keeps its own size" "no" "$(grep -q 'width="640"' "$workdir/sized.svg" && echo yes || echo no)"
check "the default export paints a background" 1 "$(grep -c '<rect x="0" y="0"' "$workdir/sized.svg")"

node "$RENDER" fixtures/minimal.excalidraw --output "$workdir/clear.png" --svg "$workdir/clear.svg" --transparent >/dev/null 2>&1
check "--transparent leaves the SVG without a background" 0 "$(grep -c '<rect x="0" y="0"' "$workdir/clear.svg")"
check "--transparent writes an RGBA PNG" 6 "$(png_color_type "$workdir/clear.png")"

stdout=$(node "$RENDER" fixtures/overflow.excalidraw --output "$workdir/overflow.png" 2>"$workdir/overflow.err")
check "overflowing text still renders" 0 $?
check "overflowing text still prints the PNG path" "$workdir/overflow.png" "$stdout"
check "overflowing CJK text is measured with the real font" 1 "$(grep -c 'narrow_label: needs [0-9]*px across but narrow_box leaves 150px' "$workdir/overflow.err")"

if ((fail == 0)); then
  echo "✓ excalidraw render checks passed"
fi
exit "$fail"
