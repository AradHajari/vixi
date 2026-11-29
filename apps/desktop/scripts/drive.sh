#!/bin/sh
# Debug-build test driver (no Accessibility needed): drive.sh start | js '<code>' | shot <name> | quit
# `js` runs code in the main web view and prints what it returns (the code may be an expression or `return …` body; async ok).
D=${VIXI_AUTOMATION_DIR:-/tmp/vixi-automation}
APP="$(cd "$(dirname "$0")/.." && pwd)/src-tauri/target/debug/bundle/macos/Vixi AI.app"
case "$1" in
  start) mkdir -p "$D"; VIXI_DEV_SECRETS_FILE="${VIXI_DEV_SECRETS_FILE:-$D/secrets.json}" VIXI_AUTOMATION_DIR="$D" TAVIX_ENV=${TAVIX_ENV:-staging} "$APP/Contents/MacOS/vixi-ai" >"$D/app.out" 2>&1 & echo started;;
  js) rm -f "$D/result.txt"
      printf '(async()=>{try{const __r=await (async()=>{ %s })();window.__TAURI_INTERNALS__.invoke("automation_result",{text:JSON.stringify(__r===undefined?null:__r)})}catch(e){window.__TAURI_INTERNALS__.invoke("automation_result",{text:"ERR "+e})}})()' "$2" > "$D/eval.js"
      i=0; while [ ! -f "$D/result.txt" ] && [ $i -lt 100 ]; do sleep 0.2; i=$((i+1)); done; cat "$D/result.txt" 2>/dev/null; echo;;
  size) printf "%s" "$2" > "$D/resize"; sleep 1.5;;
  trigger) rm -f "$D/result.txt"; printf "%s" "$2" > "$D/trigger"; sleep 2; cat "$D/result.txt" 2>/dev/null; echo;;
  quit) pkill -f "MacOS/vixi-ai";;
esac
