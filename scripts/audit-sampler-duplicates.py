"""Audita duplicados de audio idéntico en samplers/ y completa el mapa de redirects.

La idea (pedido del mantenedor):
- Solo se va un archivo si su AUDIO es idéntico al superviviente, aunque el
  nombre sea distinto. Mismo nombre con audio distinto: se queda.
- En cada grupo sobrevive el archivo de nombre más descriptivo.
- Toda configuración guardada (kit/pads en localStorage) debe seguir
  resolviendo: cada ruta/nombre que desaparece queda mapeado al superviviente
  en js/sampler-redirects.js, y el mapa solo crece (nunca pierde claves).

Modos:
  Dry-run (default): escanea, agrupa y escribe reporte (.md + .json). No toca nada.
  --apply-report REPORTE.json: aplica lo del reporte (borrados planos probados,
      altas de sonidos que faltan en el plano y claves nuevas del mapa),
      regenera el catálogo y verifica invariantes. Exige revisión previa del reporte.

Escaneo: --source-root es la raíz que contiene samplers/ (el repo o la descarga
remota). --flat-root es la raíz cuyo samplers/ plano es el destino publicado.
--name-map JSON opcional: rel saneado en disco -> rel original (espacios finales).
"""
from __future__ import annotations

import argparse
import collections
import hashlib
import json
import re
import shutil
import subprocess
import sys
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
AUDIO_SUFFIXES = {".wav", ".mp3"}
HEADER = """/**
 * Rutas viejas de samplers mapeadas al archivo actual, para que los kits
 * guardados en localStorage sigan sonando. Generado por scripts/ - no editar.
 */

export const SAMPLER_REDIRECTS = {"""


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def pcm_key(path: Path):
    """(canales, ancho, tasa, frames, hash PCM) para WAV legibles; None si no."""
    try:
        with wave.open(str(path), "rb") as w:
            frames = w.readframes(w.getnframes())
            return (w.getnchannels(), w.getsampwidth(), w.getframerate(),
                    w.getnframes(), sha256_bytes(frames))
    except Exception:
        return None


def decode_md5(path: Path):
    """Hash del audio decodificado a mono 22050 Hz (ffmpeg). None si falla."""
    try:
        out = subprocess.run(
            ["ffmpeg", "-v", "error", "-i", str(path), "-ac", "1", "-ar", "22050", "-f", "md5", "-"],
            capture_output=True, timeout=120,
        )
        text = out.stdout.decode("utf-8", "ignore")
        m = re.search(r"MD5=([0-9a-f]{32})", text)
        return m.group(1) if m else None
    except Exception:
        return None


def descriptive_score(basename: str) -> tuple:
    stem = basename.rsplit(".", 1)[0]
    words = re.findall(r"[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]{2,}", stem)
    score = 10.0 * len(words) + min(len(stem), 60) * 0.1
    if re.search(r"\(\d+\)\s*$", stem):
        score -= 8
    if re.fullmatch(r"[\d\s\-_()]+", stem):
        score -= 8
    return (score, len(stem))


def pick_survivor(items, name_key):
    """El de nombre más descriptivo; desempate estable por nombre/ruta."""
    def rank(it):
        s = descriptive_score(it[name_key].rsplit("/", 1)[-1])
        return (-s[0], -s[1], it[name_key].lower(), it[name_key])
    return sorted(items, key=rank)[0]


def scan_tree(samplers_dir: Path, base: Path, name_map: dict, recursive: bool):
    paths = []
    if recursive:
        paths = [p for p in samplers_dir.rglob("*") if p.is_file() and p.suffix.lower() in AUDIO_SUFFIXES]
    elif samplers_dir.is_dir():
        paths = [p for p in samplers_dir.iterdir() if p.is_file() and p.suffix.lower() in AUDIO_SUFFIXES]
    items = []
    for p in sorted(paths, key=lambda x: x.name.lower()):
        rel_disk = p.relative_to(base).as_posix()
        rel = name_map.get(rel_disk, rel_disk)
        items.append({
            "rel": rel,
            "disk": str(p),
            "basename": rel.rsplit("/", 1)[-1],
            "size": p.stat().st_size,
            "shaBytes": sha256_file(p),
            "pcm": None,
            "decode": None,
        })
    return items


def fingerprint_all(items, workers: int):
    def work(it):
        p = Path(it["disk"])
        if p.suffix.lower() == ".wav":
            it["pcm"] = pcm_key(p)
        it["decode"] = decode_md5(p)
        return it
    with ThreadPoolExecutor(max_workers=workers) as ex:
        list(ex.map(work, items))
    return items


