# shellcheck shell=sh
# Coding toolchain environment (docs/CODING.md "Toolchain"). Sourced, never run: by the gateway's s6 run script, so
# the terminal tool and execute_code inherit it, and (linked by 010-vixi as /etc/profile.d/vixi-devtools.sh) by login
# shells, because Debian's /etc/profile resets PATH and the terminal's login snapshot would otherwise put these last.
# /opt/devtools = read-only toolchain volume (rg, fd, gh, uv, ctags, zig as cc/c++, make, pnpm, yarn); node/npm come
# from /opt/browser. Every writable prefix lives in the user's volume.
_vh=/opt/data
# vixi-userpy: python/python3/pip = the system Python, so `pip install x` then `python3 -c "import x"` agree (the
# gateway venv, also on the image PATH, has no pip; the gateway itself runs by absolute path).
case ":$PATH:" in
    *":/opt/devtools/bin:"*) ;;
    *) PATH="/usr/local/lib/vixi-userpy:$_vh/.local/bin:$_vh/.local/npm/bin:$_vh/.local/share/pnpm:/opt/devtools/bin:$PATH" ;;
esac
# node/npm (browser volume) after the system dirs when a login profile dropped them (the image PATH has them).
case ":$PATH:" in *":/opt/browser/node/bin:"*) ;; *) PATH="$PATH:/opt/browser/npm/bin:/opt/browser/node/bin" ;; esac
export PATH
export NPM_CONFIG_PREFIX="$_vh/.local/npm" NPM_CONFIG_CACHE="$_vh/.cache/npm" NPM_CONFIG_UPDATE_NOTIFIER=false
export PNPM_HOME="$_vh/.local/share/pnpm" COREPACK_HOME="$_vh/.cache/node/corepack" COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# The system python's site-packages is root-owned, so plain `pip install` falls back to --user (PYTHONUSERBASE);
# PIP_USER=1 would break pip inside venvs.
export PIP_BREAK_SYSTEM_PACKAGES=1 PYTHONUSERBASE="$_vh/.local" PIP_DISABLE_PIP_VERSION_CHECK=1
export UV_CACHE_DIR="$_vh/.cache/uv" UV_PYTHON_INSTALL_DIR="$_vh/.local/share/uv/python" \
       UV_TOOL_DIR="$_vh/.local/share/uv/tools" UV_TOOL_BIN_DIR="$_vh/.local/bin"
export CC=cc CXX=c++ AR=ar ZIG_GLOBAL_CACHE_DIR="$_vh/.cache/zig"
export GH_CONFIG_DIR="$_vh/.config/gh"
unset _vh
