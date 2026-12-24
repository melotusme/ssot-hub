"""Fixed Unix endpoint for an explicit PanePals target. Requests arrive via stdin."""

import hashlib
import json
import os
import platform
import plistlib
import re
import shutil
import subprocess
import sys
import time
import zipfile
from pathlib import Path

home = Path.home()
mac = sys.platform == "darwin"
base = home / (
    "Library/Application Support/PanePals" if mac else ".local/share/panepals"
)
app = home / "Applications/PanePals.app" if mac else base / "panepals.py"


def run(*cmd):
    subprocess.run(
        cmd,
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=75,
    )


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def file_digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024**2), b""):
            h.update(chunk)
    return h.hexdigest()


def regular(path):
    for part in (path, *path.parents):
        if part.is_symlink():
            raise ValueError("link")
        if part == home:
            break
    return path.is_file()


def version():
    if not app.exists():
        return ""
    if mac:
        with (app / "Contents/Info.plist").open("rb") as f:
            return plistlib.load(f)["CFBundleShortVersionString"]
    return re.search(r'(?m)^VERSION\s*=\s*["\x27]([0-9.]+)', app.read_text())[1]


def running():
    if mac:
        lines = subprocess.check_output(
            ["ps", "-U", str(os.getuid()), "-o", "pid=,comm="], text=True
        )
        return [
            int(p)
            for p, name in (line.strip().split(None, 1) for line in lines.splitlines())
            if name == str(app / "Contents/MacOS/PanePals")
        ]
    ids = []
    for path in Path("/proc").glob("[0-9]*/cmdline"):
        try:
            if path.stat().st_uid == os.getuid() and path.read_bytes().split(b"\x00")[
                1:2
            ] == [os.fsencode(app)]:
                ids.append(int(path.parent.name))
        except OSError:
            pass
    return ids


def apply(req, stage):
    archive = stage / "changes.zip"
    if file_digest(archive) != req["archive"]:
        raise ValueError("archive")
    program = req["program"]
    if program:
        package = stage / program
        if sha(package) != req["digest"]:
            raise ValueError("package")
        if mac:
            run("/usr/bin/ditto", "-x", "-k", package, stage)
            fresh = stage / app.name
            run("/usr/bin/codesign", "--verify", "--deep", "--strict", fresh)
            with (fresh / "Contents/Info.plist").open("rb") as f:
                if plistlib.load(f)["CFBundleShortVersionString"] != req["latest"]:
                    raise ValueError("version")
        else:
            run("tar", "xzf", package, "-C", stage)
    with zipfile.ZipFile(archive) as z:
        if set(z.namelist()) != set(req["delta"]):
            raise ValueError("manifest")
        # Recheck the exact files that will be overwritten after transport.
        for name, previous in req["delta"].items():
            path = base / name
            if (sha(path) if regular(path) else None) != previous:
                raise ValueError("changed")
        if version() != req["installed"]:
            raise ValueError("changed")
        active = running()
        if bool(active) != req["running"]:
            raise ValueError("changed")
        unit = None
        if active:
            if not mac:
                for service in ("panepals.service", "panepals-desktop.service"):
                    if (
                        subprocess.call(
                            ["systemctl", "--user", "is-active", "--quiet", service]
                        )
                        == 0
                    ):
                        unit = service
                        run("systemctl", "--user", "stop", unit)
                        break
            for pid in set(active).intersection(running()):
                os.kill(pid, 15)
            for _ in range(40):
                if not running():
                    break
                time.sleep(0.2)
            if running():
                raise ValueError("busy")
        try:
            if program:
                if mac:
                    app.parent.mkdir(exist_ok=True)
                    previous = stage / "previous.app"
                    if app.exists():
                        app.rename(previous)
                    try:
                        fresh.rename(app)
                    except Exception:
                        if previous.exists():
                            previous.rename(app)
                        raise
                else:
                    run("bash", stage / "install-linux.sh")
                    if sha(app) != sha(stage / "panepals.py"):
                        raise ValueError("install")
            for name in req["delta"]:
                path = base / name
                path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
                scratch = stage / "next-file"
                scratch.write_bytes(z.read(name))
                scratch.chmod(0o600)
                scratch.replace(path)
        finally:
            if active:
                if mac:
                    run("/usr/bin/open", "-g", app)
                elif unit == "panepals.service":
                    run("systemctl", "--user", "start", unit)
                else:
                    run(
                        "systemd-run",
                        "--user",
                        "--quiet",
                        "--collect",
                        "--unit=panepals-desktop",
                        "/usr/bin/python3",
                        app,
                    )
                time.sleep(2)
                if not running():
                    raise ValueError("restart")


def main(req):
    if req["platform"] != ("mac" if mac else "linux") or platform.system() not in (
        "Darwin",
        "Linux",
    ):
        raise ValueError("platform")
    regular(app)
    if req.get("stage"):
        if not re.fullmatch(
            r"(?:Library/Caches|[.]cache)/ssot-pp-[0-9a-f]{32}", req["stage"]
        ):
            raise ValueError("stage")
        stage = home / req["stage"]
        regular(stage)
        if req["mode"] == "prepare":
            stage.mkdir(mode=0o700, parents=True)
        elif req["mode"] == "clean":
            if stage.exists():
                shutil.rmtree(stage)
        else:
            apply(req, stage)
        return {}
    result = {}
    for name in req["files"]:
        path = base / name
        if regular(path):
            result[name] = sha(path)
    return {
        "installed": version(),
        "files": result,
        "running": bool(running()),
        "free": shutil.disk_usage(home).free,
    }


if __name__ == "__main__":
    print(json.dumps(main(json.load(sys.stdin))))
