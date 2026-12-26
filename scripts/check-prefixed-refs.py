"""Avisa si js/*.js referencia nombres con prefijo ' - ' (se romperian al renombrar)."""
from __future__ import annotations

import re
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SAMPLERS = REPO / "samplers"
AUDIO = r"\.(?:wav|mp3|WAV|MP3)"


def main() -> int:
    prefixed = {p.name for p in SAMPLERS.iterdir() if p.is_file() and " - " in p.name}
    hits: list[tuple[str, str]] = []

    for js in sorted((REPO / "js").glob("*.js")):
        if js.name == "sampler-redirects.js":
            continue  # ahi las claves viejas son correctas
        text = js.read_text(encoding="utf-8", errors="ignore")
        for ref in set(re.findall(rf"['\"]([^'\"]+{AUDIO})['\"]", text)):
            name = ref.rsplit("/", 1)[-1]
            if name in prefixed:
                hits.append((js.name, name))

    print(f"archivos con prefijo: {len(prefixed)}")
    print(f"referencias en codigo que se romperian: {len(hits)}")
    for js, name in hits[:25]:
        print(f"  {js}: {name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