class UnionFind:
    def __init__(self, n):
        self.parent = list(range(n))

    def find(self, x):
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, a, b):
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[rb] = ra


def group_items(items, use_decode: bool):
    """Grupos de audio idéntico (bytes | PCM | decodificado según use_decode)."""
    uf = UnionFind(len(items))
    for key_name in ("shaBytes", "pcm", "decode"):
        if key_name == "decode" and not use_decode:
            continue
        by_key = collections.defaultdict(list)
        for i, it in enumerate(items):
            k = it.get(key_name)
            if k is not None:
                by_key[k].append(i)
        for idxs in by_key.values():
            for j in idxs[1:]:
                uf.union(idxs[0], j)
    groups = collections.defaultdict(list)
    for i, it in enumerate(items):
        groups[uf.find(i)].append(it)
    return [g for g in groups.values() if len(g) > 1]


def proof_class(members):
    """bytes > pcm > decode, según la igualdad más fuerte del grupo."""
    def all_equal(key):
        vals = {str(m.get(key)) for m in members}
        return len(vals) == 1 and "None" not in vals
    if all_equal("shaBytes"):
        return "bytes"
    if all_equal("pcm"):
        return "pcm"
    return "decode"


def fingerprint_sets(items):
    return {
        "shaBytes": {it["shaBytes"] for it in items},
        "pcm": {str(it["pcm"]) for it in items if it["pcm"] is not None},
        "decode": {it["decode"] for it in items if it["decode"] is not None},
    }


def shares_fingerprint(member, sets) -> bool:
    return (member["shaBytes"] in sets["shaBytes"]
            or (member["pcm"] is not None and str(member["pcm"]) in sets["pcm"])
            or (member["decode"] is not None and member["decode"] in sets["decode"]))


def free_flat_name(basename: str, taken_lower: set) -> str:
    if basename.lower() not in taken_lower:
        return basename
    stem, dot, ext = basename.rpartition(".")
    n = 2
    while True:
        cand = f"{stem} ({n}){dot}{ext}" if dot else f"{basename} ({n})"
        if cand.lower() not in taken_lower:
            return cand
        n += 1


def build_report(source_items, flat_items, source_label, flat_label):
    audio_groups = group_items(source_items, use_decode=True)
    flat_sets = fingerprint_sets(flat_items)
    taken_lower = {it["basename"].lower() for it in flat_items}

    def flat_match(member):
        return shares_fingerprint(member, flat_sets)

    gaps = []
    covered = 0
    for group in audio_groups:
        if any(flat_match(m) for m in group):
            covered += 1
            continue
        survivor = pick_survivor(group, "rel")
        suggested = free_flat_name(survivor["basename"], taken_lower)
        taken_lower.add(suggested.lower())
        gaps.append({
            "proof": proof_class(group),
            "survivorGalleryPath": survivor["rel"],
            "suggestedFlatName": suggested,
            "size": survivor["size"],
            "galleryPaths": sorted(m["rel"] for m in group),
        })
    # Grupos de la fuente sin equivalente plano ni en grupos: sonidos únicos
    # de la fuente que tampoco están en el plano (uno por archivo).
    grouped_rels = {m["rel"] for g in audio_groups for m in g}
    for it in source_items:
        if it["rel"] in grouped_rels:
            continue
        if not flat_match(it):
            suggested = free_flat_name(it["basename"], taken_lower)
            taken_lower.add(suggested.lower())
            gaps.append({
                "proof": "bytes" if it["shaBytes"] in flat_sets["shaBytes"] else "decode",
                "survivorGalleryPath": it["rel"],
                "suggestedFlatName": suggested,
                "size": it["size"],
                "galleryPaths": [it["rel"]],
            })

    flat_dup_groups = []
    for group in group_items(flat_items, use_decode=False):
        survivor = pick_survivor(group, "basename")
        flat_dup_groups.append({
            "proof": proof_class(group),
            "survivor": survivor["basename"],
            "removed": sorted(m["basename"] for m in group if m["basename"] != survivor["basename"]),
            "bytesSaved": sum(m["size"] for m in group) - survivor["size"],
        })
    flat_decode_only = []
    pcm_flat_rels = {m["rel"] for g in group_items(flat_items, use_decode=False) for m in g}
    for group in group_items(flat_items, use_decode=True):
        if all(m["rel"] in pcm_flat_rels for m in group):
            continue
        survivor = pick_survivor(group, "basename")
        flat_decode_only.append({
            "survivor": survivor["basename"],
            "others": sorted(m["basename"] for m in group if m["basename"] != survivor["basename"]),
        })

    return {
        "sourceLabel": source_label,
        "flatLabel": flat_label,
        "summary": {
            "sourceFiles": len(source_items),
            "flatFiles": len(flat_items),
            "sourceAudioGroups": len(audio_groups),
            "groupsCoveredInFlat": covered,
            "gaps": len(gaps),
            "flatDuplicateGroups": len(flat_dup_groups),
            "flatDecodeOnlyGroups": len(flat_decode_only),
            "gapBytes": sum(g["size"] for g in gaps),
            "flatBytesSaved": sum(g["bytesSaved"] for g in flat_dup_groups),
        },
        "gaps": sorted(gaps, key=lambda g: g["survivorGalleryPath"].lower()),
        "flatDuplicateGroups": flat_dup_groups,
        "flatDecodeOnlyGroups": flat_decode_only,
        "sourcePaths": [it["rel"] for it in source_items],
        "flatNames": [it["basename"] for it in flat_items],
        "sourcePrints": {it["rel"]: {"shaBytes": it["shaBytes"], "decode": it["decode"],
                                     "pcm": str(it["pcm"]) if it["pcm"] else None} for it in source_items},
        "flatPrints": {it["basename"]: {"shaBytes": it["shaBytes"], "decode": it["decode"],
                                        "pcm": str(it["pcm"]) if it["pcm"] else None} for it in flat_items},
    }


