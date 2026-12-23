#!/usr/bin/env python3
"""Builds dist/universal-dark-mode-<version>.zip from ./extension (the file to attach to a GitHub release)."""
import json, os, zipfile
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
EXT = os.path.join(ROOT, 'extension')
version = json.load(open(os.path.join(EXT, 'manifest.json'), encoding='utf8'))['version']
os.makedirs(os.path.join(ROOT, 'dist'), exist_ok=True)
out = os.path.join(ROOT, 'dist', f'universal-dark-mode-{version}.zip')
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for d, dirs, files in os.walk(EXT):
        dirs[:] = sorted(x for x in dirs if x not in ('node_modules', '.git'))
        for f in sorted(files):
            if f in ('.DS_Store', 'Thumbs.db'): continue
            p = os.path.join(d, f)
            z.write(p, os.path.relpath(p, EXT))  # manifest.json at the zip root, as Chrome expects
print('built', out)

# --- verify the archive we just wrote ---
with zipfile.ZipFile(out) as z:
    assert z.testzip() is None, 'corrupt zip'
    names = z.namelist()
    assert 'manifest.json' in names, 'manifest.json must be at the zip root'
    bad = [n for n in names if n.split('/')[0] in ('dev', 'docs', '.github', 'node_modules') or n.endswith(('.md', '.map', '.py'))]
    assert not bad, f'non-runtime files in extension zip: {bad}'
    m = json.loads(z.read('manifest.json'))
    refs = list(m['icons'].values()) + list(m['action']['default_icon'].values()) + [m['action']['default_popup'], m['background']['service_worker'], m['options_ui']['page']] + [j for c in m['content_scripts'] for j in c['js']]
    missing = [r for r in refs if r not in names]
    assert not missing, f'manifest references missing from zip: {missing}'
    print(f'verified: {len(names)} files, manifest.json at root, version {m["version"]}, all manifest references present')
