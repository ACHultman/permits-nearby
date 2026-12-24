#!/usr/bin/env bash
# Cuts the base map for the app out of the Protomaps daily build of
# OpenStreetMap: one PMTiles file covering Vancouver, about 7 MB.
#
#   scripts/tiles.sh build/vancouver.pmtiles
#
# It reads only the byte ranges it needs from the planet file (about 40
# requests). For Linux x86_64, which is what the workflows run on. On another
# system, install go-pmtiles yourself and run the last command by hand.
set -euo pipefail

out="${1:?usage: scripts/tiles.sh <output.pmtiles>}"
version="1.31.2"
sha256="3ed7dbf4ec2e6dfe5e25b6f70d1ffc932729f93c86db353bf514dd71010a312f"
# The city, with a margin so the map does not end at the city limit.
bbox="-123.2647,49.1884,-122.9834,49.3262"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

curl -fsSL --retry 3 -o "$work/pmtiles.tar.gz" \
  "https://github.com/protomaps/go-pmtiles/releases/download/v${version}/go-pmtiles_${version}_Linux_x86_64.tar.gz"
echo "${sha256}  $work/pmtiles.tar.gz" | sha256sum --check --quiet
tar -xzf "$work/pmtiles.tar.gz" -C "$work" pmtiles

# The newest daily build. Its name is its date.
build="$(curl -fsSL --retry 3 https://build-metadata.protomaps.dev/builds.json \
  | node -e 'let s="";process.stdin.on("data",(c)=>s+=c).on("end",()=>{const keys=JSON.parse(s).map((b)=>b.key).filter((k)=>/^\d{8}\.pmtiles$/.test(k)).sort();if(keys.length===0)process.exit(1);console.log(keys.at(-1));})')"

mkdir -p "$(dirname "$out")"
"$work/pmtiles" extract "https://build.protomaps.com/${build}" "$out" --bbox="$bbox" --maxzoom=14
"$work/pmtiles" verify "$out"
echo "tiles: ${build} -> ${out} ($(du -h "$out" | cut -f1))"
