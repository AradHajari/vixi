#!/bin/sh
# Puts AppRun-glibc.sh in front of an AppImage's AppRun, so the AppImage says "Vixi AI needs glibc 2.39+ ..." on an older
# system instead of raw loader errors (QA #78). Tauri/linuxdeploy have no hook for this, so after `tauri bundle` the image
# is opened up and packed again the way appimagetool does it: the same type-2 runtime (the ELF in front, kept byte for byte)
# followed by a new squashfs with the same compression. Needs squashfs-tools. Running it twice is a no-op.
#   appimage-glibc-guard.sh <AppRun-glibc.sh> <file.AppImage>...
set -eu
[ $# -ge 2 ] || { echo "usage: appimage-glibc-guard.sh <AppRun-glibc.sh> <file.AppImage>..." >&2; exit 2; }
wrapper=$1; shift
[ -f "$wrapper" ] || { echo "no wrapper at $wrapper" >&2; exit 2; }
u() { od -An -t "u$1" -j "$2" -N "$1" "$3" | tr -d ' '; }
# The runtime's .digest_md5 section holds the md5 of the whole image with .digest_md5, .sha256_sig and .sig_key zeroed
# (appimagetool's digest). Repacking changes the squashfs, so it is computed again here, or the embedded digest is stale.
sec() { readelf -SW "$1" | sed 's/\[ */[/' | awk -v n="$2" '$2 == n { print $5, $6 }'; }
md5z() { # md5 of $1 with the three digest/signature sections zeroed (works on a copy at $2)
  cp "$1" "$2"
  for s in .digest_md5 .sha256_sig .sig_key; do
    r=$(sec "$1" "$s"); [ -n "$r" ] || continue
    dd if=/dev/zero of="$2" bs=1 seek=$((0x${r% *})) count=$((0x${r#* })) conv=notrunc 2>/dev/null
  done
  md5sum "$2" | cut -c1-32; rm -f "$2"
}
redigest() {
  r=$(sec "$1" .digest_md5); [ -n "$r" ] || return 0
  [ $((0x${r#* })) = 16 ] || { echo "$1: unexpected .digest_md5 size" >&2; return 1; }
  d=$(md5z "$1" "$1.md5z")
  perl -e 'print pack("H*", $ARGV[0])' "$d" | dd of="$1" bs=1 seek=$((0x${r% *})) conv=notrunc 2>/dev/null
  [ "$(od -An -tx1 -j $((0x${r% *})) -N 16 "$1" | tr -d ' \n')" = "$d" ] || { echo "$1: writing .digest_md5 failed" >&2; return 1; }
}
for img in "$@"; do
  # The squashfs starts where the runtime ELF ends: section header table offset + entries x entry size (64-bit ELF).
  [ "$(od -An -c -N 4 "$img" | tr -d ' ')" = '177ELF' ] || { echo "$img: not an ELF AppImage" >&2; exit 1; }
  off=$(( $(u 8 40 "$img") + $(u 2 58 "$img") * $(u 2 60 "$img") ))
  [ "$(od -An -c -j "$off" -N 4 "$img" | tr -d ' ')" = hsqs ] || { echo "$img: no squashfs at offset $off" >&2; exit 1; }
  work=$(mktemp -d)
  unsquashfs -q -n -o "$off" -d "$work/root" "$img" >/dev/null
  if [ -e "$work/root/AppRun.vixi-real" ] || [ -L "$work/root/AppRun.vixi-real" ]; then echo "$img: already guarded"; rm -rf "$work"; continue; fi
  [ -e "$work/root/AppRun" ] || [ -L "$work/root/AppRun" ] || { echo "$img: no AppRun inside" >&2; rm -rf "$work"; exit 1; }
  comp=$(unsquashfs -s -o "$off" "$img" | sed -n 's/^Compression //p' | head -1)
  mv "$work/root/AppRun" "$work/root/AppRun.vixi-real"
  cp "$wrapper" "$work/root/AppRun"; chmod 0755 "$work/root/AppRun"
  mksquashfs "$work/root" "$work/fs" -root-owned -noappend -no-progress -quiet -comp "${comp:-gzip}" >/dev/null
  head -c "$off" "$img" > "$work/new"; cat "$work/fs" >> "$work/new"; chmod 0755 "$work/new"
  unsquashfs -l -o "$off" "$work/new" | grep -q 'AppRun.vixi-real$' || { echo "$img: repacked image is missing AppRun.vixi-real" >&2; rm -rf "$work"; exit 1; }
  redigest "$work/new" || { rm -rf "$work"; exit 1; }
  mv "$work/new" "$img"; rm -rf "$work"
  echo "$img: glibc guard added (squashfs $comp at $off)"
done
