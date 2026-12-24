"""macOS control plane. Only public program coordinates go to GitHub."""

import base64
import concurrent.futures
import hashlib
import json
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import uuid
import zipfile
import zlib
from pathlib import Path

REPO = "melotusme/PanePals"
APP = {
    "mac": "PanePals-macOS.zip",
    "linux": "PanePals-linux.tar.gz",
    "windows": "PanePals-windows-x64.exe",
}
PUBLIC_KEY = b"""-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAO3q9VcGeLhISq6MHf1P6JCcZA1VCFyGPXfO41F8RDUE=
-----END PUBLIC KEY-----
"""
SSH = [
    "-oBatchMode=yes",
    "-oStrictHostKeyChecking=yes",
    "-oConnectTimeout=8",
    "-oClearAllForwardings=yes",
    "-oForwardAgent=no",
    "-oForwardX11=no",
    "-oServerAliveInterval=12",
    "-oServerAliveCountMax=3",
]


class Problem(Exception):
    pass


FAILURES = (
    Problem,
    OSError,
    ValueError,
    TypeError,
    KeyError,
    subprocess.SubprocessError,
    zipfile.BadZipFile,
)


def require(ok, reason):
    if not ok:
        raise Problem(reason)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def file_digest(path):
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024**2), b""):
            h.update(chunk)
    return h.hexdigest()


def digest(obj):
    return sha(json.dumps(obj, sort_keys=True).encode())


def run(args, payload=None, timeout=60):
    return subprocess.run(
        args, input=payload, capture_output=True, timeout=timeout, check=True
    ).stdout


def version(text):
    require(re.fullmatch(r"\d+\.\d+\.\d+", text), "release")
    return tuple(map(int, text.split(".")))


def load(config):
    cfg = json.loads(Path(config).read_bytes())
    seen = set()
    for target in cfg["targets"]:
        require(set(target) <= {"label", "platform", "alias", "jump"}, "config")
        for key in ("alias", "jump"):
            if key in target:
                require(
                    re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,62}", target[key]), "config"
                )
        alias = target["alias"].lower()
        require(
            target["label"] and target["platform"] in APP and alias not in seen,
            "config",
        )
        require(
            alias != "local"
            or (
                target["alias"] == "local"
                and target["platform"] == "mac"
                and "jump" not in target
            ),
            "config",
        )
        seen.add(alias)
    require(0 < len(seen) <= 100, "config")
    return cfg


def collect(cfg):
    """Only declared characters and recognized, complete pack formats are transferable."""
    result = {}
    styles = Path(cfg["styles"])
    packs = Path(cfg["packs"])
    require(cfg["ids"] and not packs.is_symlink() and not styles.is_symlink(), "source")
    require(all(isinstance(i, str) for i in cfg["ids"]), "source")
    require(len({i.lower() for i in cfg["ids"]}) == len(cfg["ids"]), "source")
    required = {
        "pet.json",
        "spritesheet.webp",
        *(str(n) + ".png" for n in range(24)),
        *cfg["required"],
    }
    groups = [("Packs", packs)]
    for path in sorted(styles.iterdir()):
        if path.name.startswith("."):
            continue
        require(
            path.is_dir()
            and not path.is_symlink()
            and re.fullmatch(r"[a-z0-9_-]+", path.name),
            "source",
        )
        groups.append(("Styles/" + path.name, path))
    for prefix, root in groups:
        for key in cfg["ids"]:
            require(re.fullmatch(r"[a-zA-Z0-9_-]+", key), "source")
            folder = root / key
            require(folder.is_dir() and not folder.is_symlink(), "source")
            files = {
                item.name: item
                for item in folder.iterdir()
                if not item.name.startswith(".")
            }
            require(required <= files.keys(), "source")
            for name, path in files.items():
                require(
                    path.is_file()
                    and not path.is_symlink()
                    and 0 < path.stat().st_size <= 16 << 20,
                    "source",
                )
                raw = path.read_bytes()
                if name == "pet.json":
                    require(
                        len(raw) <= 65536 and json.loads(raw)["id"] == key, "source"
                    )
                elif name == "spritesheet.webp":
                    require(raw.startswith(b"RIFF") and raw[8:12] == b"WEBP", "source")
                else:
                    require(
                        re.fullmatch(
                            r"(?:[0-9]+|(?:hop|cel)-[a-z0-9-]+|slide|scoot|play|baji|taiji(?:-[ab])?)\.png",
                            name,
                        )
                        and raw.startswith(b"\x89PNG\r\n\x1a\n")
                        and raw[-8:] == b"IEND\xaeB\x60\x82",
                        "source",
                    )
                result[f"{prefix}/{key}/{name}"] = (path, sha(raw), len(raw))
    return result


