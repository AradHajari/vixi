/**
 * Inlined in <head> so download buttons name the visitor's system before first paint
 * (`html[data-os]`: mac, windows, linux, android or ios). Android user agents also say "Linux", and
 * iPads say "Mac", so only the touch screen tells an iPad apart.
 */
export const DOWNLOAD_OS_SCRIPT = `(()=>{const u=navigator.userAgent;const o=/Android/i.test(u)?"android":/iPhone|iPad|iPod/i.test(u)?"ios":/Win/i.test(u)?"windows":/Mac/i.test(u)?(navigator.maxTouchPoints>1?"ios":"mac"):/Linux/i.test(u)?"linux":"";if(o)document.documentElement.dataset.os=o})()`;
