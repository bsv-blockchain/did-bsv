#!/bin/sh
# Collects the Markdown that MkDocs publishes as the GitHub Pages site into
# .site-src, keeping each file at the path its relative links expect. The
# repository's own layout stays the single source; nothing is edited here.
set -eu
cd "$(dirname "$0")/.."
rm -rf .site-src
mkdir -p .site-src/spec .site-src/docs .site-src/vectors
cp README.md .site-src/
cp CONTRIBUTING.md SECURITY.md CHANGELOG.md LICENSE .site-src/
cp spec/did-bsv.md .site-src/spec/
cp docs/*.md .site-src/docs/
cp vectors/README.md vectors/*.json .site-src/vectors/
