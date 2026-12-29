#!/bin/bash
# Writes custom-shader.png, custom-shader.json and shader-offscreen.json, which CustomShaderPassTests compares, with the code of Ghostty itself:
#   engine-shaders.sh <ghostty> <empty work folder>
# It needs the Zig version that Ghostty pins. The Ghostty folder is only read.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=$2/ghostty
mkdir "$work"
cp -cRp "$1/." "$work"
cd "$work"
mkdir yen-out
cp "$here"/shader-*.glsl yen-out/
/usr/bin/python3 -I - "$here/engine-shaders.zig" <<'PATCH'
import re, sys

path = "src/renderer/generic.zig"
text = open(path).read()
start = re.search(r"\.custom_shader_uniforms = (\.\{\n.*?\n                \}),\n", text, re.S)[1]
open(path, "w").write(text + open(sys.argv[1]).read().replace("START_VALUES", start))

# The test opens no window, so an empty library of the app's own shaders is enough, without the Metal toolchain.
path = "src/build/MetallibStep.zig"
text = open(path).read()
for tool in ("metal", "metallib"):
    command = f'"/usr/bin/xcrun", "-sdk", sdk, "{tool}", "-o"'
    assert text.count(command) == 1
    text = text.replace(command, r'"/bin/sh", "-c", ": > \"$0\""')
open(path, "w").write(text.replace("    const run_ir =", "    _ = sdk;\n    const run_ir =", 1))
PATCH
zig build test -Dtest-filter="yen shader"
cp yen-out/shader-offscreen.json "$here/"
swift "$here/engine-shaders.swift" yen-out "$here"
