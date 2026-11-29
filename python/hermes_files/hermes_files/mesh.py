"""3D models: trimesh load (STL/OBJ/PLY/OFF/GLB/GLTF/3MF/DAE; STEP/IGES via cascadio in a subprocess),
stats, offscreen matplotlib renders, format conversion."""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

from .core import Result, zip_guard
from .sniff import Detected
from .util import ToolError, pil, run, tmp_dir

RENDER_MAX_FACES = 60000
VIEWS = [("isometric", 25, -60), ("front", 0, -90), ("top", 90, -90), ("side", 0, 0)]
TRIMESH_TYPES = {"stl": "stl", "obj": "obj", "ply": "ply", "off": "off", "glb": "glb", "gltf": "gltf", "3mf": "3mf",
                 "dae": "dae"}


def _cad_to_glb(path: Path, fmt: str, timeout: float = 180) -> Path:
    out = tmp_dir("cad") / "model.glb"
    run([sys.executable, "-I", str(Path(__file__).with_name("cad.py")), str(path), str(out), fmt], timeout,
        tool="cascadio")
    if not out.exists() or out.stat().st_size == 0:
        raise ToolError("tool_failed", "CAD conversion produced no mesh")
    return out


def load_mesh(path: Path, det: Detected):
    import numpy as np
    import trimesh

    fmt = det.fmt
    if fmt in ("step", "iges"):
        path, fmt = _cad_to_glb(path, fmt), "glb"
    if fmt not in TRIMESH_TYPES:
        raise ToolError("unsupported", f"unsupported 3D format {fmt}")
    if fmt == "3mf":
        zip_guard(path)
    try:
        if fmt == "gltf":
            # Only resolve buffers next to the file; never fetch URLs.
            loaded = trimesh.load(str(path), file_type="gltf", resolver=trimesh.resolvers.FilePathResolver(str(path)),
                                  force="scene")
        else:
            with open(path, "rb") as f:
                loaded = trimesh.load(f, file_type=TRIMESH_TYPES[fmt], force="scene")
    except ToolError:
        raise
    except Exception as e:
        raise ToolError("corrupt", f"cannot load 3D model: {type(e).__name__}: {e}") from e
    scene = loaded
    geoms = [g for g in scene.geometry.values()] if hasattr(scene, "geometry") else [scene]
    meshes = [g for g in geoms if isinstance(g, trimesh.Trimesh) and len(g.faces)]
    if not meshes:
        points = [g for g in geoms if hasattr(g, "vertices") and len(g.vertices)]
        if points:
            raise ToolError("unsupported", "model contains only points/lines (no faces)")
        raise ToolError("corrupt", "model contains no geometry")
    try:
        mesh = scene.to_mesh() if hasattr(scene, "to_mesh") else trimesh.util.concatenate(meshes)
    except Exception:
        mesh = trimesh.util.concatenate(meshes)
    if not isinstance(mesh, trimesh.Trimesh) or not len(mesh.faces):
        mesh = trimesh.util.concatenate(meshes)
    if not np.isfinite(mesh.vertices).all():
        raise ToolError("corrupt", "model has non-finite vertices")
    return mesh, len(meshes)


def mesh_stats(mesh, parts: int) -> dict[str, Any]:
    b = mesh.bounds
    out: dict[str, Any] = {
        "vertices": int(len(mesh.vertices)), "faces": int(len(mesh.faces)), "parts": parts,
        "bounds": {"min": [round(float(x), 6) for x in b[0]], "max": [round(float(x), 6) for x in b[1]]},
        "extents": [round(float(x), 6) for x in mesh.extents],
    }
    try:
        out["watertight"] = bool(mesh.is_watertight)
        out["surfaceArea"] = round(float(mesh.area), 6)
        if out["watertight"]:
            out["volume"] = round(float(abs(mesh.volume)), 6)
            out["windingConsistent"] = bool(mesh.is_winding_consistent)
        out["eulerNumber"] = int(mesh.euler_number)
    except Exception:
        pass
    try:
        units = mesh.units
        if units:
            out["units"] = units
    except Exception:
        pass
    return out


