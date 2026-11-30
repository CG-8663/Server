#!/usr/bin/env python3
"""Per-user Incus helper for swarm computers. Runs as the connector user: no sudo, no shell."""
import base64
import hashlib
import http.client
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import zipfile
from urllib.parse import quote

VERBS = frozenset((
    "status",
    "list",
    "launch",
    "start",
    "pause",
    "stop",
    "restart",
    "force-stop",
    "delete",
    "write-config",
    "read-config",
    "ensure-nixos-image",
    "guest-exec",
    "first-setup",
    "config",
    "add-port",
    "remove-port",
    "snapshot",
    "list-dir",
    "file-tool",
    "file-stage",
    "file-chunk",
    "file-drop",
    "push-file",
    "backups",
    "backup",
    "backup-stat",
    "backup-chunk",
    "backup-put",
    "migrate-probe",
    "restore-backup",
    "delete-backup",
    "allow-backups",
    "copy",
    "publish",
    "delete-template",
    "templates",
))
ARITY = {
    "status": (0, 0),
    "list": (0, 0),
    "launch": (0, 0),
    "start": (1, 1),
    "pause": (1, 1),
    "stop": (1, 1),
    "restart": (1, 1),
    "force-stop": (1, 1),
    "delete": (1, 1),
    "write-config": (0, 0),
    "read-config": (1, 1),
    "ensure-nixos-image": (0, 0),
    "guest-exec": (0, 0),
    "first-setup": (0, 0),
    "config": (0, 0),
    "add-port": (0, 0),
    "remove-port": (0, 0),
    "snapshot": (0, 0),
    "list-dir": (0, 0),
    "file-tool": (0, 0),
    "file-stage": (0, 0),
    "file-chunk": (0, 0),
    "file-drop": (0, 0),
    "push-file": (0, 0),
    "backups": (0, 0),
    "backup": (0, 0),
    "backup-stat": (0, 0),
    "backup-chunk": (0, 0),
    "backup-put": (0, 0),
    "migrate-probe": (0, 0),
    "restore-backup": (0, 0),
    "delete-backup": (0, 0),
    "allow-backups": (0, 0),
    "copy": (0, 0),
    "publish": (0, 0),
    "delete-template": (0, 0),
    "templates": (0, 0),
}
JSON_VERBS = frozenset((
    "launch",
    "write-config",
    "ensure-nixos-image",
    "guest-exec",
    "first-setup",
    "config",
    "add-port",
    "remove-port",
    "snapshot",
    "list-dir",
    "file-tool",
    "file-stage",
    "file-chunk",
    "file-drop",
    "push-file",
    "backups",
    "backup",
    "backup-stat",
    "backup-chunk",
    "backup-put",
    "restore-backup",
    "delete-backup",
    "copy",
    "publish",
    "delete-template",
    "templates",
))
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
SNAPSHOT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$")
TEMPLATE = re.compile(r"^modc/[a-z]([a-z0-9-]{0,61}[a-z0-9])?$")
PORT_DEVICE = re.compile(r"^port-(tcp|udp)-(\d{1,5})$")
BACKUP_FILE = re.compile(r"^([a-z]([a-z0-9-]{0,61}[a-z0-9])?)--(\d{8}T\d{6}Z)\.tar\.gz$")
SSH_KEY = re.compile(
    r"^(ssh-(ed25519|rsa|dss)|ecdsa-sha2-nistp(256|384|521)|sk-(ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com) [A-Za-z0-9+/]+={0,3}( [^\r\n]*)?$"
)
TAG = re.compile(r"^[a-z0-9][a-z0-9-]{0,23}$")
FILE_LIMIT = 100 * 1024 * 1024
CONFIG_KEYS = frozenset((
    "limits.cpu",
    "limits.cpu.allowance",
    "limits.cpu.priority",
    "limits.memory",
    "limits.memory.swap",
    "boot.autostart",
    "boot.autostart.priority",
    "boot.autostart.delay",
    "security.protection.delete",
    "user.modc.notes",
    "user.modc.tags",
))
KEY_SCRIPT = "umask 077 && mkdir -p /root/.ssh && cat >> /root/.ssh/authorized_keys"
SETUP = "machines-add-lxc"
CHECKSUM_MESSAGE = "The image didn’t match its checksum"


class HelperError(Exception):
    def __init__(self, message, code=None):
        super().__init__(message)
        self.message = message
        self.code = code


