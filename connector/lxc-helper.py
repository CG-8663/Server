#!/usr/bin/env python3
"""Per-user Incus helper for swarm computers. Runs as the connector user: no sudo, no shell."""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

VERBS = frozenset(("status", "list", "launch", "start", "stop", "restart", "force-stop", "delete", "write-config", "read-config", "ensure-nixos-image", "guest-exec"))
ARITY = {
    "status": (0, 0),
    "list": (0, 0),
    "launch": (0, 0),
    "start": (1, 1),
    "stop": (1, 1),
    "restart": (1, 1),
    "force-stop": (1, 1),
    "delete": (1, 1),
    "write-config": (0, 0),
    "read-config": (1, 1),
    "ensure-nixos-image": (0, 0),
    "guest-exec": (0, 0),
}
GUEST_EXEC_PATHS = frozenset((
    "bash",
    "loginctl",
    "runuser",
    "/bin/sh",
    "/bin/bash",
    "/run/current-system/sw/bin/bash",
))
NIXOS_GUEST_MOUNT = "/modc/nixos-config"
NIXOS_CONFIG_MAX = 512 * 1024
MODC_NIXOS_ALIAS = "modc/nixos"
MODC_NIXOS_INCUS_URL = (
    "https://github.com/MyOwnDataCenter/app-store/releases/download/nixos-v24.11.0/"
    "modc-nixos-24.11-amd64.incus.tar.xz"
)
MODC_NIXOS_INCUS_SHA256 = "14bfa0cf8e93d4519afd25cef81ba8632fe55fb05e7f46ff3f40509b48d98b4a"
NAME = re.compile(r"^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$")
SETUP = "machines-add-lxc"
CHECKSUM_MESSAGE = "The image didn’t match its checksum"


class HelperError(Exception):
    def __init__(self, message):
        super().__init__(message)
        self.message = message


def default_run(cmd, args, input=None, timeout=120):
    env = dict(os.environ)
    env["LC_ALL"] = "C"
    try:
        kw = {"capture_output": True, "text": True, "timeout": timeout, "env": env}
        if input is None:
            kw["stdin"] = subprocess.DEVNULL
        else:
            kw["input"] = input
        r = subprocess.run([cmd, *args], **kw)
    except FileNotFoundError:
        raise HelperError("%s is not installed" % cmd)
    except subprocess.TimeoutExpired:
        raise HelperError("%s took too long" % cmd)
    if r.returncode:
        err = (r.stderr or r.stdout or "%s failed" % cmd).strip().split("\n")[-1]
        raise HelperError(err[:300])
    return r.stdout or ""


def incus_path():
    return shutil.which("incus") or "incus"


def status_report(run=None):
    run = run or default_run
    incus = incus_path()
    try:
        out = run(incus, ["query", "/1.0"], timeout=10)
        info = json.loads(out) if out.strip() else {}
        env = info.get("environment") or {}
        return json.dumps(
            {
                "available": True,
                "version": env.get("server_version"),
                "project": env.get("project"),
            }
        )
    except HelperError as e:
        text = e.message or ""
        if "not installed" in text:
            reason = "Incus isn’t installed on this computer yet."
        elif re.search(r"permission denied", text, re.I):
            reason = "This account can’t reach Incus yet. Run the setup below again."
        elif re.search(r"no such file|connection refused|unix\.socket", text, re.I):
            reason = "Incus is installed but its per-user service isn’t running."
        else:
            reason = text or "Incus isn’t ready on this computer."
        return json.dumps({"available": False, "reason": reason, "setupCommand": SETUP})
    except (json.JSONDecodeError, TypeError, ValueError):
        return json.dumps({"available": True, "version": None, "project": None})


def list_containers(run=None):
    run = run or default_run
    incus = incus_path()
    out = run(incus, ["list", "--format", "json"], timeout=20)
    try:
        rows = json.loads(out)
    except (json.JSONDecodeError, TypeError):
        raise HelperError("Incus gave a list this helper couldn’t read")
    if not isinstance(rows, list):
        rows = []
    return json.dumps([c for c in rows if isinstance(c, dict) and c.get("type") == "container"])


def valid_name(name):
    if not isinstance(name, str) or not NAME.match(name):
        raise HelperError("That container name isn’t valid")


def configs_home():
    base = os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")
    return os.path.join(base, "omarchy-connector", "nixos-configs")


def inside(path, root):
    path = os.path.realpath(path)
    root = os.path.realpath(root)
    return path == root or path.startswith(root + os.sep)


def require_inside(path, root):
    real = os.path.realpath(path)
    if not inside(real, root):
        raise HelperError("That path isn’t allowed")
    return real