def render_views(mesh, n_views: int = 4, size: int = 800):
    """Returns [(caption, PIL image)] rendered offscreen with matplotlib (Agg)."""
    import matplotlib

    matplotlib.use("Agg")
    import numpy as np
    from matplotlib import pyplot as plt
    from mpl_toolkits.mplot3d.art3d import Poly3DCollection

    Image = pil()
    faces = mesh.faces
    if len(faces) > RENDER_MAX_FACES:
        rng = np.random.default_rng(0)
        faces = faces[np.sort(rng.choice(len(faces), RENDER_MAX_FACES, replace=False))]
    tris = mesh.vertices[faces]
    normals = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    norm = np.linalg.norm(normals, axis=1, keepdims=True)
    norm[norm == 0] = 1
    normals = normals / norm
    center = mesh.bounds.mean(axis=0)
    radius = float(np.max(mesh.extents)) / 2 or 1.0
    out = []
    for caption, elev, azim in VIEWS[:max(1, min(n_views, 4))]:
        fig = plt.figure(figsize=(size / 100, size / 100), dpi=100)
        ax = fig.add_subplot(111, projection="3d")
        e, a = np.radians(elev), np.radians(azim)
        view = np.array([np.cos(e) * np.cos(a), np.cos(e) * np.sin(a), np.sin(e)])
        light = view + np.array([0.3, 0.3, 0.6])
        light = light / np.linalg.norm(light)
        shade = np.clip(np.abs(normals @ light), 0, 1) * 0.75 + 0.25
        base = np.array([0.36, 0.55, 0.82])
        colors = np.clip(shade[:, None] * base[None, :], 0, 1)
        coll = Poly3DCollection(tris, facecolors=colors, edgecolors="none", linewidths=0)
        ax.add_collection3d(coll)
        for setter, c in ((ax.set_xlim, 0), (ax.set_ylim, 1), (ax.set_zlim, 2)):
            setter(center[c] - radius, center[c] + radius)
        try:
            ax.set_box_aspect((1, 1, 1))
        except Exception:
            pass
        ax.view_init(elev=elev, azim=azim)
        ax.set_axis_off()
        fig.subplots_adjust(0, 0, 1, 1)
        fig.canvas.draw()
        buf = np.asarray(fig.canvas.buffer_rgba())
        img = Image.fromarray(buf[..., :3].copy(), "RGB")
        plt.close(fig)
        out.append((caption, img))
    return out


def inspect_model(path: Path, det: Detected, res: Result) -> None:
    mesh, parts = load_mesh(path, det)
    res.meta.update(mesh_stats(mesh, parts))
    s = res.meta
    lines = [f"3D model: {s['vertices']} vertices, {s['faces']} faces, {parts} part(s)",
             f"extents (x, y, z): {s['extents']}", f"watertight: {s.get('watertight')}"]
    if "volume" in s:
        lines.append(f"volume: {s['volume']}")
    res.add("\n".join(lines))
    if len(mesh.faces) > RENDER_MAX_FACES:
        res.note(f"renders use a {RENDER_MAX_FACES}-face sample of {len(mesh.faces)} faces")
    n = min(4, res.images_left)
    if n:
        for caption, img in render_views(mesh, n):
            res.add_image(img, f"rendered view: {caption}", stem=f"view-{caption}")


def render3d(path: Path, det: Detected, out: Path, views: int = 1, size: int = 800) -> dict[str, Any]:
    mesh, _ = load_mesh(path, det)
    imgs = render_views(mesh, views, size)
    Image = pil()
    if len(imgs) == 1:
        img = imgs[0][1]
    else:
        w, h = imgs[0][1].size
        cols = 2
        rows = (len(imgs) + 1) // 2
        img = Image.new("RGB", (w * cols, h * rows), "white")
        for k, (_, im) in enumerate(imgs):
            img.paste(im, ((k % cols) * w, (k // cols) * h))
    out.parent.mkdir(parents=True, exist_ok=True)
    img.save(out, "PNG")
    return {"path": str(out), "width": img.width, "height": img.height}


def convert_mesh(path: Path, det: Detected, to: str, out: Path) -> Path:
    mesh, _ = load_mesh(path, det)
    to = {"gltf-binary": "glb"}.get(to, to)
    if to not in ("stl", "obj", "glb", "ply", "off", "3mf"):
        raise ToolError("unsupported", f"cannot export 3D to {to}")
    try:
        data = mesh.export(file_type=to)
    except Exception as e:
        raise ToolError("tool_failed", f"3D export failed: {e}") from e
    out.write_bytes(data if isinstance(data, bytes) else data.encode())
    return out