def default_run(cmd, args, input=None, timeout=120, binary=False):
    env = dict(os.environ)
    env["LC_ALL"] = "C"
    try:
        kw = {"capture_output": True, "text": not binary, "timeout": timeout, "env": env}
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
        err = r.stderr or r.stdout or ("%s failed" % cmd)
        if isinstance(err, bytes):
            err = err.decode("utf-8", "replace")
        err = (err or "%s failed" % cmd).strip().split("\n")[-1]
        raise HelperError((err or "%s failed" % cmd)[:300], code=r.returncode)
    if binary:
        return r.stdout or b""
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


def require_fields(body, allowed):
    if body is None:
        body = {}
    if not isinstance(body, dict) or set(body) - allowed or "command" in body:
        raise HelperError("Unknown action")
    return body


def exec_retry(run, incus, args, stdin, attempts=8):
    last = None
    for i in range(attempts):
        try:
            return run(incus, args, input=stdin, timeout=10)
        except HelperError as e:
            last = e
            if i + 1 == attempts:
                break
            time.sleep(1.5)
    raise HelperError(last.message if last else "Couldn’t set up the container")


def check_password(password):
    if not isinstance(password, str) or len(password) < 8 or len(password) > 128 or re.search(r"[\r\n:]", password):
        raise HelperError("Use 8 to 128 characters for the root password, without line breaks or colons")


def check_ssh_key(key):
    if not isinstance(key, str) or not SSH_KEY.match(key.strip()):
        raise HelperError("That doesn’t look like an SSH public key (it starts with ssh-ed25519, ssh-rsa or ecdsa-…)")
    return key.strip()


def first_setup(run=None, body=None):
    """Root password and SSH key. Both go to incus exec on stdin, never on the command line."""
    run = run or default_run
    body = require_fields(body, {"name", "password", "sshKey"})
    name = body.get("name")
    valid_name(name)
    password = body.get("password")
    key = body.get("sshKey")
    if password is not None:
        check_password(password)
    if key is not None:
        key = check_ssh_key(key)
    incus = incus_path()
    if password:
        try:
            exec_retry(run, incus, ["exec", name, "--", "chpasswd"], "root:%s\n" % password)
        except HelperError as e:
            raise HelperError("Couldn’t set the root password: %s" % e.message)
    if key:
        try:
            exec_retry(run, incus, ["exec", name, "--", "sh", "-c", KEY_SCRIPT], key + "\n")
        except HelperError as e:
            raise HelperError("Couldn’t add the SSH key: %s" % e.message)
    return json.dumps({"ok": True})


def host_cpus():
    return os.cpu_count() or 1