def releases():
    # GETs have fixed endpoints. No SSH target, file path or pack data is an argument.
    latest = json.loads(
        run(["gh", "api", "repos/" + REPO + "/releases/latest"], timeout=18)
    )
    tag = latest["tag_name"]
    require(
        tag.startswith("v") and not latest["prerelease"] and not latest["draft"],
        "release",
    )
    version(tag[1:])
    hashes = {a["name"]: a.get("digest") for a in latest["assets"]}
    for name in [*APP.values(), "update.json"]:
        require(re.fullmatch(r"sha256:[a-f0-9]{64}", hashes.get(name) or ""), "release")
    history = {hashes[APP["windows"]][7:]: tag[1:]}
    try:
        for release in json.loads(
            run(["gh", "api", "repos/" + REPO + "/releases?per_page=30"], timeout=18)
        ):
            if not re.fullmatch(r"v\d+\.\d+\.\d+", release["tag_name"]):
                continue
            for item in release["assets"]:
                if item["name"] == APP["windows"] and item.get("digest"):
                    history.setdefault(item["digest"][7:], release["tag_name"][1:])
    except FAILURES:
        # Without an exact previous hash the Windows version stays unknown.
        return tag[1:], hashes, history
    return tag[1:], hashes, history


def fetch(cfg, directory, latest, hashes, name):
    require(name in [*APP.values(), "update.json"], "release")
    output = directory / name
    cached = Path(cfg["cache"]) / name
    expected = hashes[name][7:]
    if (
        cached.is_file()
        and not cached.is_symlink()
        and sha(cached.read_bytes()) == expected
    ):
        shutil.copyfile(cached, output)
    else:
        run(
            [
                "gh",
                "release",
                "download",
                "v" + latest,
                "-R",
                REPO,
                "-p",
                name,
                "-D",
                str(directory),
            ],
            timeout=150,
        )
    require(sha(output.read_bytes()) == expected, "release")
    return output


def program(cfg, temp, latest, hashes, name):
    require(latest, "release")
    index = json.loads(fetch(cfg, temp, latest, hashes, "update.json").read_bytes())
    require(index["version"] == latest, "release")
    package = fetch(cfg, temp, latest, hashes, name)
    meta = index["assets"][name]
    require(meta["sha256"] == sha(package.read_bytes()), "release")
    (temp / "pub").write_bytes(PUBLIC_KEY)
    (temp / "sig").write_bytes(base64.b64decode(meta["signature"], validate=True))
    (temp / "msg").write_text(name + "\n" + latest + "\n" + meta["sha256"])
    run(
        [
            "openssl",
            "pkeyutl",
            "-verify",
            "-pubin",
            "-rawin",
            "-inkey",
            str(temp / "pub"),
            "-in",
            str(temp / "msg"),
            "-sigfile",
            str(temp / "sig"),
        ]
    )
    return package


def win_command(script):
    compressed = base64.b64encode(zlib.compress(script.encode())[2:-4]).decode()
    launch = (
        "$s=[IO.MemoryStream]::new([Convert]::FromBase64String('" + compressed + "'));"
        "$z=[IO.Compression.DeflateStream]::new($s,[IO.Compression.CompressionMode]::Decompress);"
        "& ([scriptblock]::Create([IO.StreamReader]::new($z).ReadToEnd()))"
    )
    return (
        "powershell.exe -NoProfile -NonInteractive -EncodedCommand "
        + base64.b64encode(launch.encode("utf-16le")).decode()
    )


def route(target):
    return SSH + (["-J", target["jump"]] if target.get("jump") else [])


def peer(target, data, scripts):
    data["platform"] = target["platform"]
    if target["alias"] == "local":
        command = ["/usr/bin/python3", "-I", "-c", scripts["unix"]]
    else:
        remote = (
            win_command(scripts["windows"])
            if target["platform"] == "windows"
            else ("/usr/bin/python3 -I -c " + shlex.quote(scripts["unix"]))
        )
        command = ["/usr/bin/ssh", "-T", *route(target), "--", target["alias"], remote]
    response = run(command, json.dumps(data).encode(), timeout=150)
    return json.loads(response.decode("utf-8-sig"))


def inspect(target, sources, release, scripts):
    probe = (
        {"directories": sorted({k.rsplit("/", 1)[0] for k in sources})}
        if target["platform"] == "windows"
        else {"files": list(sources)}
    )
    current = peer(target, probe, scripts)
    latest, hashes, history = release
    installed = current["installed"]
    if installed and target["platform"] == "windows":
        installed = history.get(installed, "?")
    if installed and installed != "?":
        version(installed)
    row = dict(target)
    row.pop("jump", None)
    row.update(
        installed=installed,
        running=current["running"],
        free=current["free"],
        token=digest(
            [
                target,
                current["files"],
                current["installed"],
                current["running"],
                latest,
                hashes,
                {k: v[1] for k, v in sources.items()},
            ]
        ),
    )
    for key in ("packs", "styles"):
        delta = [
            v[2]
            for k, v in sources.items()
            if k.startswith(key.capitalize() + "/") and current["files"].get(k) != v[1]
        ]
        row[key] = len(delta)
        row[key + "Bytes"] = sum(delta)
    row["program"] = bool(
        latest
        and installed != "?"
        and (not installed or version(installed) < version(latest))
    )
    return row, current


