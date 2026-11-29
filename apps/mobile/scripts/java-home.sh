# Sourced by the Android build scripts: JAVA_HOME for Gradle 8.14, which runs on JDK 17-24 (we use 21; it cannot run on JDK 27).
# Order: $JAVA_HOME if set and a JDK 17-24, then `/usr/libexec/java_home -v 21` (any vendor), then Homebrew openjdk@21.
# Fails with how to install one. A $JAVA_HOME of another major (e.g. Homebrew's default openjdk 27) is reported and replaced.
__vixi_jdk_major() {  # major version of the JDK at $1 from its release file ("21.0.5" -> 21, "1.8.0_x" -> 8); empty if not a JDK
  [ -x "$1/bin/java" ] || return 0
  local v
  v="$(sed -n 's/^JAVA_VERSION="\([^"]*\)".*/\1/p' "$1/release" 2>/dev/null | head -n 1)"
  case "$v" in 1.*) v="${v#1.}" ;; esac
  printf '%s' "${v%%[!0-9]*}"
}
if [ -n "${JAVA_HOME:-}" ]; then
  __vixi_m="$(__vixi_jdk_major "$JAVA_HOME")"
  if [ -z "$__vixi_m" ] || [ "$__vixi_m" -lt 17 ] || [ "$__vixi_m" -gt 24 ]; then
    echo "JAVA_HOME='$JAVA_HOME' is not a JDK 17-24 (major '${__vixi_m:-?}'); Gradle 8.14 needs one, looking for JDK 21." >&2
    JAVA_HOME=""
  fi
fi
if [ -z "${JAVA_HOME:-}" ]; then
  JAVA_HOME="$(/usr/libexec/java_home -v 21 2>/dev/null || true)"
  if [ -z "$JAVA_HOME" ] || [ "$(__vixi_jdk_major "$JAVA_HOME")" != 21 ]; then
    JAVA_HOME=""
    for p in "$(brew --prefix openjdk@21 2>/dev/null || true)" /opt/homebrew/opt/openjdk@21 /usr/local/opt/openjdk@21; do
      if [ -n "$p" ] && [ "$(__vixi_jdk_major "$p/libexec/openjdk.jdk/Contents/Home")" = 21 ]; then JAVA_HOME="$p/libexec/openjdk.jdk/Contents/Home"; break; fi
    done
  fi
fi
unset __vixi_m
unset -f __vixi_jdk_major
if [ -z "${JAVA_HOME:-}" ] || [ ! -x "$JAVA_HOME/bin/java" ]; then
  echo "no JDK 21 found (/usr/libexec/java_home -v 21 and Homebrew openjdk@21 found none)." >&2
  echo "Install one: brew install openjdk@21  (or any JDK 21), or set JAVA_HOME to a JDK 17-24 home." >&2
  exit 1
fi
export JAVA_HOME
