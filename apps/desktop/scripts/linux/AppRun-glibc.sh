#!/bin/sh
# Vixi AI AppImage entry point (put in by appimage-glibc-guard.sh): the app and its bundled libraries are built on Ubuntu 24.04,
# so on an older glibc the loader fails with raw "GLIBC_2.39 not found" errors. Check first and say what is needed instead.
# The original AppRun (linuxdeploy's) sits next to this file as AppRun.vixi-real and is exec'd unchanged.
need_major=2 need_minor=39
msg="Vixi AI needs glibc 2.39+ (Ubuntu 24.04 / Debian 13 or newer)"
v=$(getconf GNU_LIBC_VERSION 2>/dev/null) || v=
v=${v#glibc }
case "$v" in
  [0-9]*.[0-9]*)
    major=${v%%.*}; minor=${v#*.}; minor=${minor%%[!0-9]*}; major=${major%%[!0-9]*}
    if [ "${major:-0}" -lt "$need_major" ] || { [ "${major:-0}" -eq "$need_major" ] && [ "${minor:-0}" -lt "$need_minor" ]; }; then
      echo "$msg; this system has glibc $v." >&2
      # Started from a file manager (no terminal): show it in a dialog too, when one of these is installed.
      if [ ! -t 2 ]; then
        if command -v zenity >/dev/null 2>&1; then zenity --error --title "Vixi AI" --text "$msg; this system has glibc $v." >/dev/null 2>&1
        elif command -v kdialog >/dev/null 2>&1; then kdialog --title "Vixi AI" --error "$msg; this system has glibc $v." >/dev/null 2>&1
        fi
      fi
      exit 1
    fi ;;
esac
# Not glibc (or getconf missing): no check possible, start as before.
here=$(dirname "$(readlink -f "$0")")
exec "$here/AppRun.vixi-real" "$@"
