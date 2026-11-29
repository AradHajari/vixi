#!/bin/sh
# Volume fill (scripts/devtools-volume.sh runs this under runsc with the volume at /opt/devtools): copy the toolchain,
# then build zig's global cache for C (glibc stubs, crt, compiler-rt) into /opt/devtools/zig-seed so a user's first C
# compile takes ~1 s instead of ~7 s. No C++ in the seed: under gVisor zig rebuilds libc++ in every new sandbox anyway
# (its cache entries for libc++ do not survive a sandbox change); C++ links use the prebuilt lib/cxx archives instead
# (wrappers/zcc), and they hit this same C seed.
set -eu
D=/opt/devtools
rm -rf "${D:?}"/* && cp -a /src/devtools/. $D/
export HOME=/tmp/seed ZIG_GLOBAL_CACHE_DIR=$D/zig-seed
mkdir -p $HOME && cd $HOME
printf '#include <stdio.h>\nint f(void){return puts("c");}\nint main(void){return f() < 0;}\n' > c.c
$D/bin/cc -O2 -o c c.c && ./c
$D/bin/cc -O0 -o c0 c.c
$D/bin/cc -O2 -fPIC -shared -pthread -o c.so c.c
rm -rf $D/zig-seed/tmp; chmod -R a+rX,go-w $D/zig-seed
echo "zig-seed $(du -sh $D/zig-seed | cut -f1)"
cat $D/VERSION