def write_markdown(report, out_path: Path):
    s = report["summary"]
    lines = [
        "# Auditoría de duplicados de audio",
        "",
        f"- Fuente auditada: {report['sourceLabel']} — {s['sourceFiles']} archivos",
        f"- Plano publicado: {report['flatLabel']} — {s['flatFiles']} archivos",
        f"- Grupos de audio idéntico en la fuente: {s['sourceAudioGroups']}",
        f"- Grupos ya cubiertos en el plano: {s['groupsCoveredInFlat']}",
        f"- Sonidos de la fuente SIN equivalente en el plano: {s['gaps']} ({s['gapBytes'] / 1e6:.1f} MB)",
        f"- Duplicados exactos (bytes/PCM) dentro del plano: {s['flatDuplicateGroups']} ({s['flatBytesSaved'] / 1e6:.1f} MB)",
        f"- Mismo audio en el plano solo tras normalizar formato/tasa: {s['flatDecodeOnlyGroups']} (reporte manual, no se borra solo)",
        "",
        "## Sonidos que faltan en el plano",
        "",
        "| Superviviente (nombre más descriptivo) | Alta plana sugerida | Prueba | Rutas en la fuente |",
        "|---|---|---|---|",
    ]
    for g in report["gaps"][:200]:
        rutas = "<br>".join(g["galleryPaths"][:6])
        if len(g["galleryPaths"]) > 6:
            rutas += f"<br>… y {len(g['galleryPaths']) - 6} más"
        lines.append(f"| {g['survivorGalleryPath']} | {g['suggestedFlatName']} | {g['proof']} | {rutas} |")
    if len(report["gaps"]) > 200:
        lines.append(f"| … | ({len(report['gaps']) - 200} más en el JSON) | | |")
    lines += ["", "## Duplicados exactos dentro del plano", ""]
    for g in report["flatDuplicateGroups"]:
        lines.append(f"- Se queda `{g['survivor']}`; salen: " + ", ".join(f"`{r}`" for r in g["removed"]) + f" ({g['proof']})")
    if not report["flatDuplicateGroups"]:
        lines.append("- Ninguno.")
    lines += ["", "## Mismo audio normalizado dentro del plano (revisión manual)", ""]
    for g in report["flatDecodeOnlyGroups"]:
        lines.append(f"- `{g['survivor']}` ≈ " + ", ".join(f"`{r}`" for r in g["others"]))
    if not report["flatDecodeOnlyGroups"]:
        lines.append("- Ninguno.")
    out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def strip_samplers_prefix(rel: str) -> str:
    return rel[len("samplers/"):] if rel.startswith("samplers/") else rel


def load_redirects(path: Path) -> dict:
    text = path.read_text(encoding="utf-8")
    pairs = re.findall(r'^\s{2}"((?:[^"\\]|\\.)*)":\s*"((?:[^"\\]|\\.)*)",?$', text, re.M)
    return {a.replace("\\\\", "/"): b.replace("\\\\", "/") for a, b in pairs}


