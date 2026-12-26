"""Repunta redirects cuyo destino ya no existe hacia la copia superviviente."""
from __future__ import annotations

import json
import re
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SAMPLERS = REPO / "samplers"
REDIRECTS = REPO / "js" / "sampler-redirects.js"

HEADER = """/**
 * Rutas viejas de samplers mapeadas al archivo actual, para que los kits
 * guardados en localStorage sigan sonando. Generado por scripts/ - no editar.
 */

export const SAMPLER_REDIRECTS = {"""


def main() -> int:
    files = {p.name for p in SAMPLERS.iterdir() if p.is_file()}
    text = REDIRECTS.read_text(encoding="utf-8")
    pairs = re.findall(r'^\s{2}"((?:[^"\\]|\\.)*)":\s*"((?:[^"\\]|\\.)*)",?$', text, re.M)
    mapping = {a.replace("\\\\", "/"): b.replace("\\\\", "/") for a, b in pairs}

    fixed, dropped = 0, 0
    out: dict[str, str] = {}
    for old, target in mapping.items():
        if target in files:
            out[old] = target
            continue
        # El destino desaparecio: buscar la copia sin sufijo " (n)".
        base = re.sub(r" \(\d+\)(\.[^.]+)$", r"\1", target)
        if base in files:
            out[old] = base
            fixed += 1
        else:
            dropped += 1  # no hay a donde apuntar

    lines = [HEADER]
    for old, target in sorted(out.items()):
        if old != target:
            lines.append(f"  {json.dumps(old, ensure_ascii=False)}: {json.dumps(target, ensure_ascii=False)},")
    lines += ["};", ""]
    REDIRECTS.write_text("\n".join(lines), encoding="utf-8")

    print(f"redirects: {len(mapping)} -> {len(out)}")
    print(f"repuntados: {fixed}   descartados: {dropped}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
