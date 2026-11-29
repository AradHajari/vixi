# syntax=docker/dockerfile:1.7
# hermes-devtools: the per-worker read-only coding toolchain volume (docs/CODING.md "Toolchain").
# Built once per version bump and copied into the named volume `hermes-devtools-<rev>` on every worker
# (scripts/devtools-volume.sh). Instances mount it at /opt/devtools:ro; nothing of it is in the instance image.
# bin/: rg, fd, gh, uv, uvx, ctags, readtags, zig (+ cc/gcc/c++/g++/ar/ranlib wrappers), make, tree, patch,
# pnpm/pnpx/yarn (JS, run by the browser volume's node). make/tree/patch are Debian trixie binaries (instance = trixie).
ARG RG=15.2.0
ARG RG_SHA256=33e15bcf1624b25cdd2a55813a47a2f95dbe126268203e76aa6a585d1e7b149c
ARG RG_SHA256_ARM64=800b1e7206afe799dfb5a6901f23147cfaabe0e52210538100f61e86e1740915
ARG FD=10.5.2
ARG FD_SHA256=7e2d07fa2b8807642aaec67b7e2972a9fbe4db26fcb340a7372392db42b26694
ARG FD_SHA256_ARM64=63ea52cb31586e6d98efa2f06d73d542f16c7d0c4af0f07b579aaf9714cf907a
ARG GH=2.103.3
ARG GH_SHA256=4c806978ffce1cec70853302a56d70ac6da4f19bae7adca4e1a8ab00633dd91d
ARG GH_SHA256_ARM64=ee32df2323c8847f5fac6cb6b4b69ca75828e9329a8f22f677021f7b3306ce63
ARG UV=0.13.7
ARG UV_SHA256=287491da03f2a785c70fa75b13e1f849918c2f2b5415fe84876b8214eeb792f9
ARG UV_SHA256_ARM64=2d3ec076a0c4c0e8250bb6418c44080828b544f1a3be0b6e46adf9fb6923de45
ARG CTAGS=2026.10.08
ARG CTAGS_TAG=2026.10.08%2B82494361bb3e7d4f7cf1d2bdc0d0e9001c926e45
ARG CTAGS_SHA256=e149d4f774cca9d6b657453f22fce97b94a5b691afaaa50f56f8564794839f87
ARG CTAGS_SHA256_ARM64=dd93eb0c98f3651dbe655eacc0990e65c6a2e7eba1509cbd308580c8b178beaa
ARG ZIG=0.17.1
ARG ZIG_SHA256=3581863e3cbcfd0fce0efc682ce7e9e93da96668a977791d356a26d2a7e9b17a
ARG ZIG_SHA256_ARM64=a1546d5646eb184437918d6635ca6b762a0e889eac09cef720ee7a1ed3fe7795
ARG PNPM=11.28.9
ARG PNPM_SHA256=e54b07e5634b7bf4352153e0c8c25bcef2930a29e3d1bdc42a9eaf2ffd4436df
ARG YARN=1.22.22
ARG YARN_SHA256=c17d3797fb9a9115bf375e31bfd30058cac6bc9c3b8807a3d8cb2094794b51ca

