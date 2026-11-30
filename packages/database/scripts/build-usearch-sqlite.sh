#!/bin/sh
# Builds usearch's SQLite extension (distance_cosine_f16 and friends) from pinned, checksummed
# sources. The release binaries link libsqlite3.so although they use no symbol from it, so they do
# not load into node:sqlite without that library on the loader path; built here, the extension
# takes every SQLite function from the host through sqlite3_api_routines.
#
#   build-usearch-sqlite.sh <output .so>
set -eu

out="$1"
usearch=a985f77553d2d58d5ef1516eafaae81480bb3c30
usearch_sha256=dcdc0b69fbb6660aeea7e8f89ab354805f59d52d4ee1beebe70a339699cb8601
stringzilla=30d3e2129654d8269b3f66726414f9694c834e25
stringzilla_sha256=d70fb6f4959945e9f791f623de6d6c49dada53431e2987a7a8449cd71b77ff3e
sqlite=sqlite-amalgamation-3500100
sqlite_sha256=41716b44ac8777188c4c3f1f370f01c9cb9e3b6428eb5c981d086c35de2d9d3f

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

fetch() {
  curl -fsSL -o "$work/$1" "$2"
  echo "$3  $work/$1" | sha256sum -c - >/dev/null
}

fetch usearch.tar.gz "https://github.com/unum-cloud/usearch/archive/$usearch.tar.gz" "$usearch_sha256"
fetch stringzilla.tar.gz "https://github.com/ashvardanian/StringZilla/archive/$stringzilla.tar.gz" "$stringzilla_sha256"
fetch sqlite.zip "https://sqlite.org/2025/$sqlite.zip" "$sqlite_sha256"

tar -xzf "$work/usearch.tar.gz" -C "$work"
tar -xzf "$work/stringzilla.tar.gz" -C "$work"
unzip -q "$work/sqlite.zip" "$sqlite/sqlite3.h" "$sqlite/sqlite3ext.h" -d "$work"
src="$work/USearch-$usearch"
rmdir "$src/stringzilla" 2>/dev/null || true
mv "$work/StringZilla-$stringzilla" "$src/stringzilla"

mkdir -p "$(dirname "$out")"
g++ -std=c++17 -O3 -shared -fPIC -Wno-vla -Wno-unused-function -Wno-cast-function-type \
  -I "$src/include" -I "$src/stringzilla/include" -I "$work/$sqlite" \
  -o "$out" "$src/sqlite/lib.cpp"
