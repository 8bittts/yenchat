#!/bin/bash
# Writes key-matrix.deflate, which KeyMatrixTests compares, with the key encoder of Ghostty itself:
#   engine-keys.sh <ghostty> <empty work folder>
# It needs the Zig version that Ghostty pins. The Ghostty folder is only read.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cp -cRp "$1/src" "$2/src"
cp "$here/engine-keys.zig" "$2/src/"
cd "$2"
swiftc -o key-cases "$here/key-cases.swift"
./key-cases > cases.tsv
echo 'pub const artifact = .lib;' > options.zig
: > dcimgui.zig
zig run --dep terminal_options --dep dcimgui -Mroot=src/engine-keys.zig -Mterminal_options=options.zig -Mdcimgui=dcimgui.zig
/usr/bin/python3 -I -c '
import sys, zlib
packer = zlib.compressobj(9, zlib.DEFLATED, -15)
data = open("matrix.tsv", "rb").read()
open(sys.argv[1], "wb").write(packer.compress(data) + packer.flush())
print(data.count(b"\n"), "keys")
' "$here/key-matrix.deflate"