def config_root(name):
    valid_name(name)
    home = configs_home()
    os.makedirs(home, mode=0o700, exist_ok=True)
    root = os.path.join(home, name)
    os.makedirs(root, mode=0o700, exist_ok=True)
    return require_inside(root, home)


def write_nixos_config(run=None, body=None):
    run = run or default_run
    if not isinstance(body, dict):
        raise HelperError("Unknown action")
    if set(body) - {"name", "configuration", "cacheConf"}:
        raise HelperError("Unexpected field")
    name = body.get("name")
    valid_name(name)
    root = config_root(name)
    configuration = body.get("configuration")
    if configuration is not None:
        if not isinstance(configuration, str):
            raise HelperError("Unknown action")
        if "\0" in configuration:
            raise HelperError("The configuration can’t contain null bytes")
        if len(configuration) > NIXOS_CONFIG_MAX:
            raise HelperError("That configuration is too large (512 KB max)")
        if configuration and not configuration.endswith("\n"):
            configuration += "\n"
        cfg_path = require_inside(os.path.join(root, "configuration.nix"), root)
        fd = os.open(cfg_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(configuration)
    cache_conf = body.get("cacheConf")
    cache_path = os.path.join(root, "nix-cache.conf")
    if cache_conf is not None:
        if not isinstance(cache_conf, str):
            raise HelperError("Unknown action")
        if cache_conf.strip():
            text = cache_conf if cache_conf.endswith("\n") else cache_conf + "\n"
            require_inside(cache_path, root)
            fd = os.open(cache_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(text)
        elif os.path.isfile(cache_path):
            os.remove(cache_path)
    return json.dumps({"ok": True, "path": root})


def read_nixos_config(name=None):
    valid_name(name)
    home = configs_home()
    cfg_path = os.path.join(home, name, "configuration.nix")
    if not os.path.isfile(cfg_path):
        return json.dumps({"config": "", "present": False})
    require_inside(cfg_path, home)
    with open(cfg_path, encoding="utf-8") as fh:
        return json.dumps({"config": fh.read(), "present": True})


def alias_present(run, alias):
    incus = incus_path()
    out = run(incus, ["image", "list", alias, "--format", "json"], timeout=30)
    try:
        rows = json.loads(out)
    except (json.JSONDecodeError, TypeError):
        return False
    return isinstance(rows, list) and len(rows) > 0


def file_sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def ensure_nixos_image(run=None, body=None):
    """Download the MODC Incus bundle if needed and alias it as modc/nixos."""
    run = run or default_run
    if isinstance(body, dict) and set(body) - {"url", "sha256"}:
        raise HelperError("Unexpected field")
    # Body may echo the pin for older servers; never accept another address.
    if isinstance(body, dict) and body.get("url") not in (None, "", MODC_NIXOS_INCUS_URL):
        raise HelperError("That image address isn’t allowed")
    if alias_present(run, MODC_NIXOS_ALIAS):
        return json.dumps({"ok": True, "alias": MODC_NIXOS_ALIAS, "imported": False})
    import tempfile
    import urllib.request
    work = tempfile.mkdtemp(prefix="modc-nixos-image-")
    try:
        bundle = os.path.join(work, "bundle.incus.tar.xz")
        # stdlib download; Incus import needs the extracted squashfs + metadata.
        with urllib.request.urlopen(MODC_NIXOS_INCUS_URL, timeout=600) as resp, open(bundle, "wb") as fh:
            while True:
                chunk = resp.read(1024 * 1024)
                if not chunk:
                    break
                fh.write(chunk)
        if file_sha256(bundle) != MODC_NIXOS_INCUS_SHA256:
            raise HelperError(CHECKSUM_MESSAGE)
        run("tar", ["-xJf", bundle, "-C", work], timeout=120)
        work_real = os.path.realpath(work)
        squash = None
        meta = None
        for name in os.listdir(work):
            if name in (".", "..") or "/" in name or "\\" in name or name.startswith(".."):
                raise HelperError("The MODC NixOS image bundle isn’t valid")
            path = os.path.join(work, name)
            if not inside(path, work_real):
                raise HelperError("The MODC NixOS image bundle isn’t valid")
            if os.path.islink(path):
                raise HelperError("The MODC NixOS image bundle isn’t valid")
            if name.endswith(".squashfs"):
                squash = path
            elif name.endswith(".tar.xz") and "metadata" in name:
                meta = path
            elif name.endswith(".tar.xz") and name != "bundle.incus.tar.xz":
                meta = meta or path
        if not squash or not meta:
            raise HelperError("The MODC NixOS image bundle didn’t contain a squashfs and metadata")
        run(
            incus_path(),
            ["image", "import", squash, meta, "--alias", MODC_NIXOS_ALIAS],
            timeout=10 * 60,
        )
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return json.dumps({"ok": True, "alias": MODC_NIXOS_ALIAS, "imported": True})


def launch_containers(run=None, body=None):
    run = run or default_run
    incus = incus_path()
    if not isinstance(body, dict):
        raise HelperError("Unknown action")
    name = body.get("name")
    source = body.get("source")
    configs = body.get("configs") or []
    disk = body.get("diskGiB", 8)
    valid_name(name)
    if not isinstance(source, str) or not source or len(source) > 200:
        raise HelperError("Pick a system from the library")
    if not isinstance(configs, list):
        raise HelperError("Unknown action")
    try:
        disk_gib = int(disk)
    except (TypeError, ValueError):
        raise HelperError("Use 1 to 4096 GB of disk")
    if disk_gib < 1 or disk_gib > 4096:
        raise HelperError("Use 1 to 4096 GB of disk")
    args = ["launch", source, name]
    for cfg in configs:
        if not isinstance(cfg, str) or not cfg or len(cfg) > 200:
            raise HelperError("Unknown action")
        args.extend(["--config", cfg])
    args.extend(["--device", "root,size=%dGiB" % disk_gib])
    run(incus, args, timeout=20 * 60)
    if body.get("nixosShare"):
        share_dir = config_root(name)
        os.makedirs(share_dir, mode=0o700, exist_ok=True)
        run(
            incus,
            [
                "config",
                "device",
                "add",
                name,
                "modc-nixos-config",
                "disk",
                "source=" + share_dir,
                "path=" + NIXOS_GUEST_MOUNT,
                "readonly=true",
            ],
            timeout=120,
        )
    return json.dumps({"name": name})


def power_verb(run, verb, name):
    valid_name(name)
    incus = incus_path()
    if verb == "force-stop":
        run(incus, ["stop", name, "--force"], timeout=120)
        return json.dumps({"ok": True})
    timeout = 90 if verb == "restart" else 120
    extra = ["--timeout", "60"] if verb in ("stop", "restart") else []
    run(incus, [verb, name, *extra], timeout=timeout)
    return json.dumps({"ok": True})


def guest_exec(run=None, body=None):
    """incus exec of one allowlisted program. The caller names the program; this is not a shell."""
    run = run or default_run
    if not isinstance(body, dict) or set(body) - {"name", "path", "args", "input"}:
        raise HelperError("Unknown action")
    name = body.get("name")
    valid_name(name)
    path = body.get("path")
    if path not in GUEST_EXEC_PATHS:
        raise HelperError("Unknown action")
    args = body.get("args") or []
    if not isinstance(args, list) or len(args) > 32:
        raise HelperError("Unknown action")
    clean = []
    for arg in args:
        if not isinstance(arg, str) or "\0" in arg or len(arg) > 200_000:
            raise HelperError("Unknown action")
        clean.append(arg)
    raw = body.get("input", None)
    if raw is not None and (not isinstance(raw, str) or "\0" in raw or len(raw) > 1_000_000):
        raise HelperError("Unknown action")
    run(incus_path(), ["exec", name, "--", path, *clean], input=raw, timeout=600)
    return json.dumps({"ok": True})


def delete_container(run=None, name=None):
    run = run or default_run
    valid_name(name)
    run(incus_path(), ["delete", name, "--force"], timeout=120)
    return json.dumps({"ok": True})


def main():
    if len(sys.argv) < 2 or sys.argv[1] not in VERBS:
        sys.stderr.write("Unknown action\n")
        return 2
    verb = sys.argv[1]
    lo, hi = ARITY[verb]
    pos = sys.argv[2 : 2 + hi]
    if len(pos) < lo:
        sys.stderr.write("Unknown action\n")
        return 2
    body = None
    if verb in ("launch", "write-config", "ensure-nixos-image", "guest-exec"):
        raw = sys.stdin.read()
        try:
            body = json.loads(raw) if raw.strip() else {}
        except json.JSONDecodeError:
            sys.stderr.write("Unknown action\n")
            return 2
    try:
        if verb == "status":
            sys.stdout.write(status_report())
        elif verb == "list":
            sys.stdout.write(list_containers())
        elif verb == "ensure-nixos-image":
            sys.stdout.write(ensure_nixos_image(body=body))
        elif verb == "launch":
            sys.stdout.write(launch_containers(body=body))
        elif verb == "write-config":
            sys.stdout.write(write_nixos_config(body=body))
        elif verb == "read-config":
            sys.stdout.write(read_nixos_config(name=pos[0]))
        elif verb == "guest-exec":
            sys.stdout.write(guest_exec(body=body))
        elif verb == "delete":
            sys.stdout.write(delete_container(name=pos[0]))
        else:
            sys.stdout.write(power_verb(default_run, verb, pos[0]))
    except HelperError as e:
        sys.stderr.write(e.message + "\n")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())