def install(cfg, target, sources, release, scripts, change):
    before, current = inspect(target, sources, release, scripts)
    require(change["token"] == before["token"], "stale")
    latest, hashes, _ = release
    name = APP[target["platform"]] if change["program"] else ""
    require(not name or before["program"], "downgrade")
    selected = {key for key in ("packs", "styles") if change[key]}
    delta = {
        k: current["files"].get(k)
        for k, v in sources.items()
        if k.split("/")[0].lower() in selected and current["files"].get(k) != v[1]
    }
    require(name or delta, "unchanged")
    needed = (
        sum(sources[k][2] for k in delta) * 2 + ((96 if name else 0) + 24) * 1024**2
    )
    require(before["free"] > needed, "space")
    with tempfile.TemporaryDirectory(prefix="ssot-pp-") as folder:
        temp = Path(folder)
        paths = [temp / "changes.zip"]
        if name:
            try:
                paths.append(program(cfg, temp, latest, hashes, name))
            except FAILURES:
                raise Problem("release")
        with zipfile.ZipFile(paths[0], "w", allowZip64=True) as z:
            for key in delta:
                path, expected, _ = sources[key]
                require(not path.is_symlink(), "source")
                data = path.read_bytes()
                require(sha(data) == expected, "stale")
                z.writestr(key, data)
        root = {
            "mac": "Library/Caches",
            "windows": "AppData/Local/Temp",
            "linux": ".cache",
        }[target["platform"]]
        stage = root + "/ssot-pp-" + uuid.uuid4().hex
        request = {
            "stage": stage,
            "program": name,
            "latest": latest,
            "installed": current["installed"],
            "running": current["running"],
            "delta": delta,
            "archive": file_digest(paths[0]),
            "digest": hashes[name][7:] if name else "",
        }
        if target["platform"] == "windows":
            manifest = temp / "manifest.json"
            manifest.write_bytes(json.dumps(request.pop("delta")).encode())
            request["manifest"] = sha(manifest.read_bytes())
            paths.append(manifest)
        peer(target, {"mode": "prepare", "stage": stage}, scripts)
        try:
            if target["alias"] == "local":
                for path in paths:
                    shutil.copyfile(path, Path.home() / stage / path.name)
            else:
                run(
                    [
                        "/usr/bin/scp",
                        "-q",
                        *route(target),
                        *map(str, paths),
                        target["alias"] + ":" + stage + "/",
                    ],
                    timeout=1200,
                )
            peer(target, dict(request, mode="install"), scripts)
        finally:
            try:
                peer(target, {"mode": "clean", "stage": stage}, scripts)
            except FAILURES:
                raise Problem("cleanup")
    after, _ = inspect(target, sources, release, scripts)
    require(not name or after["installed"] == latest, "verify")
    require(all(not after[k] for k in selected), "verify")
    require(not before["running"] or after["running"], "restart")
    return after


def main(request):
    cfg = load(request["config"])
    scripts = request["scripts"]
    change = request.get("change")
    try:
        sources = collect(cfg)
    except FAILURES:
        raise Problem("source")
    try:
        release = releases()
    except FAILURES:
        release = ("", {}, {})
    if change:
        targets = [t for t in cfg["targets"] if t["alias"] == change["alias"]]
        require(len(targets) == 1, "target")
        return install(cfg, targets[0], sources, release, scripts, change)

    def check(target):
        try:
            return inspect(target, sources, release, scripts)[0]
        except FAILURES:
            return {
                "alias": target["alias"],
                "label": target["label"],
                "platform": target["platform"],
                "error": True,
            }

    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        rows = list(pool.map(check, cfg["targets"]))
    total = sum(k.startswith("Packs/") for k in sources)
    return {
        "latest": release[0],
        "devices": rows,
        "packs": total,
        "styles": len(sources) - total,
    }


if __name__ == "__main__":
    try:
        print(json.dumps(main(json.load(sys.stdin))))
    except Problem as e:
        print(json.dumps({"failure": str(e)}))
    except (FileNotFoundError, KeyError, json.JSONDecodeError):
        print(json.dumps({"failure": "config"}))
    except FAILURES:
        print(json.dumps({"failure": "transport"}))
