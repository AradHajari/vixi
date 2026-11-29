"""Subprocess entry: STEP/IGES -> GLB via cascadio (OpenCASCADE). Isolated so a crash or hang can be killed."""

import sys


def main() -> int:
    src, dst, fmt = sys.argv[1], sys.argv[2], sys.argv[3]
    import cascadio

    with open(src, "rb") as f:
        data = f.read()
    ft = cascadio.FileType.IGES if fmt == "iges" else cascadio.FileType.STEP
    glb = cascadio.to_glb_bytes(data, file_type=ft, tol_linear=0.1, tol_angular=0.5, tol_relative=True,
                                use_parallel=False)
    if not glb:
        return 2
    with open(dst, "wb") as f:
        f.write(glb)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