FROM debian:trixie-slim AS build
ARG TARGETARCH
ARG RG
ARG RG_SHA256
ARG RG_SHA256_ARM64
ARG FD
ARG FD_SHA256
ARG FD_SHA256_ARM64
ARG GH
ARG GH_SHA256
ARG GH_SHA256_ARM64
ARG UV
ARG UV_SHA256
ARG UV_SHA256_ARM64
ARG CTAGS
ARG CTAGS_TAG
ARG CTAGS_SHA256
ARG CTAGS_SHA256_ARM64
ARG ZIG
ARG ZIG_SHA256
ARG ZIG_SHA256_ARM64
ARG PNPM
ARG PNPM_SHA256
ARG YARN
ARG YARN_SHA256
RUN set -eu; \
    # m: the release file's machine name; *_id: GitHub's asset ids for the API fallback below.
    case "${TARGETARCH:-amd64}" in \
      amd64) m=x86_64; m32=x86; rg_id=478120097; fd_id=719976098; gh_id=679195621; uv_id=704009859; ctags_id=621726759 ;; \
      arm64) m=aarch64; m32=aarch64; rg_id=478120060; fd_id=719977268; gh_id=679195636; uv_id=704009487; ctags_id=621726610; \
        RG_SHA256=$RG_SHA256_ARM64; FD_SHA256=$FD_SHA256_ARM64; GH_SHA256=$GH_SHA256_ARM64; \
        UV_SHA256=$UV_SHA256_ARM64; CTAGS_SHA256=$CTAGS_SHA256_ARM64; ZIG_SHA256=$ZIG_SHA256_ARM64 ;; \
      *) echo "unsupported arch ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    apt-get update; DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl xz-utils make tree patch; \
    rm -rf /var/lib/apt/lists/*; \
    D=/opt/devtools; mkdir -p $D/bin $D/lib /tmp/dl; cd /tmp/dl; \
    dl() { curl -fsSL --retry 3 --retry-all-errors --retry-delay 2 "$@"; }; \
    # github.com/.../releases/download intermittently 504s from the worker; the API asset URL (pinned id) is the fallback.
    get() { dl -o "$1" "$2" || { [ -n "${4:-}" ] && dl -H 'Accept: application/octet-stream' -o "$1" "https://api.github.com/repos/$4"; }; \
            echo "$3  $1" | sha256sum -c -; }; \
    GHR=https://github.com; \
    get rg.tgz "$GHR/BurntSushi/ripgrep/releases/download/${RG}/ripgrep-${RG}-${m}-unknown-linux-musl.tar.gz" "$RG_SHA256" BurntSushi/ripgrep/releases/assets/$rg_id; \
    tar -xzf rg.tgz --strip-components=1 --wildcards '*/rg'; mv rg $D/bin/; \
    get fd.tgz "$GHR/sharkdp/fd/releases/download/v${FD}/fd-v${FD}-${m}-unknown-linux-musl.tar.gz" "$FD_SHA256" sharkdp/fd/releases/assets/$fd_id; \
    tar -xzf fd.tgz --strip-components=1 --wildcards '*/fd'; mv fd $D/bin/; \
    get gh.tgz "$GHR/cli/cli/releases/download/v${GH}/gh_${GH}_linux_${TARGETARCH:-amd64}.tar.gz" "$GH_SHA256" cli/cli/releases/assets/$gh_id; \
    tar -xzf gh.tgz --strip-components=2 --wildcards '*/bin/gh'; mv gh $D/bin/; \
    get uv.tgz "$GHR/astral-sh/uv/releases/download/${UV}/uv-${m}-unknown-linux-musl.tar.gz" "$UV_SHA256" astral-sh/uv/releases/assets/$uv_id; \
    tar -xzf uv.tgz --strip-components=1; mv uv uvx $D/bin/; \
    get ctags.txz "$GHR/universal-ctags/ctags-nightly-build/releases/download/${CTAGS_TAG}/uctags-${CTAGS}-linux-${m}.release.tar.xz" "$CTAGS_SHA256" universal-ctags/ctags-nightly-build/releases/assets/$ctags_id; \
    tar -xJf ctags.txz --strip-components=2 --wildcards '*/bin/ctags' '*/bin/readtags'; mv ctags readtags $D/bin/; \
    get zig.txz "https://ziglang.org/download/${ZIG}/zig-${m}-linux-${ZIG}.tar.xz" "$ZIG_SHA256"; \
    mkdir -p $D/zig; tar -xJf zig.txz -C $D/zig --strip-components=1; rm -rf $D/zig/doc $D/zig/README.md; \
    Z=$D/zig/lib; rm -rf $Z/libc/mingw $Z/libc/wasi $Z/libc/darwin $Z/libc/freebsd $Z/libc/netbsd $Z/libc/openbsd $Z/libc/haiku; \
    cd $Z/libc/include; for d in *; do case "$d" in any-linux-any|generic-glibc|generic-musl|$m32-linux-*|$m-linux-*) ;; *) rm -rf "$d";; esac; done; cd /tmp/dl; \
    get pnpm.tgz "https://registry.npmjs.org/pnpm/-/pnpm-${PNPM}.tgz" "$PNPM_SHA256"; \
    mkdir -p $D/lib/pnpm; tar -xzf pnpm.tgz -C $D/lib/pnpm --strip-components=1; \
    get yarn.tgz "https://registry.npmjs.org/yarn/-/yarn-${YARN}.tgz" "$YARN_SHA256"; \
    mkdir -p $D/lib/yarn; tar -xzf yarn.tgz -C $D/lib/yarn --strip-components=1; \
    cp /usr/bin/make /usr/bin/tree /usr/bin/patch $D/bin/; \
    for f in /usr/bin/make /usr/bin/tree /usr/bin/patch; do ldd "$f"; done | awk '{print $3}' | grep '^/' | sort -u \
      | grep -vE '/lib(c|m|dl|pthread|rt|gcc_s)\.so' | while read -r so; do echo "extra lib $so"; cp -aL "$so" $D/lib/; done; \
    rm -rf /tmp/dl; \
    printf '%s\n' "ripgrep=${RG}" "fd=${FD}" "gh=${GH}" "uv=${UV}" "ctags=${CTAGS}" "zig=${ZIG}" "pnpm=${PNPM}" "yarn=${YARN}" \
      "make=$(dpkg-query -W -f='${Version}' make)" "tree=$(dpkg-query -W -f='${Version}' tree)" "patch=$(dpkg-query -W -f='${Version}' patch)" > $D/VERSION; \
    du -sh $D $D/zig $D/bin
