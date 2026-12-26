"""Valida que toda ruta de sampler citada en js/*.js exista en samplers/."""
from __future__ import annotations

import re
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SAMPLERS = REPO / "samplers"
AUDIO = r"\.(?:wav|mp3|WAV|MP3|aif|AIF)"


def main() -> int:
    lower = {p.name.lower() for p in SAMPLERS.iterdir() if p.is_file()}
    total, dead = 0, []

    for js in sorted((REPO / "js").glob("*.js")):
        if js.name == "sampler-redirects.js":
            continue
        text = js.read_text(encoding="utf-8", errors="ignore")
        for ref in set(re.findall(rf"['\"]([^'\"]+{AUDIO})['\"]", text)):
            total += 1
            if ref.rsplit("/", 1)[-1].lower() not in lower:
                dead.append((js.name, ref))

    print(f"referencias: {total}   inexistentes: {len(dead)}")
    for js, ref in dead[:20]:
        print(f"  {js}: {ref}")
    return 1 if dead else 0


if __name__ == "__main__":
    raise SystemExit(main())
