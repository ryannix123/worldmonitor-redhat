#!/usr/bin/env python3
"""Fail early when upstream's image ships a file our dashboard image doesn't.

Usage: check-runtime-copies.py UPSTREAM_DOCKERFILE OUR_CONTAINERFILE

Upstream's Dockerfile copies the API server and the files it loads from its
builder stage (`COPY --from=builder ... /app/<path> ...`). Ours does the same
from /build. When upstream adds a file the server needs, it adds a COPY line;
if ours doesn't follow, the image builds fine and the sidecar dies at startup
with MODULE_NOT_FOUND (rss-host-headers.cjs, 2026-12-30), or later, if the file
is only loaded on first use.

A source counts as covered when our Containerfile copies the same path or a
directory that contains it (we copy all of api/, shared/ and data/).
"""
import re
import sys

COPY_RE = re.compile(r"^\s*COPY\s+--from=builder\s+(?:--\S+\s+)*(\S+)\s+\S+", re.M)


def sources(text: str, root: str) -> list:
    text = text.replace("\\\n", " ")
    out = []
    for src in COPY_RE.findall(text):
        if src.startswith(root + "/"):
            src = src[len(root) + 1:]
        out.append(src.rstrip("/"))
    return out


def missing(upstream: list, ours: list) -> list:
    return [
        s for s in upstream
        if not any(s == o or s.startswith(o + "/") for o in ours)
    ]


def main() -> int:
    if len(sys.argv) != 3:
        print(__doc__.strip().splitlines()[2], file=sys.stderr)
        return 2
    up = sources(open(sys.argv[1]).read(), "/app")
    ours = sources(open(sys.argv[2]).read(), "/build")
    if not up:
        print("::warning::no COPY --from=builder lines found in upstream's Dockerfile; check skipped")
        return 0
    gaps = missing(up, ours)
    for g in gaps:
        print(f"::error::upstream's image ships {g} from its builder stage but "
              f"containers/Containerfile.ubi10 doesn't copy it. Add: "
              f"COPY --from=builder /build/{g} ./{g}")
    if not gaps:
        print(f"[runtime-copies] all {len(up)} runtime files upstream's image ships are covered")
    return 1 if gaps else 0


if __name__ == "__main__":
    sys.exit(main())