COPY --chmod=0755 wrappers/ /opt/devtools/bin/
# lib/cxx: libc++, libc++abi and libunwind built once by this zig (exactly what `zig c++` would build into every user's
# cache on the first C++ link, ~2 min under gVisor), for a baseline CPU (x86-64-v2 / generic arm64) so any host CPU runs them, plus the
# include/define flags zig compiles C++ with; the zcc wrapper links C++ against them (see wrappers/zcc).
RUN set -eu; D=/opt/devtools; case "$(uname -m)" in x86_64) cpu=x86_64_v2 ;; *) cpu=generic ;; esac; \
    X=$D/lib/cxx; mkdir -p $X /tmp/cx; cd /tmp/cx; \
    printf '#include <iostream>\n#include <string>\n#include <thread>\nint main(){std::string s="c++";std::thread t([&]{s+=" ok";});t.join();std::cout<<s<<std::endl;}\n' > t.cpp; \
    HOME=/tmp/cx ZIG_GLOBAL_CACHE_DIR=/tmp/cx/zc $D/zig/zig c++ -O2 -mcpu=$cpu -o t t.cpp; ./t; \
    for l in libc++.a libc++abi.a libunwind.a; do n=$(find zc/o -name "$l" | wc -l); [ "$n" = 1 ]; cp "$(find zc/o -name "$l")" $X/; done; \
    { echo "-I$D/zig/lib/libcxx/include -I$D/zig/lib/libcxxabi/include"; \
      HOME=/tmp/cx ZIG_GLOBAL_CACHE_DIR=/tmp/cx/zc $D/zig/zig c++ -### -c t.cpp 2>&1 | tr ' ' '\n' | tr -d '"' \
        | grep -E '^_LIBC(PP|XXABI)_' | sed 's/^/-D/' | tr '\n' ' '; echo; } > $X/flags; \
    grep -q -- '-D_LIBCPP_ABI_VERSION=' $X/flags; cat $X/flags; ls -la $X; cd /; rm -rf /tmp/cx
RUN set -eu; D=/opt/devtools; chmod -R a+rX,go-w $D; cat $D/VERSION; \
    for t in rg fd gh uv ctags make tree patch; do $D/bin/$t --version | head -1; done; \
    printf 'int main(void){return 0;}\n' > /tmp/t.c; HOME=/tmp $D/bin/cc -o /tmp/t /tmp/t.c && /tmp/t && echo "zig cc ok"; \
    printf '#include <iostream>\n#include <vector>\nint main(){std::vector<int> v{1};std::cout<<"c++ ok "<<v[0]<<std::endl;}\n' > /tmp/t.cpp; \
    HOME=/tmp $D/bin/c++ -O2 -o /tmp/tx /tmp/t.cpp && /tmp/tx; ! find /tmp/.cache/zig -name 'libc++*.a' | grep .; \
    rm -rf /tmp/t* /tmp/.cache

FROM debian:trixie-slim
COPY --from=build /opt/devtools /src/devtools
COPY --chmod=0755 fill.sh /fill.sh
# scripts/devtools-volume.sh: docker run --rm --runtime runsc -v hermes-devtools-<rev>:/opt/devtools <image>
CMD ["/fill.sh"]
