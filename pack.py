"""Package only the plugin and public documentation."""
import json
import argparse
import hashlib
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description="Package the public plugin files, optionally as a single universal bundle")
parser.add_argument('--esbuild', help='Build dist/plugin-universal.zip using this esbuild executable')
args = parser.parse_args()
manifest = json.loads((root / "plugin.json").read_text())
destination = root / "dist" / f"soda-{manifest['version']}.zip"
destination.parent.mkdir(exist_ok=True)
with ZipFile(destination, "w", compression=ZIP_DEFLATED) as archive:
    for name in ("plugin.json", "index.js", "playback.js", "discovery.js", "login-page.js", "login-verification.js", "vendor/qr-source.js", "vendor/verification-runtime.js", "vendor/LICENSE-react", "LICENSE", "THIRD_PARTY_NOTICES.md", "README.md"):
        archive.write(root / name, name)
print(destination)
if args.esbuild:
    with tempfile.TemporaryDirectory(prefix='.universal-', dir=destination.parent) as temporary:
        bundle = Path(temporary) / 'index.js'
        subprocess.run([args.esbuild, str(root / 'index.js'), '--bundle', '--format=esm', '--platform=neutral',
                        '--target=es2020', '--outfile=' + str(bundle)], check=True, cwd=root)
        with ZipFile(destination) as archive:
            payload = {name: archive.read(name) for name in archive.namelist()
                       if name in ['README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'vendor/LICENSE-react']}
        payload['plugin.json'] = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode()
        payload['index.js'] = bundle.read_bytes()
        record = {'schemaVersion': 1, 'id': manifest['id'], 'version': manifest['version'],
                  'targets': ['desktop', 'ios', 'android'],
                  'files': {name: hashlib.sha256(data).hexdigest() for name, data in payload.items()}}
        payload['UNIVERSAL.json'] = (json.dumps(record, ensure_ascii=False, indent=2) + '\n').encode()
        universal = destination.parent / 'plugin-universal.zip'
        with ZipFile(universal, 'w', compression=ZIP_DEFLATED) as archive:
            for name, data in payload.items(): archive.writestr(name, data)
        with ZipFile(universal) as archive:
            assert archive.testzip() is None
            for name, data in payload.items(): assert archive.read(name) == data
        (destination.parent / 'SHA256SUMS').write_text(hashlib.sha256(universal.read_bytes()).hexdigest() + '  plugin-universal.zip\n')
        print(universal)
