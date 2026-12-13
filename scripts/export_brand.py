"""Verify the local CinnaAssets export and refresh the declared LanDrop resources."""
from pathlib import Path
import hashlib
import json
import subprocess

root = Path(__file__).resolve().parents[1]
subprocess.run(["node", str(root / "scripts" / "cinna-icons.mjs")], check=True, cwd=root)
project = json.loads((root / "project.json").read_text("utf-8"))
source = root / project["brand"]["source"]
pin = json.loads((root / "scripts/icon-set.json").read_text("utf-8"))
destinations = [
    "resources/app.ico", "resources/icon-master.png", "docs/assets/icon.png",
    "src/assets/cinna-icon.png", "src/assets/apple-touch-icon.png", "desktop/tray.png", "desktop/app-dark.ico", "desktop/tray-dark.png",
    "src/assets/cinna-icon-dark.png", *(f"src/assets/favicon-dark-{size}.png" for size in (16, 32, 48)),
    *(f"src/assets/favicon-{size}.png" for size in (16, 32, 48)),
]
metadata = {
    "brandVersion": project["brand"]["version"], "series": project["series"],
    "projectName": project["projectName"], "developer": project["developer"],
    "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
    "icons": pin, "files": {
        name: hashlib.sha256((root / name).read_bytes()).hexdigest()
        for name in destinations
    },
}
(root / "resources/brand/manifest.json").write_text(
    json.dumps(metadata, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
)
print("Verified all LanDrop icon deliveries.")