def save_redirects(path: Path, mapping: dict) -> None:
    lines = [HEADER]
    for old, new in sorted(mapping.items()):
        if old != new:
            lines.append(f"  {json.dumps(old, ensure_ascii=False)}: {json.dumps(new, ensure_ascii=False)},")
    lines += ["};", ""]
    path.write_text("\n".join(lines), encoding="utf-8")


def verify_identical(a: Path, b: Path, proof: str) -> bool:
    """Comparación directa final: sin igualdad en memoria no hay borrado."""
    if proof == "pcm":
        ka, kb = pcm_key(a), pcm_key(b)
        return ka is not None and ka == kb
    if a.stat().st_size != b.stat().st_size:
        return False
    return a.read_bytes() == b.read_bytes()


def apply_report(report, source_root: Path, flat_root: Path, name_map: dict):
    """Aplica un reporte revisado. Solo crece el mapa; borra solo lo probado."""
    flat_dir = flat_root / "samplers"
    redirects_path = flat_root / "js" / "sampler-redirects.js"
    redirects = load_redirects(redirects_path)
    keys_before = set(redirects)
    pre_flat = {p.name for p in flat_dir.iterdir() if p.is_file()}
    # Claves cuyo destino nunca existió en el plano (ej. .aif): no cuentan
    # como pérdida si fix-dead-redirects las descarta; jamás fueron guardables.
    dead_before = {k for k, v in redirects.items()
                   if v not in pre_flat and v.rsplit("/", 1)[-1] not in pre_flat}
    applied = {"deletedFlat": [], "skipped": [], "addedFlat": [], "newKeys": 0}

    # 1) Borrados dentro del plano: solo prueba bytes/pcm con comparación directa.
    for group in report["flatDuplicateGroups"]:
        survivor_path = flat_dir / group["survivor"]
        if not survivor_path.is_file():
            applied["skipped"].append(f"superviviente ausente: {group['survivor']}")
            continue
        for removed in group["removed"]:
            victim = flat_dir / removed
            if not victim.is_file():
                applied["skipped"].append(f"ya no está: {removed}")
                continue
            if not verify_identical(victim, survivor_path, group["proof"]):
                applied["skipped"].append(f"audio NO idéntico al comparar: {removed}")
                continue
            victim.unlink()
            redirects[removed] = group["survivor"]
            applied["deletedFlat"].append(removed)
    # 1b) La lista por defecto de virtual.js no puede citar eliminados:
    #     cada literal exacto pasa a su superviviente (mismo audio).
    virtual_path = flat_root / "js" / "virtual.js"
    virtual_text = virtual_path.read_text(encoding="utf-8")
    applied["virtualListFixes"] = []
    for group in report["flatDuplicateGroups"]:
        for removed in group["removed"]:
            if removed not in applied["deletedFlat"]:
                continue
            for quote in ("'", '"'):
                token = f"{quote}{removed}{quote}"
                if token in virtual_text:
                    virtual_text = virtual_text.replace(token, f"{quote}{group['survivor']}{quote}")
                    applied["virtualListFixes"].append(removed)
    virtual_path.write_text(virtual_text, encoding="utf-8")

    # Repuntar valores que apuntaban a un eliminado hacia su superviviente.
    removed_to_survivor = {}
    for group in report["flatDuplicateGroups"]:
        for removed in group["removed"]:
            removed_to_survivor[removed] = group["survivor"]
    for key, target in list(redirects.items()):
        if target in removed_to_survivor:
            redirects[key] = removed_to_survivor[target]

    # 2) Altas: sonidos de la fuente sin equivalente en el plano.
    reverse_map = {v: k for k, v in name_map.items()}
    for gap in report["gaps"]:
        source_rel = gap["survivorGalleryPath"]
        disk_rel = reverse_map.get(source_rel, source_rel)
        src = source_root / disk_rel
        dest = flat_dir / gap["suggestedFlatName"]
        if not src.is_file():
            applied["skipped"].append(f"fuente ausente: {source_rel}")
            continue
        if dest.exists():
            applied["skipped"].append(f"destino ocupado: {gap['suggestedFlatName']}")
            continue
        shutil.copyfile(src, dest)
        applied["addedFlat"].append(gap["suggestedFlatName"])
        for old_path in gap["galleryPaths"]:
            redirects[strip_samplers_prefix(old_path)] = gap["suggestedFlatName"]

    # 3) Cobertura por huella: toda ruta de la fuente debe apuntar vía mapa
    #    al archivo plano con el MISMO audio (bytes | PCM | decodificado).
    #    El basename solo no basta: un homónimo plano puede ser otro sonido.
    #    Solo crece el conjunto de claves; los valores se corrigen al plano
    #    de huella idéntica.
    prints = {name: dict(p) for name, p in report.get("flatPrints", {}).items()}
    for group in report["flatDuplicateGroups"]:
        for removed in group["removed"]:
            prints.pop(removed, None)
    for gap in report["gaps"]:
        if gap["suggestedFlatName"] in applied["addedFlat"]:
            src_print = report.get("sourcePrints", {}).get(gap["survivorGalleryPath"])
            if src_print:
                prints[gap["suggestedFlatName"]] = src_print

    def print_matches(a, b):
        return bool(a and b and (a.get("shaBytes") == b.get("shaBytes")
                                 or (a.get("decode") and a.get("decode") == b.get("decode"))
                                 or (a.get("pcm") and a.get("pcm") == b.get("pcm"))))

    for raw_path, s_print in report.get("sourcePrints", {}).items():
        old_path = strip_samplers_prefix(raw_path)
        if print_matches(s_print, prints.get(redirects.get(old_path, ""))):
            continue
        match = next((name for name, p in prints.items() if print_matches(s_print, p)), None)
        if match:
            redirects[old_path] = match
    applied["newKeys"] = len(set(redirects) - keys_before)

    save_redirects(redirects_path, redirects)
    subprocess.run([sys.executable, str(REPO / "scripts" / "build-sampler-catalog.py"), "--deploy"],
                   cwd=REPO, check=True, capture_output=True, text=True)
    subprocess.run([sys.executable, str(REPO / "scripts" / "fix-dead-redirects.py")],
                   cwd=REPO, check=True, capture_output=True, text=True)
    after = load_redirects(redirects_path)
    lost = (keys_before - dead_before) - set(after)
    flat_files = {p.name for p in flat_dir.iterdir() if p.is_file()}
    dead = {k: v for k, v in after.items() if v not in flat_files and "/" not in v}
    if lost:
        raise SystemExit(f"ERROR: el mapa perdió claves: {sorted(lost)[:5]}")
    if dead:
        raise SystemExit(f"ERROR: redirects a archivos inexistentes: {list(dead.items())[:5]}")
    check = subprocess.run([sys.executable, str(REPO / "scripts" / "check-refs.py")],
                           cwd=REPO, capture_output=True, text=True)
    print(check.stdout.strip())
    if check.returncode != 0:
        raise SystemExit("ERROR: check-refs.py falló tras aplicar")
    applied["keysBefore"] = len(keys_before)
    applied["keysAfter"] = len(after)
    return applied


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source-root", default=str(REPO), help="Raíz con samplers/ a auditar")
    ap.add_argument("--flat-root", default=str(REPO), help="Raíz con samplers/ plano publicado ('none' para omitir)")
    ap.add_argument("--name-map", default="", help="JSON rel saneado -> rel original")
    ap.add_argument("--md-out", default=str(REPO / "scripts" / "audit-duplicates-report.md"))
    ap.add_argument("--json-out", default=str(REPO / "scripts" / "audit-duplicates-report.json"))
    ap.add_argument("--apply-report", default="", help="Reporte JSON revisado para aplicar")
    ap.add_argument("--workers", type=int, default=8)
    args = ap.parse_args()

    source_root = Path(args.source_root)
    flat_root = None if args.flat_root == "none" else Path(args.flat_root)
    name_map = json.loads(Path(args.name_map).read_text(encoding="utf-8")) if args.name_map else {}

    if args.apply_report:
        report = json.loads(Path(args.apply_report).read_text(encoding="utf-8"))
        applied = apply_report(report, source_root, flat_root or REPO, name_map)
        print(json.dumps(applied, ensure_ascii=False, indent=1))
        return 0

    print("escaneando fuente…")
    source_items = fingerprint_all(
        scan_tree(source_root / "samplers", source_root, name_map, recursive=True), args.workers)
    flat_items = []
    if flat_root is not None:
        print("escaneando plano…")
        flat_items = fingerprint_all(
            scan_tree(flat_root / "samplers", flat_root, {}, recursive=False), args.workers)
    report = build_report(source_items, flat_items,
                          f"{source_root} (remoto)" if name_map else f"{source_root} (repo)",
                          f"{flat_root} (plano)" if flat_root else "sin plano")
    Path(args.md_out).parent.mkdir(parents=True, exist_ok=True)
    write_markdown(report, Path(args.md_out))
    Path(args.json_out).write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps(report["summary"], ensure_ascii=False, indent=1))
    print(f"reporte: {args.md_out} + {args.json_out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
