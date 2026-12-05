#!/usr/bin/env python3
"""Fail the relay build when a seeder imports a devDependency the image omits.

The relay image installs production dependencies only (npm ci --omit=dev) plus
the short SEEDER_DEV_DEPS list in containers/Containerfile.ubi10-relay. A seeder
that imports any other devDependency crashes on its first import
(ERR_MODULE_NOT_FOUND), and its panel stays empty with nothing obvious in the
UI. On 2026-12-05 that was sax (Sanctions), tsx (five-factor scorecard) and
pdfjs-dist (75 food-price, regional-energy and border seeders, via shared
helpers). This follows each seed-*.mjs through its relative imports in scripts/
and shared/ and names any seeder that needs a package not on the list.

Usage: check-seeder-dev-deps.py <upstream checkout> <Containerfile.ubi10-relay>
"""
import json, os, re, sys

root = sys.argv[1]
containerfile = sys.argv[2]
m = re.search(r'^ARG SEEDER_DEV_DEPS="([^"]*)"', open(containerfile).read(), re.M)
allowed = set(m.group(1).split()) if m else set()
pkg = json.load(open(os.path.join(root, 'package.json')))
deps, dev = set(pkg.get('dependencies') or {}), set(pkg.get('devDependencies') or {})
spec_re = re.compile(r"""(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)['"]([^'"]+)['"]""")
exts = ('', '.mjs', '.cjs', '.js', '/index.mjs', '/index.js')

def resolve(base, spec):
    p = os.path.normpath(os.path.join(os.path.dirname(base), spec))
    for e in exts:
        if os.path.isfile(p + e):
            return p + e
    return None

def pkg_name(spec):
    parts = spec.split('/')
    return '/'.join(parts[:2]) if spec.startswith('@') else parts[0]

problems = {}
scripts = os.path.join(root, 'scripts')
for seeder in sorted(f for f in os.listdir(scripts) if f.startswith('seed-') and f.endswith('.mjs')):
    seen, stack = set(), [os.path.join(scripts, seeder)]
    while stack:
        f = stack.pop()
        if f in seen:
            continue
        seen.add(f)
        try:
            text = open(f, errors='ignore').read()
        except OSError:
            continue
        for spec in spec_re.findall(text):
            if spec.startswith('.'):
                r = resolve(f, spec)
                if r and (r.startswith(scripts) or r.startswith(os.path.join(root, 'shared'))):
                    stack.append(r)
            elif not spec.startswith('node:'):
                n = pkg_name(spec)
                if n in dev and n not in deps and n not in allowed:
                    problems.setdefault(n, set()).add(seeder)

for n, seeders in sorted(problems.items()):
    print(f"::error::{', '.join(sorted(seeders))} import(s) '{n}', a devDependency the relay image "
          f"omits (npm ci --omit=dev). Add it to SEEDER_DEV_DEPS in containers/Containerfile.ubi10-relay.")
print(f"seeder dev-dependency check: {len(problems)} problem(s); allowed list: {' '.join(sorted(allowed)) or '(none)'}")
sys.exit(1 if problems else 0)