def host_memory_mib():
    try:
        with open("/proc/meminfo", encoding="utf-8") as fh:
            for line in fh:
                if line.startswith("MemTotal:"):
                    return max(1, int(line.split()[1]) // 1024)
    except (OSError, ValueError, IndexError):
        return 1024 * 1024
    return 1024 * 1024


def check_config_value(key, value):
    if not isinstance(value, str) or "\0" in value:
        raise HelperError("That setting isn’t allowed")
    cap = 2000 if key == "user.modc.notes" else 400 if key == "user.modc.tags" else 64
    if len(value) > cap:
        if key == "user.modc.notes":
            raise HelperError("Keep notes under 2000 characters")
        raise HelperError("That setting is too long")
    if key != "user.modc.notes" and ("\n" in value or "\r" in value):
        raise HelperError("That setting isn’t allowed")
    if key == "limits.cpu":
        cores = host_cpus()
        if not re.fullmatch(r"\d+", value) or not (1 <= int(value) <= cores):
            raise HelperError("Use 1 to %d CPUs" % cores)
    elif key == "limits.cpu.allowance":
        match = re.fullmatch(r"(\d{1,3})%", value)
        if not match or not (5 <= int(match.group(1)) <= 100):
            raise HelperError("Use a CPU share of 5 to 100%")
    elif key == "limits.cpu.priority":
        if not re.fullmatch(r"\d+", value) or not (0 <= int(value) <= 10):
            raise HelperError("Use a CPU priority of 0 to 10")
    elif key == "limits.memory":
        match = re.fullmatch(r"(\d+)MiB", value)
        cap_mib = host_memory_mib()
        if not match or not (128 <= int(match.group(1)) <= cap_mib):
            raise HelperError("That’s more memory than this computer has")
    elif key in ("limits.memory.swap", "boot.autostart", "security.protection.delete"):
        if value not in ("true", "false"):
            raise HelperError("Unknown action")
    elif key == "boot.autostart.priority":
        if not re.fullmatch(r"\d+", value) or not (0 <= int(value) <= 100):
            raise HelperError("Use a start order of 0 to 100")
    elif key == "boot.autostart.delay":
        if not re.fullmatch(r"\d+", value) or not (0 <= int(value) <= 600):
            raise HelperError("Use a delay of 0 to 600 seconds")
    elif key == "user.modc.tags":
        tags = [t for t in value.split(",") if t != ""]
        if len(tags) > 12 or any(not TAG.fullmatch(t) for t in tags):
            raise HelperError("Tags are short words: lowercase letters, numbers and dashes, up to 12 of them")


def current_root_gib(run, incus, name):
    out = run(incus, ["list", name, "--format", "json"], timeout=20)
    try:
        rows = json.loads(out or "[]")
    except (json.JSONDecodeError, TypeError):
        return None
    if isinstance(rows, dict):
        rows = [rows]
    if not isinstance(rows, list) or not rows:
        return None
    row = next((c for c in rows if isinstance(c, dict) and c.get("name") == name), rows[0] if isinstance(rows[0], dict) else {})
    root = ((row.get("expanded_devices") or {}).get("root") or (row.get("devices") or {}).get("root") or {})
    match = re.fullmatch(r"(\d+)GiB", str(root.get("size") or ""))
    return int(match.group(1)) if match else None


def set_disk(run, incus, name, disk):
    try:
        want = int(disk)
    except (TypeError, ValueError):
        raise HelperError("Use 1 to 4096 GB of disk")
    if isinstance(disk, bool) or want < 1 or want > 4096:
        raise HelperError("Use 1 to 4096 GB of disk")
    have = current_root_gib(run, incus, name)
    if have is not None and want < have:
        raise HelperError("A container’s disk can grow but not shrink")
    if have is not None and want == have:
        return
    size = "size=%dGiB" % want
    try:
        run(incus, ["config", "device", "set", name, "root", size], timeout=60)
    except HelperError:
        run(incus, ["config", "device", "override", name, "root", size], timeout=60)


def apply_config(run=None, body=None):
    run = run or default_run
    body = require_fields(body, {"name", "set", "unset", "diskGiB"})
    name = body.get("name")
    valid_name(name)
    sets = body.get("set") or {}
    unsets = body.get("unset") or []
    if not isinstance(sets, dict) or not isinstance(unsets, list):
        raise HelperError("Unknown action")
    pairs = []
    for key, value in sets.items():
        if key not in CONFIG_KEYS:
            raise HelperError("That setting isn’t allowed")
        check_config_value(key, value)
        pairs.append("%s=%s" % (key, value))
    for key in unsets:
        if not isinstance(key, str) or key not in CONFIG_KEYS:
            raise HelperError("That setting isn’t allowed")
    incus = incus_path()
    if pairs:
        run(incus, ["config", "set", name, *pairs], timeout=60)
    for key in unsets:
        run(incus, ["config", "unset", name, key], timeout=30)
    if "diskGiB" in body and body.get("diskGiB") is not None:
        set_disk(run, incus, name, body.get("diskGiB"))
    return json.dumps({"ok": True})


def port_number(value, what):
    if isinstance(value, bool) or not isinstance(value, int) or value < 1 or value > 65535:
        raise HelperError("%s must be 1 to 65535" % what)
    return value


def port_body(body, with_container):
    allowed = {"name", "protocol", "hostPort"}
    if with_container:
        allowed.add("containerPort")
    body = require_fields(body, allowed)
    name = body.get("name")
    valid_name(name)
    protocol = body.get("protocol")
    if protocol not in ("tcp", "udp"):
        raise HelperError("Unknown action")
    host_port = port_number(body.get("hostPort"), "The computer’s port")
    if host_port < 1024:
        raise HelperError("Use a server port of 1024 or higher; lower ones belong to the server’s own services.")
    container_port = port_number(body.get("containerPort"), "The container’s port") if with_container else None
    return name, protocol, host_port, container_port


def taken_port(run, incus, protocol, host_port):
    out = run(incus, ["list", "--format", "json"], timeout=20)
    try:
        rows = json.loads(out or "[]")
    except (json.JSONDecodeError, TypeError):
        return None
    if not isinstance(rows, list):
        return None
    device = "port-%s-%d" % (protocol, host_port)
    for row in rows:
        if not isinstance(row, dict):
            continue
        dev = (row.get("devices") or {}).get(device)
        if isinstance(dev, dict) and dev.get("type") == "proxy":
            return str(row.get("name") or "a container")
    return None


def add_port(run=None, body=None):
    run = run or default_run
    name, protocol, host_port, container_port = port_body(body, True)
    incus = incus_path()
    taken = taken_port(run, incus, protocol, host_port)
    if taken:
        raise HelperError("%s already uses port %d" % (taken, host_port))
    run(
        incus,
        [
            "config",
            "device",
            "add",
            name,
            "port-%s-%d" % (protocol, host_port),
            "proxy",
            "listen=%s:0.0.0.0:%d" % (protocol, host_port),
            "connect=%s:127.0.0.1:%d" % (protocol, container_port),
        ],
        timeout=60,
    )
    return json.dumps({"ok": True})


def remove_port(run=None, body=None):
    run = run or default_run
    name, protocol, host_port, _container = port_body(body, False)
    run(incus_path(), ["config", "device", "remove", name, "port-%s-%d" % (protocol, host_port)], timeout=60)
    return json.dumps({"ok": True})


def snapshot_action(run=None, body=None):
    run = run or default_run
    body = require_fields(body, {"name", "snapshot", "action"})
    action = body.get("action")
    if action not in ("create", "restore", "delete"):
        raise HelperError("Unknown action")
    name = body.get("name")
    snap = body.get("snapshot")
    valid_name(name)
    if not isinstance(snap, str) or not SNAPSHOT.fullmatch(snap):
        raise HelperError("Use letters, numbers, dots, dashes and underscores for the snapshot name")
    run(incus_path(), ["snapshot", action, name, snap], timeout=300)
    return json.dumps({"ok": True})


def inside_guest_path(value):
    if not isinstance(value, str) or not value.startswith("/") or "\0" in value or ".." in value.split("/"):
        raise HelperError("Use a full path inside the container, like /root")
    return value.rstrip("/") or "/"


def incus_socket():
    chosen = os.environ.get("INCUS_SOCKET")
    if chosen and os.path.exists(chosen):
        return chosen
    home = os.path.expanduser("~")
    directory = os.environ.get("INCUS_DIR") or os.environ.get("LXD_DIR") or ""
    for candidate in (
        os.path.join(directory, "unix.socket") if directory else "",
        os.path.join(home, ".config", "incus", "unix.socket"),
        "/var/lib/incus/unix.socket",
        "/run/incus/unix.socket",
    ):
        if candidate and os.path.exists(candidate):
            return candidate
    return None


class UnixHTTPConnection(http.client.HTTPConnection):
    def __init__(self, socket_path):
        super().__init__("localhost")
        self.socket_path = socket_path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(30)
        self.sock.connect(self.socket_path)


def incus_file_type(name, path):
    """Headers only. A file’s bytes are not read just to learn that it is a file."""
    sock = incus_socket()
    if not sock:
        raise HelperError("Incus isn’t available")
    conn = UnixHTTPConnection(sock)
    try:
        target = "/1.0/instances/%s/files?path=%s" % (quote(name, safe=""), quote(path, safe=""))
        conn.request("GET", target)
        resp = conn.getresponse()
        status = resp.status
        kind = (resp.getheader("X-Incus-Type") or resp.getheader("X-Lxd-Type") or "").lower()
        try:
            length = int(resp.getheader("Content-Length") or "0")
        except ValueError:
            length = 0
        resp.close()
    finally:
        conn.close()
    if status >= 400:
        return None
    if kind in ("socket", "fifo", "device", "char", "block"):
        return (kind, length)
    if kind == "directory":
        return ("folder", None)
    if kind == "symlink":
        return ("link", length)
    return ("file", length)


def list_dir(run=None, body=None):
    """List through Incus’s file API. Do not replace this with an incus exec shell loop."""
    run = run or default_run
    body = require_fields(body, {"name", "path"})
    name = body.get("name")
    valid_name(name)
    path = inside_guest_path(body.get("path"))
    raw = run(
        incus_path(),
        ["query", "/1.0/instances/%s/files?path=%s" % (quote(name, safe=""), quote(path, safe=""))],
        timeout=30,
    )
    try:
        names = json.loads(raw or "null")
    except (json.JSONDecodeError, TypeError):
        raise HelperError("%s isn’t a folder in %s" % (path, name))
    if not isinstance(names, list):
        raise HelperError("%s isn’t a folder in %s" % (path, name))
    entries = []
    for child in names:
        if not isinstance(child, str) or not child or "/" in child or child in (".", ".."):
            continue
        child_path = "/" + child if path == "/" else "%s/%s" % (path, child)
        typed = incus_file_type(name, child_path)
        if not typed:
            continue
        kind, size = typed
        entries.append({"name": child, "type": kind, "size": size})
    entries.sort(key=lambda e: (e["type"] != "folder", e["name"]))
    return json.dumps({"path": path, "entries": entries})


FILE_TOOLS = {
    "mv": ("/bin/mv", "--"),
    "cp": ("/bin/cp", "-a", "--"),
    "mkdir": ("/bin/mkdir", "-p", "--"),
    "rm": ("/bin/rm", "-r", "--"),
}


def file_tool(run=None, body=None):
    """Rename, copy, mkdir, or remove inside a container. Arguments stay out of a shell."""
    run = run or default_run
    body = require_fields(body, {"name", "tool", "paths"})
    name = body.get("name")
    valid_name(name)
    tool = body.get("tool")
    if tool not in FILE_TOOLS:
        raise HelperError("Unknown action")
    paths = body.get("paths")
    if not isinstance(paths, list) or not paths or len(paths) > 8:
        raise HelperError("Unknown action")
    clean = []
    for guest in paths:
        clean.append(inside_guest_path(guest))
    if tool == "rm" and "/" in clean:
        raise HelperError("Choose a file")
    run(incus_path(), ["exec", name, "--", *FILE_TOOLS[tool], *clean], timeout=120)
    return json.dumps({"ok": True})


SKIP_KINDS = frozenset(("socket", "fifo", "device", "char", "block"))
STAGE_TOKEN = re.compile(r"^[0-9a-f]{16}$")


def stage_root():
    root = os.path.join(connector_home(), "file-stage")
    os.makedirs(root, mode=0o700, exist_ok=True)
    return root


def stage_file(token):
    if not isinstance(token, str) or not STAGE_TOKEN.fullmatch(token):
        raise HelperError("No such file")
    root = stage_root()
    dest = os.path.join(root, token)
    if not inside(dest, root):
        raise HelperError("No such file")
    return dest


def guest_rows(run, name, path):
    raw = run(
        incus_path(),
        ["query", "/1.0/instances/%s/files?path=%s" % (quote(name, safe=""), quote(path, safe=""))],
        timeout=30,
    )
    try:
        names = json.loads(raw or "null")
    except (json.JSONDecodeError, TypeError):
        raise HelperError("%s isn’t a folder in %s" % (path, name))
    if not isinstance(names, list):
        raise HelperError("%s isn’t a folder in %s" % (path, name))
    rows = []
    for child in names:
        if not isinstance(child, str) or not child or "/" in child or child in (".", ".."):
            continue
        child_path = "/" + child if path == "/" else "%s/%s" % (path, child)
        typed = incus_file_type(name, child_path)
        if not typed:
            continue
        kind, size = typed
        rows.append((child, child_path, kind, size))
    return rows


def write_guest_zip(run, name, path, dest):
    """Zip a guest folder onto disk. Sockets, fifos and device files are left out."""
    with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        def walk(guest, prefix):
            rows = guest_rows(run, name, guest)
            if not rows and prefix:
                zf.writestr(prefix + "/", "")
            for child, child_path, kind, _size in rows:
                if kind in SKIP_KINDS:
                    continue
                arc = "%s/%s" % (prefix, child) if prefix else child
                if kind == "folder":
                    walk(child_path, arc)
                    continue
                fd, tmp = tempfile.mkstemp(dir=os.path.dirname(dest))
                os.close(fd)
                try:
                    run(incus_path(), ["file", "pull", "%s%s" % (name, child_path), tmp], timeout=29 * 60)
                    zf.write(tmp, arc)
                finally:
                    if os.path.exists(tmp):
                        os.remove(tmp)
        walk(path, "")


def file_stage(run=None, body=None):
    """Pull a guest file or folder onto this computer so it can be streamed in chunks."""
    run = run or default_run
    body = require_fields(body, {"name", "path"})
    name = body.get("name")
    valid_name(name)
    path = inside_guest_path(body.get("path"))
    typed = incus_file_type(name, path)
    if not typed:
        raise HelperError("%s isn’t in %s" % (path, name))
    kind, _size = typed
    if kind in SKIP_KINDS:
        raise HelperError("That file can’t be copied")
    token = secrets.token_hex(8)
    dest = stage_file(token)
    try:
        if kind == "folder":
            write_guest_zip(run, name, path, dest)
        else:
            run(incus_path(), ["file", "pull", "%s%s" % (name, path), dest], timeout=29 * 60)
    except Exception:
        if os.path.exists(dest):
            os.remove(dest)
        raise
    return json.dumps({"token": token, "size": os.path.getsize(dest), "name": os.path.basename(path) or name, "dir": kind == "folder"})


def file_chunk(run=None, body=None):
    body = require_fields(body, {"token", "offset", "length"})
    offset = body.get("offset")
    length = body.get("length")
    if type(offset) is not int or offset < 0 or type(length) is not int or length < 1 or length > CHUNK_MAX:
        raise HelperError("No such file")
    src = stage_file(body.get("token"))
    if not os.path.isfile(src):
        raise HelperError("No such file")
    size = os.path.getsize(src)
    with open(src, "rb") as fh:
        fh.seek(offset)
        raw = fh.read(length)
    return json.dumps({"data": base64.b64encode(raw).decode("ascii"), "bytes": len(raw), "eof": offset + len(raw) >= size})


def file_drop(run=None, body=None):
    body = require_fields(body, {"token"})
    src = stage_file(body.get("token"))
    if os.path.isfile(src):
        os.remove(src)
    return json.dumps({"ok": True})


def push_file(run=None, body=None):
    run = run or default_run
    body = require_fields(body, {"name", "path", "data"})
    name = body.get("name")
    valid_name(name)
    path = inside_guest_path(body.get("path"))
    raw = body.get("data")
    if not isinstance(raw, str):
        raise HelperError("Unknown action")
    try:
        data = base64.b64decode(raw, validate=True)
    except (ValueError, TypeError):
        raise HelperError("Unknown action")
    if len(data) > FILE_LIMIT:
        raise HelperError("Files larger than 100 MB can’t be uploaded this way")
    run(
        incus_path(),
        ["file", "push", "-", "%s%s" % (name, path), "--uid", "0", "--gid", "0", "--mode", "0644"],
        input=data,
        timeout=120,
        binary=True,
    )
    return json.dumps({"path": path})


def connector_home():
    base = os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")
    return os.path.join(base, "omarchy-connector")


def backups_home():
    root = os.path.join(connector_home(), "container-backups")
    os.makedirs(root, mode=0o700, exist_ok=True)
    return root


def backup_iso(stamp):
    match = re.fullmatch(r"(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z", stamp)
    if not match:
        return stamp
    return "%s-%s-%sT%s:%s:%sZ" % match.groups()


def backup_file_path(file):
    if not isinstance(file, str) or not BACKUP_FILE.fullmatch(file) or os.path.basename(file) != file:
        raise HelperError("No such backup")
    root = backups_home()
    dest = os.path.join(root, file)
    if not inside(dest, root):
        raise HelperError("No such backup")
    return dest


def list_backups(run=None, body=None):
    body = require_fields(body, {"name"})
    only = body.get("name")
    if only is not None:
        valid_name(only)
    rows = []
    root = backups_home()
    for file in os.listdir(root):
        match = BACKUP_FILE.fullmatch(file)
        if not match or (only and match.group(1) != only):
            continue
        st = os.stat(os.path.join(root, file))
        rows.append({"file": file, "name": match.group(1), "createdAt": backup_iso(match.group(3)), "size": st.st_size})
    rows.sort(key=lambda r: r["createdAt"], reverse=True)
    return json.dumps(rows)


HELPER = "/usr/local/libexec/omarchy-server/helper.mjs"
BACKUP_SETUP = "Run machines-add-lxc again on this computer so containers can be moved."


def allow_backups(run=None):
    """The connector user cannot change the Incus project. The passwordless root helper can."""
    run = run or default_run
    try:
        run("sudo", ["-n", HELPER, "incus-allow-backups"], timeout=30)
    except HelperError as error:
        text = str(error)
        if any(part in text for part in ("Unknown action", "password is required", "not allowed", "No such file", "not installed")):
            raise HelperError(BACKUP_SETUP)
        raise
    return json.dumps({"ok": True})


def _backup_refused(error):
    if "doesn't allow for backup creation" in str(error):
        raise HelperError(BACKUP_SETUP)
    raise error


def create_backup(run=None, body=None):
    run = run or default_run
    body = require_fields(body, {"name", "file"})
    name = body.get("name")
    valid_name(name)
    file = body.get("file")
    if not isinstance(file, str) or not file.startswith(name + "--"):
        raise HelperError("No such backup")
    dest = backup_file_path(file)
    try:
        run(incus_path(), ["export", name, dest, "--instance-only"], timeout=29 * 60)
    except HelperError as error:
        if os.path.isfile(dest):
            os.remove(dest)
        _backup_refused(error)
    return json.dumps({"file": file})


def restore_backup(run=None, body=None):
    run = run or default_run
    body = require_fields(body, {"file", "as"})
    file = body.get("file")
    match = BACKUP_FILE.fullmatch(file) if isinstance(file, str) else None
    if not match:
        raise HelperError("No such backup")
    as_name = body.get("as") or match.group(1)
    valid_name(as_name)
    src = backup_file_path(file)
    if not os.path.isfile(src):
        raise HelperError("No such backup")
    run(incus_path(), ["import", src, as_name], timeout=29 * 60)
    return json.dumps({"name": as_name})


CHUNK_MAX = 256 * 1024


def backup_stat(run=None, body=None):
    body = require_fields(body, {"file"})
    src = backup_file_path(body.get("file"))
    if not os.path.isfile(src):
        raise HelperError("No such backup")
    return json.dumps({"file": body.get("file"), "size": os.path.getsize(src)})


def backup_chunk(run=None, body=None):
    body = require_fields(body, {"file", "offset", "length"})
    offset = body.get("offset")
    length = body.get("length")
    if type(offset) is not int or offset < 0 or type(length) is not int or length < 1 or length > CHUNK_MAX:
        raise HelperError("No such backup")
    src = backup_file_path(body.get("file"))
    if not os.path.isfile(src):
        raise HelperError("No such backup")
    size = os.path.getsize(src)
    with open(src, "rb") as fh:
        fh.seek(offset)
        raw = fh.read(length)
    return json.dumps({"data": base64.b64encode(raw).decode("ascii"), "bytes": len(raw), "eof": offset + len(raw) >= size})


def backup_put(run=None, body=None):
    body = require_fields(body, {"file", "offset", "data"})
    offset = body.get("offset")
    if type(offset) is not int or offset < 0:
        raise HelperError("No such backup")
    raw_b64 = body.get("data")
    if not isinstance(raw_b64, str):
        raise HelperError("No such backup")
    try:
        raw = base64.b64decode(raw_b64, validate=True) if raw_b64 else b""
    except (ValueError, TypeError):
        raise HelperError("No such backup")
    if len(raw) > CHUNK_MAX:
        raise HelperError("No such backup")
    dest = backup_file_path(body.get("file"))
    flags = os.O_WRONLY | os.O_CREAT
    fd = os.open(dest, flags, 0o600)
    try:
        os.lseek(fd, offset, os.SEEK_SET)
        os.write(fd, raw)
    finally:
        os.close(fd)
    return json.dumps({"ok": True})


def migrate_probe():
    # Live pauses the container, copies it through the connector, and starts it
    # on the destination. The two Incus servers are not remotes of each other.
    return json.dumps({"ok": True})


def delete_backup(run=None, body=None):
    body = require_fields(body, {"file"})
    src = backup_file_path(body.get("file"))
    if os.path.isfile(src):
        os.remove(src)
    return json.dumps({"ok": True})


def copy_instance(run=None, body=None):
    run = run or default_run
    body = require_fields(body, {"name", "as"})
    src = body.get("name")
    dst = body.get("as")
    valid_name(src)
    valid_name(dst)
    if src == dst:
        raise HelperError("There’s already a container named %s" % dst)
    run(incus_path(), ["copy", src, dst, "--instance-only"], timeout=29 * 60)
    return json.dumps({"name": dst})


def list_templates(run=None, body=None):
    run = run or default_run
    body = require_fields(body, set())
    out = run(incus_path(), ["image", "list", "--format", "json"], timeout=20)
    try:
        images = json.loads(out or "[]")
    except (json.JSONDecodeError, TypeError):
        return json.dumps([])
    if not isinstance(images, list):
        images = []
    rows = []
    for img in images:
        if not isinstance(img, dict):
            continue
        if img.get("type") and img.get("type") != "container":
            continue
        alias = next((a.get("name") for a in (img.get("aliases") or []) if isinstance(a, dict) and isinstance(a.get("name"), str) and TEMPLATE.fullmatch(a.get("name"))), None)
        if not alias:
            continue
        props = img.get("properties") or {}
        rows.append(
            {
                "alias": alias,
                "name": alias[5:],
                "os": str(props.get("os") or "").lower(),
                "release": str(props.get("release") or ""),
                "size": int(img.get("size") or 0),
                "createdAt": img.get("created_at"),
                "from": str(props.get("user.modc.from") or props.get("description") or ""),
            }
        )
    rows.sort(key=lambda r: r["name"])
    return json.dumps(rows)


def publish_template(run=None, body=None):
    run = run or default_run
    body = require_fields(body, {"name", "template"})
    name = body.get("name")
    template = body.get("template")
    valid_name(name)
    valid_name(template)
    incus = incus_path()
    snap = "modc-template-%d" % int(time.time() * 1000)
    run(incus, ["snapshot", "create", name, snap], timeout=300)
    try:
        run(
            incus,
            ["publish", "%s/%s" % (name, snap), "--alias", "modc/%s" % template, "user.modc.from=%s" % name],
            timeout=29 * 60,
        )
    finally:
        try:
            run(incus, ["snapshot", "delete", name, snap], timeout=120)
        except HelperError:
            pass
    return json.dumps({"ok": True, "alias": "modc/%s" % template})


def delete_template(run=None, body=None):
    run = run or default_run
    body = require_fields(body, {"template"})
    template = body.get("template")
    valid_name(template)
    run(incus_path(), ["image", "delete", "modc/%s" % template], timeout=120)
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
    if verb in JSON_VERBS:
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
        elif verb == "first-setup":
            sys.stdout.write(first_setup(body=body))
        elif verb == "config":
            sys.stdout.write(apply_config(body=body))
        elif verb == "add-port":
            sys.stdout.write(add_port(body=body))
        elif verb == "remove-port":
            sys.stdout.write(remove_port(body=body))
        elif verb == "snapshot":
            sys.stdout.write(snapshot_action(body=body))
        elif verb == "list-dir":
            sys.stdout.write(list_dir(body=body))
        elif verb == "file-tool":
            sys.stdout.write(file_tool(body=body))
        elif verb == "file-stage":
            sys.stdout.write(file_stage(body=body))
        elif verb == "file-chunk":
            sys.stdout.write(file_chunk(body=body))
        elif verb == "file-drop":
            sys.stdout.write(file_drop(body=body))
        elif verb == "push-file":
            sys.stdout.write(push_file(body=body))
        elif verb == "backups":
            sys.stdout.write(list_backups(body=body))
        elif verb == "backup":
            sys.stdout.write(create_backup(body=body))
        elif verb == "backup-stat":
            sys.stdout.write(backup_stat(body=body))
        elif verb == "backup-chunk":
            sys.stdout.write(backup_chunk(body=body))
        elif verb == "backup-put":
            sys.stdout.write(backup_put(body=body))
        elif verb == "migrate-probe":
            sys.stdout.write(migrate_probe())
        elif verb == "restore-backup":
            sys.stdout.write(restore_backup(body=body))
        elif verb == "allow-backups":
            sys.stdout.write(allow_backups())
        elif verb == "delete-backup":
            sys.stdout.write(delete_backup(body=body))
        elif verb == "copy":
            sys.stdout.write(copy_instance(body=body))
        elif verb == "publish":
            sys.stdout.write(publish_template(body=body))
        elif verb == "delete-template":
            sys.stdout.write(delete_template(body=body))
        elif verb == "templates":
            sys.stdout.write(list_templates(body=body))
        else:
            sys.stdout.write(power_verb(default_run, verb, pos[0]))
    except HelperError as e:
        sys.stderr.write(e.message + "\n")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())