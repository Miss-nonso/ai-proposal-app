#!/usr/bin/env bash
# Makes a text file just over 10 MB (the upload limit). It isn't kept in git because of its size.
# Run from this folder:  bash make-oversized-file.sh
set -euo pipefail
out="03-bad-formats-and-broken-files/03o-over-10-mb.txt"
{ echo "Oversized notes - Granite Peak Builders (invented client). Budget \$9,000."; yes "Filler line to make this file larger than the 10 MB upload limit." | head -c 10600000; } > "$out"
echo "Wrote $out ($(du -h "$out" | cut -f1))"
