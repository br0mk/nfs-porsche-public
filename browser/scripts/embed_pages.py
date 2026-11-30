"""Put the English pages (deployment/english.json, made by deployment/translate.py from the game's
recon/host/web) and the UI dictionaries (deployment/locales.json) into deployment/game-worker.mjs,
where the Worker serves and translates them. Only the two `const english = ...;` and
`const locales = ...;` lines change. --check: exit 1 if the Worker is not up to date."""
import json, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
worker = ROOT / 'deployment/game-worker.mjs'


def line(name, value):
    return f'const {name} = {json.dumps(value, ensure_ascii=False)};'


def embed(text, name, value):
    lines = text.split('\n')
    hits = [i for i, l in enumerate(lines) if l.startswith(f'const {name} = ')]
    if len(hits) != 1:
        raise SystemExit(f'{name}: {len(hits)} lines in {worker}')
    lines[hits[0]] = line(name, value)
    return '\n'.join(lines)


old = worker.read_text()
new = embed(old, 'english', json.loads((ROOT / 'deployment/english.json').read_text()))
new = embed(new, 'locales', json.loads((ROOT / 'deployment/locales.json').read_text()))
if '--check' in sys.argv:
    print('up to date' if new == old else 'NOT up to date')
    sys.exit(0 if new == old else 1)
worker.write_text(new)
print('embedded', 'changed' if new != old else 'unchanged')
