"""Devuelve a los samplers su nombre original; si choca, agrega (2), (3)...

Regla del usuario: nunca cambiar el nombre salvo que ya exista otro igual.

- "BATERIA DD07 - 3.wav"  ->  "3.wav"     (si "3.wav" esta libre)
- "BATERIA DD07 - 3.wav"  ->  "3 (2).wav" (si "3.wav" ya lo usa otro)

Trabaja sobre samplers/ y actualiza js/sampler-redirects.js. Dry run por defecto.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SAMPLERS = REPO / "samplers"
REDIRECTS = REPO / "js" / "sampler-redirects.js"

HEADER = """/**
 * Rutas viejas de samplers mapeadas al archivo actual, para que los kits
 * guardados en localStorage sigan sonando. Generado por scripts/ - no editar.
 */

export const SAMPLER_REDIRECTS = {"""


def load_redirects() -> dict[str, str]:
    if not REDIRECTS.is_file():
        return {}
    text = REDIRECTS.read_text(encoding="utf-8")
    pairs = re.findall(r'^\s{2}"((?:[^"\\]|\\.)*)":\s*"((?:[^"\\]|\\.)*)",?$', text, re.M)
    return {a.replace("\\\\", "/"): b.replace("\\\\", "/") for a, b in pairs}


def save_redirects(mapping: dict[str, str]) -> None:
    lines = [HEADER]
    for old, new in sorted(mapping.items()):
        if old != new:
            lines.append(f"  {json.dumps(old, ensure_ascii=False)}: {json.dumps(new, ensure_ascii=False)},")
    lines += ["};", ""]
    REDIRECTS.write_text("\n".join(lines), encoding="utf-8")


def free_name(base: str, ext: str, taken: set[str]) -> str:
    """base + .ext, o base (2).ext, base (3).ext... hasta encontrar libre."""
    candidate = f"{base}{ext}"
    if candidate.lower() not in taken:
        return candidate
    n = 2
    while True:
        candidate = f"{base} ({n}){ext}"
        if candidate.lower() not in taken:
            return candidate
        n += 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()

    names = sorted(p.name for p in SAMPLERS.iterdir() if p.is_file())
    taken = {n.lower() for n in names}

    plan: list[tuple[str, str]] = []
    for name in names:
        if " - " not in name:
            continue
        # "Carpeta - nombre.wav" -> "nombre.wav"
        original = name.split(" - ", 1)[1]
        stem, dot, ext = original.rpartition(".")
        if not dot:
            stem, ext = original, ""
        suffix = f".{ext}" if ext else ""
        taken.discard(name.lower())
        target = free_name(stem, suffix, taken)
        taken.add(target.lower())
        plan.append((name, target))

    print(f"archivos con prefijo de carpeta: {len(plan)}")
    print(f"quedaran con (2) por choque: {sum(1 for _, t in plan if ' (' in t)}")
    for old, new in plan[:12]:
        print(f"  {old}  ->  {new}")

    if not args.apply:
        print("\nDry run. Usa --apply.")
        return 0

    renames: dict[str, str] = {}
    for old, new in plan:
        src, dest = SAMPLERS / old, SAMPLERS / new
        if dest.exists():
            print(f"existe, se omite: {new}", file=sys.stderr)
            continue
        src.rename(dest)
        renames[old] = new

    redirects = load_redirects()
    for key, target in list(redirects.items()):
        if target in renames:
            redirects[key] = renames[target]
    for old, new in renames.items():
        redirects[old] = new
    save_redirects(redirects)

    print(f"\nrenombrados: {len(renames)}   redirects: {len(redirects)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
