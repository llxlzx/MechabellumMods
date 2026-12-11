"""Trusted, platform-independent author update runner. No author cloud/repository secrets.

Run only from a maintainer-controlled CI job. The HTTPS module owns authorization and
leases; this runner verifies bytes, publishes one atomic git tree and synchronizes COS.
Importing this file performs no network, git, credential lookup or filesystem mutation.
"""
from __future__ import annotations

import argparse
import base64
import copy
import hashlib
import hmac
import http.client
import json
import os
import re
import secrets
import struct
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

MAX_FILE = 104857599
MAX_PREVIEW = 8388608
MAX_TOTAL = 536870912
SAFE_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
SAFE_JOB = re.compile(r"^[A-Za-z0-9_-]{16,80}$")
DLL_NAME = re.compile(r"^[A-Za-z0-9._-]+\.dll$")
HASH = re.compile(r"^[a-f0-9]{64}$")
CHUNK = 1024 * 1024
MAX_CATALOG = 8 * 1024 * 1024
MAX_API_RESPONSE = 2 * 1024 * 1024
RETRYABLE_HTTP_STATUS = {408, 429, 500, 502, 503, 504}
API_RETRY_DELAYS = (0, 0.5, 1.5)
SCAN_TIMEOUT_SECONDS = 120
SCAN_BATCH_SECONDS = 900
PROBE_CONTENT = b"MechaMods publisher controlled scanner fixture v2.\n"


class NoSecretRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        # Never forward cloud or runner Authorization to a redirect target.
        return None


def open_secret_request(request, timeout):
    return urllib.request.build_opener(NoSecretRedirect()).open(request, timeout=timeout)


def response_size(response):
    headers = getattr(response, "headers", None)
    value = headers.get("Content-Length") if headers is not None else None
    return int(value) if isinstance(value, str) and re.fullmatch(r"[0-9]{1,18}", value) else None


def read_response(response, limit):
    expected = response_size(response)
    if expected is not None and expected > limit:
        raise ValueError("response_too_large")
    raw = response.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("response_too_large")
    if expected is not None and len(raw) < expected:
        raise http.client.IncompleteRead(b"", expected - len(raw))
    return raw


class PublishError(Exception):
    def __init__(self, code: str):
        self.code = code if re.fullmatch(r"[a-z][a-z0-9_]{0,63}", code) else "unexpected_failure"
        super().__init__(self.code)


def scanner_environment() -> dict:
    allowed = {"PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "LANG", "LC_ALL", "TZ"}
    return {key: value for key, value in os.environ.items() if key.upper() in allowed}


class LocalCommandScanner:
    """Maintainer-owned AV adapter: 0=clean, 1=detected, everything else fails closed.

    The executable must be installed and maintained independently of author uploads.
    PE/CLR checks and author-provided hashes never substitute for this scanner.
    """
    def __init__(self, command: list[str], engine: str, timeout: int = SCAN_TIMEOUT_SECONDS,
                 max_file_bytes: int = 100 * 1024 * 1024):
        if not isinstance(command, list) or not 2 <= len(command) <= 32 \
                or not all(isinstance(arg, str) and 0 < len(arg) <= 2048 and not re.search(r"[\x00\r\n]", arg) for arg in command) \
                or command.count("{file}") != 1 or any("{file}" in arg and arg != "{file}" for arg in command) \
                or not Path(command[0]).is_absolute() or not Path(command[0]).is_file() \
                or Path(command[0]).is_symlink() or type(timeout) is not int or not 1 <= timeout <= 300 \
                or type(max_file_bytes) is not int or not 1 <= max_file_bytes <= MAX_TOTAL \
                or not isinstance(engine, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,79}", engine):
            raise PublishError("scanner_not_configured")
        self.command, self.engine, self.timeout, self.ready = list(command), engine, timeout, False
        self.max_file_bytes = max_file_bytes

    def _invoke(self, path: Path, deadline: float, command: list[str] | None = None) -> int:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise PublishError("security_scan_failed")
        # Scanners receive no runner, GitHub, COS or other inherited secrets.
        try:
            result = subprocess.run([str(path.resolve()) if arg == "{file}" else arg for arg in (command or self.command)],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                shell=False, check=False, timeout=min(self.timeout, remaining), env=scanner_environment(),
                cwd=str(path.parent))
        except (OSError, subprocess.SubprocessError):
            raise PublishError("security_scan_failed") from None
        return result.returncode

    def _check_probes(self, clean: Path, target: Path, deadline: float) -> None:
        # Custom engines need a maintainer-owned exact-match rule for PROBE_CONTENT.
        if self._invoke(clean, deadline) != 0 or self._invoke(target, deadline) != 1:
            raise PublishError("scanner_self_test_failed")

    def ensure_ready(self, deadline: float) -> None:
        if self.ready:
            return
        try:
            with tempfile.TemporaryDirectory(prefix="author-av-probe-") as directory:
                clean, target = Path(directory) / "clean.txt", Path(directory) / "target.txt"
                clean.write_bytes(b"MechaMods scanner ordinary fixture.\n")
                target.write_bytes(PROBE_CONTENT)
                self._check_probes(clean, target, deadline)
        except OSError:
            raise PublishError("scanner_self_test_failed") from None
        self.ready = True

    def scan(self, path: Path, deadline: float) -> None:
        # AV tools may return success for files skipped by their internal size
        # limit. Require a separately attested capacity and fail before invocation.
        try:
            if not path.is_file() or path.stat().st_size > self.max_file_bytes:
                raise PublishError("security_scan_capacity_exceeded")
        except OSError:
            raise PublishError("security_scan_failed") from None
        code = self._invoke(path, deadline)
        if code == 1:
            raise PublishError("security_scan_detected")
        if code != 0:
            raise PublishError("security_scan_failed")


class ClamAVScanner(LocalCommandScanner):
    """Use official databases, bind receipts to their version, reject over-limit scans."""

    def __init__(self, executable: str, database: str, timeout: int):
        directory = Path(database)
        if not directory.is_absolute() or not directory.is_dir() or directory.is_symlink() \
                or any(not any((directory / (name + ext)).is_file() for ext in (".cvd", ".cld"))
                       for name in ("main", "daily", "bytecode")):
            raise PublishError("scanner_database_unavailable")
        self.database_arg = "--database=" + str(directory)
        command = [executable, self.database_arg, "--no-summary", "--official-db-only=yes",
                   "--fail-if-cvd-older-than=3", "--alert-exceeds-max=yes", "--alert-encrypted=yes",
                   "--max-filesize=512M", "--max-scansize=1024M", "--max-files=4096", "--max-recursion=20", "{file}"]
        super().__init__(command, "clamav", timeout, MAX_TOTAL)
        self.engine = self.database_version()

    def _check_probes(self, clean: Path, target: Path, deadline: float) -> None:
        # First require the ordinary scanner to load its official signatures.
        if self._invoke(clean, deadline) != 0:
            raise PublishError("scanner_self_test_failed")
        # Isolate the exact hash rule to this startup test. Author uploads can
        # never supply a database or be scanned under these probe-only options.
        rules = clean.parent / "probe.hsb"
        digest = hashlib.sha256(PROBE_CONTENT).hexdigest()
        rules.write_text(f"{digest}:{len(PROBE_CONTENT)}:MechaMods.LocalReadiness\n", encoding="ascii")
        probe_command = [arg for arg in self.command if arg not in (self.database_arg, "--official-db-only=yes")]
        probe_command[1:1] = ["--database=" + str(rules), "--official-db-only=no"]
        # The private HSB has no CVD header. The age guard is applied to every
        # production scan and the official database check above.
        probe_command.remove("--fail-if-cvd-older-than=3")
        if self._invoke(clean, deadline, probe_command) != 0 or self._invoke(target, deadline, probe_command) != 1:
            raise PublishError("scanner_self_test_failed")

    def database_version(self) -> str:
        try:
            result = subprocess.run([self.command[0], self.database_arg, "--version"], shell=False,
                                    check=True, timeout=10, env=scanner_environment(),
                                    stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, stdout=subprocess.PIPE)
            version = re.fullmatch(rb"ClamAV ([0-9]+\.[0-9]+\.[0-9]+)/([0-9]+)/[^\r\n]{1,90}", result.stdout.strip())
            if version:
                return f"clamav-{version[1].decode()}-db-{version[2].decode()}"
        except (OSError, subprocess.SubprocessError):
            pass
        raise PublishError("scanner_database_unavailable")


def configured_scanner() -> LocalCommandScanner:
    try:
        timeout = int(os.environ.get("AUTHOR_SCAN_TIMEOUT_SECONDS", str(SCAN_TIMEOUT_SECONDS)))
        if os.name == "nt" and not any(key in os.environ for key in ("AUTHOR_SCAN_BACKEND", "AUTHOR_SCAN_COMMAND_JSON")):
            config_root = Path(os.environ.get("LOCALAPPDATA", ""))
            config = config_root / "MechaMods" / "PublisherScanner" / "clamav.json"
            if config_root.is_absolute() and config.is_file():
                with config.open("rb") as handle:
                    raw = handle.read(8193)
                if len(raw) > 8192:
                    raise ValueError()
                value = json.loads(raw.decode("utf-8-sig"))
                if not isinstance(value, dict) or set(value) != {"executable", "database"}:
                    raise ValueError()
                return ClamAVScanner(value["executable"], value["database"], timeout)
        backend = os.environ.get("AUTHOR_SCAN_BACKEND", "command")
        if backend == "clamav":
            return ClamAVScanner(os.environ.get("AUTHOR_CLAMSCAN_PATH", ""), os.environ.get("AUTHOR_CLAMAV_DATABASE", ""), timeout)
        if backend != "command":
            raise PublishError("scanner_not_configured")
        raw = os.environ.get("AUTHOR_SCAN_COMMAND_JSON", "")
        if not raw or len(raw) > 16384:
            raise ValueError()
        command = json.loads(raw)
        capacity = int(os.environ.get("AUTHOR_SCAN_MAX_FILE_BYTES", ""))
        return LocalCommandScanner(command, os.environ.get("AUTHOR_SCAN_ENGINE_ID", ""), timeout, capacity)
    except (ValueError, TypeError, OSError):
        raise PublishError("scanner_not_configured") from None


def scan_payloads(payloads: list[Payload], assembled: Path | None, scanner, assembled_digest=None) -> dict:
    deadline = time.monotonic() + SCAN_BATCH_SECONDS
    scanner.ensure_ready(deadline)
    paths = [payload.source for payload in payloads]
    if assembled is not None:
        paths.append(assembled)
    before = {path: file_digests(path)[:2] for path in paths}
    if any(before[payload.source] != (payload.sha256, payload.size) for payload in payloads) \
            or assembled is not None and before[assembled] != assembled_digest:
        raise PublishError("security_scan_changed_files")
    for path in paths:
        scanner.scan(path, deadline)
    if time.monotonic() > deadline:
        raise PublishError("security_scan_failed")
    if any(file_digests(path)[:2] != before[path] for path in paths):
        raise PublishError("security_scan_changed_files")
    if isinstance(scanner, ClamAVScanner) and scanner.database_version() != scanner.engine:
        raise PublishError("scanner_database_changed")
    members = sorted((item.target, item.sha256, item.size) for item in payloads)
    return {"result": "clean", "engine": scanner.engine, "files": len(paths), "payloadSetSha256": entry_hash(members),
        "scannedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")}


def canonical(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def entry_hash(value) -> str:
    return hashlib.sha256(canonical(value).encode("utf-8")).hexdigest()


def version_key(value: str):
    if not isinstance(value, str) or len(value) > 32:
        raise PublishError("version_unverifiable")
    matched = re.fullmatch(r"[vV]?([0-9]+(?:\.[0-9]+){0,3})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?", value or "")
    if not matched:
        raise PublishError("version_unverifiable")
    numbers = tuple(int(piece) for piece in matched[1].split("."))
    if any(piece > 65535 for piece in numbers):
        raise PublishError("version_unverifiable")
    numbers += (0,) * (4 - len(numbers))
    prerelease = matched[2]
    parts = tuple((0, int(piece)) if piece.isdigit() else (1, piece) for piece in prerelease.split(".")) if prerelease else ()
    return numbers, 1 if prerelease is None else 0, parts


@dataclass(frozen=True)
class Payload:
    source: Path
    target: str
    sha256: str
    size: int
    md5: str


def safe_dll_path(value, *, nested=False):
    if not isinstance(value, str) or len(value) > 240:
        return False
    parts = value.split("/")
    if (not nested and len(parts) != 1) or not DLL_NAME.fullmatch(parts[-1]):
        return False
    return all(re.fullmatch(r"[A-Za-z0-9._-]{1,120}", p) and not p.endswith(".")
               and p.split(".")[0].upper() not in {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}
               for p in parts)


def submission_catalog_metadata(grant: dict) -> dict:
    if "catalogMetadata" not in grant:
        return {}
    fields = grant["catalogMetadata"]
    if not isinstance(fields, dict) or not fields or fields.keys() - {"category", "tags", "branches"}:
        raise PublishError("invalid_manifest")

    def valid_label(value, limit):
        return isinstance(value, str) and value == value.strip() and len(value.encode("utf-16-le", "surrogatepass")) <= limit * 2 and not re.search(r"[\x00-\x1f\x7f-\x9f]", value)

    if "category" in fields and not valid_label(fields["category"], 60):
        raise PublishError("invalid_manifest")
    if "tags" in fields:
        tags = fields["tags"]
        if not isinstance(tags, list) or len(tags) > 12 or any(not valid_label(tag, 32) or not tag for tag in tags) or len(set(tags)) != len(tags):
            raise PublishError("invalid_manifest")
    if "branches" in fields:
        branches = fields["branches"]
        if not isinstance(branches, list) or len(branches) > 2 or any(branch not in ("official", "beta") for branch in branches) or len(set(branches)) != len(branches):
            raise PublishError("invalid_manifest")
    return fields


def inspect_manifest(job: dict) -> list[dict]:
    if not isinstance(job, dict) or job.get("mode") not in ("owned_update", "approved_new", "approved_update") or not SAFE_JOB.fullmatch(str(job.get("jobId", ""))):
        raise PublishError("review_required")
    if job["mode"] in ("approved_new", "approved_update"):
        review = job.get("review")
        baseline = job.get("expectedEntrySha256")
        if (not isinstance(review, dict) or review.get("decision") != "approve"
                or (job["mode"] == "approved_new" and baseline is not None)
                or (job["mode"] == "approved_update" and (not isinstance(baseline, str) or not HASH.fullmatch(baseline)))):
            raise PublishError("review_required")
        # First releases need catalogue ownership metadata. An update reuses
        # the existing entry; tolerate complete metadata on historical receipts.
        if (job["mode"] == "approved_new" or review.get("author") not in ("", None)
                or review.get("minManagerVersion") not in ("", None)):
            if (not isinstance(review.get("author"), str) or not 1 <= len(review["author"].strip()) <= 80
                    or not re.fullmatch(r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)", str(review.get("minManagerVersion", "")))):
                raise PublishError("review_required")
    grant = job.get("grant")
    if not isinstance(grant, dict) or not SAFE_ID.fullmatch(str(grant.get("id", ""))) or not SAFE_ID.fullmatch(str(grant.get("inviteId", ""))):
        raise PublishError("invalid_manifest")
    submission_catalog_metadata(grant)
    if not isinstance(grant.get("name"), str) or not 1 <= len(grant["name"]) <= 80:
        raise PublishError("invalid_manifest")
    if not isinstance(grant.get("version"), str) or not 1 <= len(grant["version"]) <= 32:
        raise PublishError("invalid_manifest")
    note = grant.get("changelog", "")
    if not isinstance(note, str):
        raise PublishError("invalid_manifest")
    if len(note.encode("utf-16-le", "surrogatepass")) > 8000 or sum(not ch.isspace() for ch in note) > 400:
        # An older service may already have accepted a longer draft. Return a
        # specific terminal receipt so the author can shorten and resubmit it.
        raise PublishError("notes_too_long")
    logical = grant.get("logicalDllName")
    if logical is not None and (grant.get("kind") != "parts" or not safe_dll_path(logical)):
        raise PublishError("invalid_manifest")
    objects = grant.get("objects")
    if not isinstance(objects, list) or not 1 <= len(objects) <= 20:
        raise PublishError("invalid_manifest")
    kind = grant.get("kind")
    allowed = {"single": {"dll", "preview"}, "parts": {"part", "preview"}, "bundle": {"bundle", "preview"}}.get(kind)
    if allowed is None:
        raise PublishError("invalid_manifest")
    prefix = f"inbox/{grant['inviteId']}/{grant['id']}/"
    total, names = 0, set()
    for obj in objects:
        if not isinstance(obj, dict) or obj.get("role") not in allowed or not isinstance(obj.get("name"), str):
            raise PublishError("invalid_manifest")
        name, role = obj["name"], obj["role"]
        if name.casefold() in names or not HASH.fullmatch(str(obj.get("sha256", ""))):
            raise PublishError("invalid_manifest")
        names.add(name.casefold())
        size = obj.get("size")
        if isinstance(size, bool) or not isinstance(size, int) or not 1 <= size <= (MAX_PREVIEW if role == "preview" else MAX_FILE):
            raise PublishError("invalid_manifest")
        total += size
        if role == "preview":
            if name != "preview.png":
                raise PublishError("invalid_manifest")
            relative = name
        elif role == "part":
            if not re.fullmatch(r"\d{4}", name):
                raise PublishError("invalid_manifest")
            relative = "parts/" + name
        else:
            if not safe_dll_path(name, nested=role == "bundle"):
                raise PublishError("invalid_manifest")
            relative = ("payload/" if role == "bundle" else "") + name
        # Accept old unversioned grants, but never arbitrary files beneath that prefix.
        if obj.get("key") not in (prefix + relative, prefix + job["jobId"] + "/" + relative):
            raise PublishError("invalid_manifest")
    if any(any("/".join(name.split("/")[:i]) in names for i in range(1, name.count("/") + 1)) for name in names):
        raise PublishError("invalid_manifest")
    if total > MAX_TOTAL:
        raise PublishError("invalid_manifest")
    payloads = [obj for obj in objects if obj["role"] != "preview"]
    if sum(obj["role"] == "preview" for obj in objects) > 1:
        raise PublishError("invalid_manifest")
    if kind == "single" and len(payloads) != 1:
        raise PublishError("invalid_manifest")
    if kind == "bundle" and (len(payloads) < 2 or sum(obj.get("main") is True for obj in payloads) != 1):
        raise PublishError("invalid_manifest")
    if kind == "parts" and sorted(obj["name"] for obj in payloads) != [f"{index:04d}" for index in range(len(payloads))]:
        raise PublishError("invalid_manifest")
    return objects


def file_digests(path: Path) -> tuple[str, int, str]:
    sha, md5, size = hashlib.sha256(), hashlib.md5(), 0
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(CHUNK), b""):
            sha.update(chunk); md5.update(chunk); size += len(chunk)
    return sha.hexdigest(), size, base64.b64encode(md5.digest()).decode("ascii")


def _compressed_uint(data, offset):
    """ECMA-335 II.23.2 unsigned integer in a blob or metadata signature."""
    if offset >= len(data):
        raise PublishError("invalid_dll")
    first = data[offset]
    if first < 128:
        return first, offset + 1
    if first < 192:
        width, mask = 2, 63
    elif first < 224:
        width, mask = 4, 31
    else:
        raise PublishError("invalid_dll")
    if offset + width > len(data):
        raise PublishError("invalid_dll")
    return ((first & mask) << (8 * (width - 1))) | int.from_bytes(data[offset + 1:offset + width], "big"), offset + width


def _melon_versions(read, streams, rows, cursor, end, heap_flags):
    """Read assembly-level MelonLoader.MelonInfoAttribute declarations. No code or dependencies from the Mod are loaded."""
    if not rows.get(12):
        return []
    if rows[12] > 1_000_000 or b"#Strings" not in streams or b"#Blob" not in streams:
        raise PublishError("invalid_dll")

    def index(table):
        return 4 if rows.get(table, 0) >= (1 << 16) else 2

    def coded(bits, tables):
        return 4 if any(rows.get(table, 0) >= 1 << (16 - bits) for table in tables) else 2

    s, g, b = (4 if heap_flags & flag else 2 for flag in (1, 2, 4))
    td = coded(2, (2, 1, 27))                 # TypeDefOrRef
    md = coded(1, (6, 10))                    # MethodDefOrRef
    mr = coded(3, (2, 1, 26, 6, 27))        # MemberRefParent
    rs = coded(2, (0, 26, 35, 1))            # ResolutionScope
    cat = coded(3, (6, 10))                   # CustomAttributeType
    has_ca = coded(5, (6, 4, 1, 2, 8, 9, 10, 0, 14, 23, 20, 17, 26, 27, 32, 35, 38, 39, 40, 42, 44, 43))
    # Table row sizes in ECMA-335 II.22, in table-number order through AssemblyRef.
    widths = (
        2+s+3*g, rs+2*s, 4+2*s+td+index(4)+index(6), index(4), 2+s+b, index(6),
        8+s+b+index(8), index(8), 4+s, index(2)+td, mr+s+b, 2+coded(2,(4,8,23))+b,
        has_ca+cat+b, coded(1,(4,8))+b, 2+coded(2,(2,6,32))+b, 6+index(2), 4+index(4),
        b, index(2)+index(20), index(20), 2+s+td, index(2)+index(23), index(23), 2+s+b,
        2+index(6)+coded(1,(20,23)), index(2)+2*md, s, b, 2+coded(1,(4,6))+s+index(26),
        4+index(4), 8, 4, 16+b+2*s, 4, 12, 12+2*b+2*s,
    )
    starts = []
    for number, width in enumerate(widths):
        starts.append(cursor)
        cursor += rows.get(number, 0) * width
        if cursor > end:
            raise PublishError("invalid_dll")

    def row(number, rid):
        if not 1 <= rid <= rows.get(number, 0):
            raise PublishError("invalid_dll")
        return read(starts[number] + (rid - 1) * widths[number], widths[number])

    def number(data, offset, width):
        return int.from_bytes(data[offset:offset + width], "little")

    def is_string(reference, literal):
        offset, length = streams[b"#Strings"]
        if not 0 <= reference < length:
            raise PublishError("invalid_dll")
        return reference + len(literal) + 1 <= length and read(offset + reference, len(literal) + 1) == literal + b"\0"

    def blob(reference, limit):
        offset, length = streams[b"#Blob"]
        if not 0 < reference < length:
            raise PublishError("invalid_dll")
        size, prefix = _compressed_uint(read(offset + reference, min(4, length - reference)), 0)
        if size > limit or reference + prefix + size > length:
            raise PublishError("invalid_dll")
        return read(offset + reference + prefix, size)

    def type_ref_is(rid, namespace, name, assembly_name=None):
        referenced = row(1, rid)
        if not is_string(number(referenced, rs, s), name) or not is_string(number(referenced, rs+s, s), namespace):
            return False
        if assembly_name is None:
            return True
        scope = number(referenced, 0, rs)
        if scope & 3 != 2:                    # External AssemblyRef, not a local look-alike.
            return False
        assembly_ref = row(35, scope >> 2)
        return is_string(number(assembly_ref, 12+b, s), assembly_name)

    def ser_string(data, offset):
        if offset >= len(data):
            raise PublishError("invalid_dll")
        if data[offset] == 255:
            return None, offset + 1
        size, start = _compressed_uint(data, offset)
        if start + size > len(data):
            raise PublishError("invalid_dll")
        try:
            return data[start:start+size].decode("utf-8"), start + size
        except UnicodeDecodeError:
            raise PublishError("invalid_dll") from None

    def attribute_rows():
        width = widths[12]
        for start in range(0, rows[12], 4096):
            block = read(starts[12] + start * width, min(4096, rows[12] - start) * width)
            for pos in range(0, len(block), width):
                yield block[pos:pos + width]

    versions, assembly_attributes = [], 0
    for attr in attribute_rows():
        if number(attr, 0, has_ca) != ((1 << 5) | 14):  # HasCustomAttribute: Assembly row 1.
            continue
        assembly_attributes += 1
        if assembly_attributes > 4096:
            raise PublishError("invalid_dll")
        ctor = number(attr, has_ca, cat)
        if ctor & 7 != 3:                               # External MemberRef constructor.
            continue
        member = row(10, ctor >> 3)
        owner = number(member, 0, mr)
        if owner & 7 != 1 or not type_ref_is(owner >> 3, b"MelonLoader", b"MelonInfoAttribute", b"MelonLoader"):
            continue
        if not is_string(number(member, mr, s), b".ctor"):
            raise PublishError("invalid_dll")
        signature = blob(number(member, mr+s, b), 256)
        if len(signature) < 6 or signature[0] != 0x20:
            raise PublishError("unsupported_melon_info")
        count, pos = _compressed_uint(signature, 1)
        if signature[pos:pos+2] != b"\x01\x12":        # Returns void, first argument is class System.Type.
            raise PublishError("unsupported_melon_info")
        type_token, pos = _compressed_uint(signature, pos+2)
        if type_token & 3 != 1 or not type_ref_is(type_token >> 2, b"System", b"Type"):
            raise PublishError("unsupported_melon_info")
        params = signature[pos:]
        if len(params) + 1 != count or params not in (
            b"\x0e"*3, b"\x0e"*4,                       # name, version, author, [link]
            b"\x0e\x08\x08\x08" + b"\x0e"*2,          # name, major/minor/revision, author, link
            b"\x0e\x08\x08\x08" + b"\x0e"*3,          # with version identifier
        ):
            raise PublishError("unsupported_melon_info")
        value = blob(number(attr, has_ca+cat, b), 65_536)
        if value[:2] != b"\x01\x00":
            raise PublishError("invalid_dll")
        _, pos = ser_string(value, 2)                   # Type serialized as its qualified name.
        _, pos = ser_string(value, pos)                 # Display name.
        if params[1] == 0x0e:
            version, pos = ser_string(value, pos)
            version = version or "1.0.0"                # MelonInfo's default for an empty version.
        else:
            if pos + 12 > len(value):
                raise PublishError("invalid_dll")
            version = ".".join(str(n) for n in struct.unpack_from("<iii", value, pos))
            pos += 12
            if len(params) == 7:
                suffix, pos = ser_string(value, pos)
                version += suffix or ""
        for _ in range(1 if len(params) == 3 else 2):   # Author and optional download link.
            _, pos = ser_string(value, pos)
        if len(value) < pos + 2:
            raise PublishError("invalid_dll")
        if value[pos:pos+2] != b"\0\0":                # Named arguments require a separately supported schema.
            raise PublishError("unsupported_melon_info")
        if pos + 2 != len(value):
            raise PublishError("invalid_dll")
        if len(versions) >= 256:
            raise PublishError("invalid_dll")
        versions.append(version)
    return versions


def validate_managed_dll(path: Path, expected_version: str | None = None) -> None:
    """Check PE and CLR metadata without loading or executing the assembly."""
    try:
        with path.open("rb") as handle:
            size = path.stat().st_size
            def read(offset, count):
                if offset < 0 or offset + count > size:
                    raise PublishError("invalid_dll")
                handle.seek(offset); data = handle.read(count)
                if len(data) != count:
                    raise PublishError("invalid_dll")
                return data
            if read(0, 2) != b"MZ":
                raise PublishError("invalid_dll")
            pe = struct.unpack("<I", read(0x3C, 4))[0]
            if read(pe, 4) != b"PE\0\0":
                raise PublishError("invalid_dll")
            sections = struct.unpack("<H", read(pe + 6, 2))[0]
            optional_size = struct.unpack("<H", read(pe + 20, 2))[0]
            optional = pe + 24; magic = struct.unpack("<H", read(optional, 2))[0]
            directory_start = {0x10B: 96, 0x20B: 112}.get(magic)
            if directory_start is None or optional_size < directory_start + 15 * 8 or not 1 <= sections <= 96:
                raise PublishError("invalid_dll")
            clr_rva, clr_size = struct.unpack("<II", read(optional + directory_start + 14 * 8, 8))
            def offset_for(rva):
                for index in range(sections):
                    row = read(optional + optional_size + index * 40, 40)
                    virtual_size, virtual_address, raw_size, raw_start = struct.unpack("<IIII", row[8:24])
                    if virtual_address <= rva < virtual_address + max(virtual_size, raw_size):
                        delta = rva - virtual_address
                        if delta < raw_size:
                            return raw_start + delta
                raise PublishError("invalid_dll")
            if clr_size < 72:
                raise PublishError("invalid_dll")
            cli = read(offset_for(clr_rva), 72)
            if struct.unpack("<I", cli[:4])[0] < 72:
                raise PublishError("invalid_dll")
            metadata_rva, metadata_size = struct.unpack("<II", cli[8:16])
            metadata = offset_for(metadata_rva)
            if metadata_size < 24 or read(metadata, 4) != b"BSJB":
                raise PublishError("invalid_dll")
            version_length = struct.unpack("<I", read(metadata + 12, 4))[0]
            if not 1 <= version_length <= 1024:
                raise PublishError("invalid_dll")
            stream_header = metadata + 16 + ((version_length + 3) & ~3)
            streams = struct.unpack("<H", read(stream_header + 2, 2))[0]
            if not 1 <= streams <= 32:
                raise PublishError("invalid_dll")
            cursor, tables, bounded_streams = stream_header + 4, None, {}
            for _ in range(streams):
                relative, length = struct.unpack("<II", read(cursor, 8)); cursor += 8
                name = bytearray()
                for _ in range(32):
                    char = read(cursor, 1); cursor += 1
                    if char == b"\0":
                        break
                    name.extend(char)
                else:
                    raise PublishError("invalid_dll")
                cursor = metadata + ((cursor - metadata + 3) & ~3)
                if relative < 16 or relative + length > metadata_size:
                    raise PublishError("invalid_dll")
                if metadata + relative + length > size or bytes(name) in bounded_streams:
                    raise PublishError("invalid_dll")
                bounded_streams[bytes(name)] = (metadata + relative, length)
                if bytes(name) in (b"#~", b"#-"):
                    if tables is not None:
                        raise PublishError("invalid_dll")
                    tables = metadata + relative, length
            last_end = cursor
            for start, length in sorted(bounded_streams.values()):
                if length:
                    if start < last_end:
                        raise PublishError("invalid_dll")
                    last_end = start + length
            if tables is None or tables[1] < 24:
                raise PublishError("invalid_dll")
            table_start, table_size = tables
            valid = struct.unpack("<Q", read(table_start + 8, 8))[0]
            cursor, rows = table_start + 24, {}
            for index in range(64):
                if valid & (1 << index):
                    if cursor + 4 > table_start + table_size:
                        raise PublishError("invalid_dll")
                    rows[index] = struct.unpack("<I", read(cursor, 4))[0]; cursor += 4
            if rows.get(2, 0) < 1 or rows.get(32, 0) != 1:
                raise PublishError("invalid_dll")
            if expected_version is not None:
                heap_flags = read(table_start + 6, 1)[0]
                if heap_flags & 0x40:                   # #- ExtraData precedes the row area.
                    cursor += 4
                versions = _melon_versions(read, bounded_streams, rows, cursor, table_start + table_size, heap_flags)
                if any(version_key(v) != version_key(expected_version) for v in versions):
                    raise PublishError("embedded_version_mismatch")
    except (OSError, struct.error):
        raise PublishError("invalid_dll") from None


def verified_payloads(job: dict, inbox, root: Path, committed_source=None) -> tuple[dict, list[Payload]]:
    objects = inspect_manifest(job); grant = job["grant"]
    base = f"mods/{grant['id']}/releases/{job['jobId']}"
    payloads, verified = [], []
    for index, obj in enumerate(objects):
        local = root / f"object-{index:02d}"
        role = obj["role"]
        relative = ("parts/" if role == "part" else "payload/" if role == "bundle" else "") + obj["name"]
        target = base + "/" + relative
        if committed_source is None:
            inbox.download(obj["key"], local, obj["size"])
        else:
            repository, revision = committed_source
            repository.download_blob(revision, target, local, obj["size"])
        sha, size, md5 = file_digests(local)
        if sha != obj["sha256"] or size != obj["size"]:
            raise PublishError("staging_hash_mismatch")
        payloads.append(Payload(local, target, sha, size, md5)); verified.append((obj, local, target))
        if role in ("dll", "bundle"):
            validate_managed_dll(local, grant["version"] if role == "dll" or obj.get("main") else None)
        elif role == "preview":
            with local.open("rb") as handle:
                header = handle.read(24)
            if len(header) < 24 or header[:8] != b"\x89PNG\r\n\x1a\n" or header[12:16] != b"IHDR":
                raise PublishError("invalid_preview")
            width, height = struct.unpack(">II", header[16:24])
            if not 1 <= width <= 8192 or not 1 <= height <= 8192:
                raise PublishError("invalid_preview")
    entry = {"id": grant["id"], "name": grant["name"], "version": grant["version"]}
    ordinary = [(obj, path, target) for obj, path, target in verified if obj["role"] != "preview"]
    if grant["kind"] == "parts":
        ordinary.sort(key=lambda item: item[0]["name"])
        joined = root / "assembled.dll"
        with joined.open("wb") as output:
            for _, path, _ in ordinary:
                with path.open("rb") as handle:
                    for chunk in iter(lambda: handle.read(CHUNK), b""):
                        output.write(chunk)
        validate_managed_dll(joined, grant["version"]); sha, size, _ = file_digests(joined)
        entry.update(sha256=sha, size=size, parts=[{"file": target, "sha256": obj["sha256"], "size": obj["size"]} for obj, _, target in ordinary])
    else:
        main = next(item for item in ordinary if grant["kind"] == "single" or item[0].get("main") is True)
        entry.update(file=main[2], sha256=main[0]["sha256"], size=main[0]["size"])
        if grant["kind"] == "bundle":
            entry["bundle"] = [{"path": obj["name"], "file": target, "sha256": obj["sha256"], "size": obj["size"]} for obj, _, target in ordinary]
    for obj, _, target in verified:
        if obj["role"] == "preview":
            entry.update(preview=target, previewSha256=obj["sha256"])
    return entry, payloads


def rebuild_catalog(raw: bytes, job: dict, payload_entry: dict) -> tuple[bytes, bool]:
    if not isinstance(raw, bytes) or not 0 < len(raw) <= MAX_CATALOG:
        raise PublishError("catalog_too_large")
    try:
        catalog = json.loads(raw.decode("utf-8")); mods = catalog["mods"]
        matches = [entry for entry in mods if entry.get("id") == job["grant"]["id"]]
        new_release = job["mode"] == "approved_new" and not matches
        if not isinstance(mods, list) or (len(matches) != 1 and not new_release):
            raise PublishError("catalog_entry_missing")
        previous = {} if new_release else matches[0]
        removal = catalog.get("removedSigned")
        if removal is not None:
            if not isinstance(removal, dict) or not isinstance(removal.get("payload"), str):
                raise ValueError("removal_list")
            # The default branch is authoritative. Respect its exclusion list on every
            # rebuild, even for a once-approved job. No client-supplied list is consulted.
            raw_removals = base64.b64decode(removal["payload"], validate=True)
            entries = json.loads(raw_removals.decode("utf-8"))["removed"]
            if not isinstance(entries, list) or any(not isinstance(row, dict) or not isinstance(row.get("id"), str) for row in entries):
                raise ValueError("removal_list")
            if any(row["id"].casefold() == job["grant"]["id"].casefold() for row in entries):
                raise PublishError("catalog_item_removed")
    except (ValueError, KeyError, TypeError, AttributeError):
        raise PublishError("invalid_catalog") from None
    if job["grant"]["kind"] == "parts":
        logical = job["grant"].get("logicalDllName")
        previous_file = previous.get("file")
        if previous_file:
            if not isinstance(previous_file, str):
                raise PublishError("invalid_catalog")
            old_name = previous_file.replace("\\", "/").split("/")[-1]
            if logical and logical != old_name:
                raise PublishError("logical_filename_changed")
            logical = old_name
        if not safe_dll_path(logical):
            raise PublishError("logical_filename_required")
        payload_entry = {**payload_entry, "file": f"mods/{job['grant']['id']}/releases/{job['jobId']}/{logical}"}
    if job["grant"]["kind"] == "bundle" and previous.get("bundle"):
        # Older clients flatten selections. Do not accept a silent move of an existing member.
        new_paths = {member["path"].casefold() for member in payload_entry.get("bundle", [])}
        for old in previous["bundle"]:
            path = old["path"].replace("\\", "/").casefold()
            if "/" in path and path not in new_paths and path.rsplit("/", 1)[1] in new_paths:
                raise PublishError("bundle_layout_changed")
    if previous.get("publisherReceipt", {}).get("jobId") == job["jobId"]:
        # Git was pushed already. Preserve any later maintainer metadata and sync the
        # current catalog; never append history again or revert another Mod's update.
        for key in ("version", "sha256", "size", "file", "parts", "bundle"):
            if previous.get(key) != payload_entry.get(key):
                raise PublishError("catalog_entry_changed")
        return raw, False
    if not new_release and entry_hash(previous) != job.get("expectedEntrySha256"):
        raise PublishError("catalog_entry_changed")
    version = version_key(payload_entry["version"])
    if not new_release and version <= version_key(str(previous.get("version", ""))):
        raise PublishError("version_conflict")
    current = copy.deepcopy(previous)
    if new_release:
        current.update(author=job["review"]["author"], minManagerVersion=job["review"]["minManagerVersion"])
    for obsolete in ("file", "parts", "bundle", "originUrl"):
        current.pop(obsolete, None)
    current.update(payload_entry)
    for field, value in submission_catalog_metadata(job["grant"]).items():
        if value:
            current[field] = copy.deepcopy(value)
        else:
            current.pop(field, None)
    if "feedbackChoices" in job["grant"]:
        choices = job["grant"]["feedbackChoices"]
        if not isinstance(choices, list) or len(choices) > 12:
            raise PublishError("invalid_manifest")
        for choice in choices:
            if not isinstance(choice, dict) or not isinstance(choice.get("label"), str) or not 1 <= len(choice["label"].strip()) <= 80:
                raise PublishError("invalid_manifest")
            url = choice.get("url")
            if not isinstance(url, str) or len(url) > 2048 or not url.startswith("https://") or any(c.isspace() for c in url):
                raise PublishError("invalid_manifest")
            dest = urllib.parse.urlsplit(url)
            if not dest.hostname or dest.username is not None or dest.password is not None:
                raise PublishError("invalid_manifest")
        if choices:
            current["feedbackChoices"] = copy.deepcopy(choices)
        else:
            current.pop("feedbackChoices", None)
    elif job["grant"].get("feedback") and job["grant"]["feedback"].strip() != previous.get("feedback"):
        # A legacy client's edited contact must not leave obsolete buttons pointing elsewhere.
        current.pop("feedbackChoices", None)
    for field in ("summary", "feedback"):
        incoming = job["grant"].get(field)
        if isinstance(incoming, str) and incoming.strip():
            current[field] = incoming.strip()
    stamp = job.get("createdAt") or datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    current["updatedAt"] = stamp
    note = job["grant"].get("changelog", "").strip()
    archived = {key: previous[key] for key in ("version", "updatedAt", "changelog") if previous.get(key)}
    translations = {}
    for language, locale in (current.get("locales") or {}).items():
        if not isinstance(locale, dict):
            raise PublishError("invalid_catalog")
        if locale.get("changelog"):
            translations[language] = {"changelog": locale.pop("changelog")}
        # An old translation of unchanged text stays useful. Never show a superseded
        # translation after the source field changes.
        for field in ("summary", "name"):
            if previous.get(field) != current.get(field):
                locale.pop(field, None)
    if translations:
        archived["locales"] = translations
    if archived.get("changelog") or translations:
        history = current.setdefault("versionHistory", [])
        if not isinstance(history, list):
            raise PublishError("invalid_catalog")
        history.insert(0, archived)
    if note:
        current["changelog"] = note
    else:
        current.pop("changelog", None)
    current["publisherReceipt"] = {"jobId": job["jobId"], "sha256": payload_entry["sha256"], "version": payload_entry["version"]}
    if new_release:
        mods.append(current)
    else:
        mods[mods.index(previous)] = current
    if catalog.pop("catalogSigned", None) is not None:
        # A queued job may predate the last publisher. The time of its scan and
        # the preceding signed revision give a reproducible, increasing revision.
        try:
            previous_revision = datetime.fromisoformat(catalog["updatedAt"])
            scan_time = datetime.fromisoformat(payload_entry.get("securityScan", {}).get("scannedAt") or stamp)
            revision = max(previous_revision + timedelta(milliseconds=1), scan_time).astimezone(timezone.utc)
            catalog["updatedAt"] = revision.isoformat(timespec="milliseconds").replace("+00:00", "Z")
        except (ValueError, TypeError, KeyError, OverflowError):
            raise PublishError("invalid_catalog") from None
    else:
        catalog["updatedAt"] = stamp
    try:
        updated = (json.dumps(catalog, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode("utf-8")
    except (ValueError, TypeError, UnicodeError):
        raise PublishError("invalid_catalog") from None
    if len(updated) > MAX_CATALOG:
        raise PublishError("catalog_too_large")
    authoritative_catalog_entry(updated, job["grant"]["id"])
    return updated, True


class AuthorApi:
    def __init__(self, base_url: str, token: str):
        parsed = urllib.parse.urlsplit(base_url)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or not token:
            raise PublishError("runner_not_configured")
        self.base, self.token = base_url.rstrip("/"), token

    def call(self, path, body=None):
        encoded = None if body is None else json.dumps(body).encode("utf-8")
        request = urllib.request.Request(self.base + path, encoded, {"Authorization": "Bearer " + self.token, "Content-Type": "application/json"}, method="GET" if body is None else "POST")
        # These routes can repeat safely. Claim and result retries resend the
        # original body even if the service applied it before the connection died.
        for delay in API_RETRY_DELAYS:
            if delay:
                time.sleep(delay)
            try:
                with open_secret_request(request, timeout=60) as response:
                    return json.loads(read_response(response, MAX_API_RESPONSE))
            except urllib.error.HTTPError as error:
                with closing(error):
                    if error.code == 409:
                        # Never expose arbitrary error bodies or signed URLs.
                        try:
                            value = json.loads(read_response(error, 4096))
                        except (OSError, ValueError, RecursionError, http.client.HTTPException):
                            value = None
                        if isinstance(value, dict) and value.get("error") == "lease_window_closing":
                            raise PublishError("lease_window_closing") from None
                        raise PublishError("publication_busy") from None
                    if error.code not in RETRYABLE_HTTP_STATUS:
                        raise PublishError("publish_api_failed") from None
            except (OSError, http.client.HTTPException, json.JSONDecodeError, UnicodeDecodeError):
                continue
            except (ValueError, RecursionError):
                raise PublishError("publish_api_failed") from None
        raise PublishError("publish_api_failed")

    def probe_queue(self):
        response = self.call("/v1/publish/jobs?probe=1")
        if not isinstance(response, dict) or response.get("reachable") is not True or not isinstance(response.get("queued"), bool):
            raise PublishError("invalid_queue_response")

    def queue(self):
        jobs, cursor, seen_cursors, seen_jobs = [], None, set(), set()
        # The service indexes only active jobs; completed history does not starve
        # later work. Bound one runner invocation to ten 100-row index pages.
        for _ in range(10):
            path = "/v1/publish/jobs" + ("?cursor=" + urllib.parse.quote(cursor, safe="") if cursor else "")
            page = self.call(path)
            if not isinstance(page, dict) or not isinstance(page.get("jobs"), list) or len(page["jobs"]) > 100:
                raise PublishError("invalid_queue_response")
            for item in page["jobs"]:
                if not isinstance(item, dict) or not isinstance(item.get("jobId"), str) \
                        or not SAFE_JOB.fullmatch(item["jobId"]) or item["jobId"] in seen_jobs:
                    raise PublishError("invalid_queue_response")
                seen_jobs.add(item["jobId"]); jobs.append(item)
            following = page.get("nextCursor")
            if following is None:
                break
            if not isinstance(following, str) or not SAFE_JOB.fullmatch(following) or following in seen_cursors:
                raise PublishError("invalid_queue_response")
            seen_cursors.add(following); cursor = following
        return jobs

    def claim(self, job_id):
        return self.call(f"/v1/publish/jobs/{job_id}/claim", {
            "catalogMetadataVersion": 1, "commitRecoveryVersion": 1, "claimToken": secrets.token_hex(32),
        })

    def authorize(self, job_id, lease):
        return self.call(f"/v1/publish/jobs/{job_id}/authorize", lease)

    def authorize_sync(self, job_id, lease, digest=None):
        allowed = self.call(f"/v1/publish/jobs/{job_id}/authorize", {**lease, "stage": "sync"})
        if digest and allowed.get("repairOnly") and allowed.get("catalogSha256") != digest:
            raise PublishError("catalog_repair_pending")

    def credentials(self, job_id, lease):
        try:
            return self.call(f"/v1/publish/jobs/{job_id}/credentials", lease)
        except PublishError as error:
            if error.code == "lease_window_closing":
                raise
            raise PublishError("credential_broker_failed") from None

    def result(self, job_id, body):
        return self.call(f"/v1/publish/jobs/{job_id}/result", body)


class CosObjects:
    def __init__(self, bucket: str, region: str, secret_id: str = "", secret_key: str = "", session_token: str = "", credential_provider=None):
        if not re.fullmatch(r"[a-z0-9-]+-\d+", bucket) or not re.fullmatch(r"[a-z0-9-]+", region) or (credential_provider is None and (not secret_id or not secret_key)):
            raise PublishError("runner_not_configured")
        self.host = f"{bucket}.cos.{region}.myqcloud.com"; self.secret_id, self.secret_key = secret_id, secret_key
        self.session_token, self.credential_provider = session_token, credential_provider

    def request(self, method, key, data=None, headers=None):
        if key.startswith("/") or any(piece in ("", ".", "..") for piece in key.split("/")) or "\\" in key:
            raise PublishError("unsafe_object_key")
        secret_id, secret_key, session_token = self.credential_provider() if self.credential_provider else (self.secret_id, self.secret_key, self.session_token)
        if not all(isinstance(value, str) and value.strip() and not re.search(r"[\r\n]", value) for value in (secret_id, secret_key)) or not isinstance(session_token, str) or re.search(r"[\r\n]", session_token):
            raise PublishError("runner_not_configured")
        path = "/" + key; now = int(time.time()); key_time = f"{now - 60};{now + 600}"
        quote = lambda text: urllib.parse.quote(text, safe="-_.~")
        header_list = "host;x-cos-security-token" if session_token else "host"
        canonical_headers = f"host={quote(self.host)}" + (f"&x-cos-security-token={quote(session_token)}" if session_token else "")
        canonical_request = f"{method.lower()}\n{path}\n\n{canonical_headers}\n"
        sign_key = hmac.new(secret_key.encode(), key_time.encode(), hashlib.sha1).hexdigest()
        to_sign = f"sha1\n{key_time}\n{hashlib.sha1(canonical_request.encode()).hexdigest()}\n"
        signature = hmac.new(sign_key.encode(), to_sign.encode(), hashlib.sha1).hexdigest()
        authorization = f"q-sign-algorithm=sha1&q-ak={secret_id}&q-sign-time={key_time}&q-key-time={key_time}&q-header-list={header_list}&q-url-param-list=&q-signature={signature}"
        request = urllib.request.Request("https://" + self.host + "/" + "/".join(quote(piece) for piece in key.split("/")), data,
            {**(headers or {}), "Authorization": authorization, **({"x-cos-security-token": session_token} if session_token else {})}, method=method)
        try:
            return open_secret_request(request, timeout=120)
        except (OSError, ValueError, http.client.HTTPException):
            raise PublishError("cos_transfer_failed") from None

    def download(self, key: str, destination: Path, expected_size: int, *, deadline=None):
        size = 0
        deadline = min(deadline, time.monotonic() + 300) if deadline is not None else time.monotonic() + 300
        if time.monotonic() >= deadline:
            raise PublishError("cos_transfer_failed")
        with self.request("GET", key) as response:
            declared = response_size(response)
            if declared is not None and declared != expected_size:
                raise PublishError("staging_size_mismatch")
            with destination.open("xb") as output:
                # read1 yields available data instead of waiting for an entire MiB.
                read = getattr(response, "read1", response.read)
                while time.monotonic() < deadline:
                    try:
                        chunk = read(CHUNK)
                    except (OSError, http.client.HTTPException):
                        raise PublishError("cos_transfer_failed") from None
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > expected_size:
                        raise PublishError("staging_size_mismatch")
                    output.write(chunk)
        # A short stream may end without an exception. The next attempt rehashes
        # the full object. A conflicting declared size was rejected above.
        if time.monotonic() >= deadline or size != expected_size:
            raise PublishError("cos_transfer_failed")

    def upload_payload(self, payload: Payload):
        key = "MechabellumMods/" + payload.target
        with payload.source.open("rb") as handle, self.request("PUT", key, handle, {
            "Content-Length": str(payload.size), "Content-MD5": payload.md5, "Content-Type": "application/octet-stream",
            "x-cos-meta-mmm-sha256": payload.sha256,
        }):
            pass
        deadline = time.monotonic() + 300
        size = 0
        digest = hashlib.sha256()
        try:
            with self.read_payload(key) as response:
                read = getattr(response, "read1", response.read)
                for chunk in iter(lambda: read(CHUNK), b""):
                    size += len(chunk)
                    if size > payload.size or time.monotonic() > deadline:
                        raise PublishError("mirror_sync_failed")
                    digest.update(chunk)
        except (OSError, ValueError, http.client.HTTPException):
            raise PublishError("mirror_sync_failed") from None
        if size != payload.size or digest.hexdigest() != payload.sha256:
            raise PublishError("mirror_sync_failed")

    def read_payload(self, key):
        # Public readback uses the same anonymous route as the managers.
        path = urllib.parse.quote(key, safe="/-_.~")
        request = urllib.request.Request("https://" + self.host + "/" + path,
            headers={"Cache-Control": "no-cache", "Accept-Encoding": "identity"})
        return open_secret_request(request, timeout=120)

    def put_catalog(self, data: bytes):
        with self.request("PUT", "MechabellumMods/catalog.json", data, {"Content-Length": str(len(data)), "Content-Type": "application/json; charset=utf-8",
            "Content-MD5": base64.b64encode(hashlib.md5(data).digest()).decode(), "Cache-Control": "no-cache"}):
            pass

    def read_catalog(self) -> bytes:
        try:
            with self.request("GET", "MechabellumMods/catalog.json", headers={"Cache-Control": "no-cache"}) as response:
                return read_response(response, MAX_CATALOG)
        except (OSError, ValueError, http.client.HTTPException):
            raise PublishError("mirror_sync_failed") from None


class BrokerSession:
    """One job and lease own this refreshable session, shared only by its inbox and mirror."""
    def __init__(self, api, job_id, lease, clock=None):
        if not isinstance(job_id, str) or not SAFE_JOB.fullmatch(job_id) or not isinstance(lease, dict) \
            or type(lease.get("attempt")) is not int or lease["attempt"] < 1 \
            or not isinstance(lease.get("leaseToken"), str) or not 1 <= len(lease["leaseToken"]) <= 256:
            raise PublishError("invalid_job_id")
        self.api, self.job_id, self.lease = api, job_id, dict(lease)
        self.clock, self.current = clock or time.time, None

    def credentials(self):
        now = self.clock()
        if self.current is None or self.current[0] - now <= 120:
            self.current = None
            try:
                value = self.api.credentials(self.job_id, self.lease)
                now = self.clock()
                expiry = value["expiresAt"]; raw = value["credentials"]
                parts = tuple(raw[key] for key in ("tmpSecretId", "tmpSecretKey", "sessionToken"))
                if value.get("jobId") != self.job_id or type(value.get("attempt")) is not int or value.get("attempt") != self.lease.get("attempt") \
                    or isinstance(expiry, bool) or not isinstance(expiry, int) or not now + 120 < expiry <= now + 915 \
                    or value.get("inbox") != {"bucket": "mmm-inbox-1312774738", "region": "ap-shanghai"} \
                    or value.get("mirror") != {"bucket": "mmm-mirror-1312774738", "region": "ap-shanghai"} \
                    or not all(isinstance(part, str) and part.strip() and not re.search(r"[\r\n]", part) for part in parts):
                    raise PublishError("credential_broker_failed")
                self.current = (expiry, parts)
            except PublishError as error:
                if error.code == "lease_window_closing":
                    raise
                raise PublishError("credential_broker_failed") from None
            except Exception:
                # Expired/denied sessions never fall back to process-wide or old credentials.
                raise PublishError("credential_broker_failed") from None
        return self.current[1]

    def stores(self):
        return (CosObjects("mmm-inbox-1312774738", "ap-shanghai", credential_provider=self.credentials),
            CosObjects("mmm-mirror-1312774738", "ap-shanghai", credential_provider=self.credentials))


class AtomicGitCatalog:
    repository_slug = "llxlzx/MechabellumMods"

    def __init__(self, directory: Path, branch: str, require_signed=False, signing_key=None):
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/-]{0,127}", branch) or ".." in branch or branch.endswith("/"):
            raise PublishError("unsafe_branch")
        self.directory, self.branch = directory.resolve(), branch
        self.require_signed, self._signing_key = require_signed, signing_key

    def catalog_signature(self, catalog: bytes, *, sign=False):
        if not self.require_signed:
            return catalog
        environment = scanner_environment()
        if sign:
            if not self._signing_key:
                raise PublishError("catalog_signing_unavailable")
            environment["AUTHOR_CATALOG_SIGNING_KEY"] = self._signing_key
        try:
            script = Path(__file__).with_name("catalog-signature.cjs")
            signed = subprocess.run(["node", str(script), "--sign" if sign else "--verify"],
                input=catalog, env=environment, capture_output=True, check=True, timeout=30)
        except (OSError, subprocess.SubprocessError):
            raise PublishError("catalog_signing_unavailable" if sign else "invalid_catalog_signature") from None
        return signed.stdout if sign else catalog

    def command(self, args, data=None, env=None, stdin=None):
        try:
            result = subprocess.run(["git", "-C", str(self.directory), *args], input=data, stdin=stdin,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, env={**os.environ, **(env or {}), "GIT_TERMINAL_PROMPT": "0"},
                check=False, timeout=180)
        except (OSError, subprocess.TimeoutExpired):
            raise PublishError("git_failed") from None
        if result.returncode:
            raise PublishError("git_push_conflict" if args and args[0] == "push" else "git_failed")
        return result.stdout

    def snapshot(self) -> tuple[str, bytes]:
        self.command(["fetch", "--no-tags", "origin", self.branch])
        head = self.command(["rev-parse", "FETCH_HEAD"]).decode().strip()
        raw = self.command(["show", head + ":catalog.json"])
        return head, self.catalog_signature(raw)

    def verify_target(self):
        urls = {prefix + suffix for prefix in ("https://github.com/", "git@github.com:", "ssh://git@github.com/")
                for suffix in (self.repository_slug, self.repository_slug + ".git")}
        if any(self.command(["remote", "get-url", *options, "origin"]).decode().strip() not in urls
               for options in (["--all"], ["--push", "--all"])):
            raise PublishError("unexpected_catalog_repository")
        refs = self.command(["ls-remote", "--symref", "origin", "HEAD"]).decode().splitlines()
        if "ref: refs/heads/" + self.branch + "\tHEAD" not in refs:
            raise PublishError("unexpected_catalog_branch")

    def verify_payloads_at(self, rev, payloads):
        for payload in payloads:
            with payload.source.open("rb") as src:
                blob = self.command(["hash-object", "--stdin"], stdin=src).strip()
            if self.command(["rev-parse", rev + ":" + payload.target]).strip() != blob:
                raise PublishError("committed_payload_mismatch")

    def download_blob(self, revision, target, destination, expected_size):
        obj = revision + ":" + target
        if self.command(["cat-file", "-t", obj]).strip() != b"blob" or self.command(
                ["cat-file", "-s", obj]).strip() != str(expected_size).encode():
            raise PublishError("committed_payload_mismatch")
        try:
            with destination.open("xb") as handle:
                subprocess.run(["git", "-C", str(self.directory), "cat-file", "blob", obj], stdout=handle,
                    stderr=subprocess.DEVNULL, check=True, timeout=180)
        except (OSError, subprocess.SubprocessError):
            raise PublishError("git_failed") from None

    def candidate_commit(self, parent: str, catalog: bytes, payloads: list[Payload], job_id: str, previous=None) -> str:
        # A private index means no reset/checkout or changes to the maintainer's worktree.
        with tempfile.TemporaryDirectory(prefix="author-git-index-") as directory:
            env = {"GIT_INDEX_FILE": str(Path(directory) / "index"), "GIT_AUTHOR_NAME": "Mod author publisher", "GIT_AUTHOR_EMAIL": "mod-publisher@users.noreply.github.com",
                "GIT_COMMITTER_NAME": "Mod author publisher", "GIT_COMMITTER_EMAIL": "mod-publisher@users.noreply.github.com"}
            self.command(["read-tree", parent], env=env)
            for payload in payloads:
                with payload.source.open("rb") as handle:
                    sha = self.command(["hash-object", "-w", "--stdin"], env=env, stdin=handle).decode().strip()
                self.command(["update-index", "--add", "--cacheinfo", f"100644,{sha},{payload.target}"], env=env)
            sha = self.command(["hash-object", "-w", "--stdin"], data=catalog, env=env).decode().strip()
            self.command(["update-index", "--add", "--cacheinfo", f"100644,{sha},catalog.json"], env=env)
            tree = self.command(["write-tree"], env=env).decode().strip()
            parents = ["-p", parent] + (["-p", previous] if previous and previous != parent else [])
            return self.command(["commit-tree", tree, *parents], data=f"Publish author submission {job_id}\n".encode(), env=env).decode().strip()

    def commit(self, parent, catalog, payloads, job, payload_entry, authorize):
        branch = "author-updates/" + job["jobId"]
        if branch == self.branch:
            raise PublishError("unsafe_branch")
        ref = "refs/heads/" + branch
        remote = self.command(["ls-remote", "--heads", "origin", ref]).decode().strip()
        previous = None
        current_scan = False
        if remote:
            self.command(["fetch", "--no-tags", "origin", ref])
            previous = self.command(["rev-parse", "FETCH_HEAD"]).decode().strip()
            old_base = self.command(["rev-parse", previous + "^1"]).decode().strip()
            stored = self.catalog_signature(self.command(["show", previous + ":catalog.json"]))
            old_entry = authoritative_catalog_entry(stored, job["grant"]["id"]) or {}
            # Rebuild the exact old tree. Only scan time and engine can vary
            # between clean checks of the same privately hashed bytes.
            receipt = old_entry.get("securityScan") or {}
            old_time = receipt.get("scannedAt") if isinstance(receipt, dict) else None
            old_engine = receipt.get("engine") if isinstance(receipt, dict) else None
            if not isinstance(old_time, str) or not re.fullmatch(r"\d{4}-\d\d-\d\dT[\d:.]+Z", old_time) \
                or not isinstance(old_engine, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,79}", old_engine):
                raise PublishError("review_branch_changed")
            try:
                timestamp = datetime.fromisoformat(old_time)
                if not datetime.fromisoformat(job["createdAt"]) <= timestamp <= datetime.now(timezone.utc):
                    raise ValueError()
            except (ValueError, TypeError, KeyError):
                raise PublishError("review_branch_changed") from None
            current_scan = old_engine == payload_entry["securityScan"]["engine"]
            old_payload = {**payload_entry, "securityScan": {**payload_entry["securityScan"], "scannedAt": old_time, "engine": old_engine}}
            old_base_catalog = self.catalog_signature(self.command(["show", old_base + ":catalog.json"]))
            old_catalog, _ = rebuild_catalog(old_base_catalog, job, old_payload)
            if self.require_signed:
                signed_fields = json.loads(stored)
                del signed_fields["catalogSigned"]
                if signed_fields != json.loads(old_catalog):
                    raise PublishError("review_branch_changed")
                # ECDSA signatures need not be byte-identical after another sign.
                # Preserve the verified bytes while comparing the whole PR tree.
                old_catalog = stored
            expected = self.candidate_commit(old_base, old_catalog, payloads, job["jobId"])
            tree = lambda rev: self.command(["rev-parse", rev + "^{tree}"]).strip()
            if tree(expected) != tree(previous):
                raise PublishError("review_branch_changed")
        if previous and old_base == parent and current_scan:
            head = previous
        else:
            head = self.candidate_commit(parent, self.catalog_signature(catalog, sign=True), payloads, job["jobId"], previous)
            authorize()
            self.command(["push", "origin", head + ":" + ref])
        self.protect_and_merge(branch, head, authorize)

    def gh(self, args, accept_pending=False):
        try:
            repo = [] if args[0] == "api" else ["--repo", self.repository_slug]
            result = subprocess.run(["gh", *args, *repo], cwd=self.directory,
                capture_output=True, timeout=45, check=False)
        except (OSError, subprocess.TimeoutExpired):
            raise PublishError("review_request_failed") from None
        if accept_pending and result.returncode == 8:
            raise PublishError("review_checks_pending")
        if accept_pending and result.returncode == 1 and result.stderr.startswith((
                b"no checks reported on the '", b"no required checks reported on the '")):
            raise PublishError("review_checks_pending")
        # gh pr checks can return 1 with a JSON report when a check has failed.
        if accept_pending and result.returncode == 1 and result.stdout.strip().startswith(b"["):
            return result.stdout
        if result.returncode:
            raise PublishError("review_request_failed")
        return result.stdout

    def gh_json(self, args, response_type, **options):
        try:
            value = json.loads(self.gh(args, **options))
        except (ValueError, RecursionError):
            raise PublishError("review_request_failed") from None
        if not isinstance(value, response_type) or (isinstance(value, list) and any(not isinstance(row, dict) for row in value)):
            raise PublishError("review_request_failed")
        return value

    def required_checks(self, number, head):
        return self.gh_json(["pr", "checks", number, "--required", "--json", "name,bucket"], list, accept_pending=True)

    def protect_and_merge(self, branch, head, authorize):
        fields = "number,baseRefName,headRefName,headRefOid,isCrossRepository,state,reviewDecision"
        arguments = ["pr", "list", "--state", "all", "--head", branch, "--base", self.branch, "--limit", "2", "--json", fields]
        pulls = self.gh_json(arguments, list)
        if not pulls:
            authorize()
            self.gh(["pr", "create", "--base", self.branch, "--head", branch, "--title", "Update Mod: " + branch,
                     "--body", "Scanned author submission. Required catalog and file checks run before publication."])
            raise PublishError("review_checks_pending")
        if len(pulls) != 1 or pulls[0].get("isCrossRepository") is not False or pulls[0].get("baseRefName") != self.branch \
            or pulls[0].get("headRefName") != branch or pulls[0].get("headRefOid") != head:
            raise PublishError("review_branch_changed")
        pr = pulls[0]
        if pr.get("state") != "OPEN":
            if pr.get("state") == "MERGED":
                return
            raise PublishError("review_closed")
        if type(pr.get("number")) is not int or pr["number"] < 1:
            raise PublishError("review_request_failed")
        number = str(pr["number"])
        checks = self.required_checks(number, head)
        required = {"validate", "Scan catalog files and assembled DLLs"}
        if pr.get("reviewDecision") == "CHANGES_REQUESTED" or any(check.get("bucket") not in ("pass", "pending") for check in checks):
            raise PublishError("review_checks_failed")
        if (pr.get("reviewDecision") == "REVIEW_REQUIRED" or any(check.get("bucket") == "pending" for check in checks)
                or not required.issubset({check.get("name") for check in checks})):
            raise PublishError("review_checks_pending")
        authorize()
        merged = self.gh_json(["api", "--method", "PUT", "repos/" + self.repository_slug + "/pulls/" + number + "/merge",
            "-f", "sha=" + head, "-f", "merge_method=merge"], dict)
        if merged.get("merged") is not True:
            raise PublishError("review_request_failed")


def authoritative_catalog_entry(raw: bytes, mod_id: str):
    """Validate the complete trusted Git catalog before copying it to the mirror."""
    try:
        if not isinstance(raw, bytes) or not 0 < len(raw) <= MAX_CATALOG:
            raise ValueError("invalid_catalog")
        catalog = json.loads(raw.decode("utf-8"))
        if not isinstance(catalog, dict) or not isinstance(catalog.get("mods"), list):
            raise ValueError("invalid_catalog")
        mods = catalog["mods"]
        if any(not isinstance(entry, dict) or not isinstance(entry.get("id"), str) or not entry["id"].strip() for entry in mods):
            raise ValueError("invalid_catalog")
        if len({entry["id"].casefold() for entry in mods}) != len(mods):
            raise ValueError("invalid_catalog")
        # Python's parser accepts NaN and escaped lone surrogates; strict client
        # JSON readers do not. Do not repair the public mirror with such a file.
        json.dumps(catalog, ensure_ascii=False, allow_nan=False).encode("utf-8")
        return next((entry for entry in mods if entry["id"] == mod_id), None)
    except (ValueError, TypeError, UnicodeError, RecursionError):
        raise PublishError("invalid_catalog") from None


def catalog_job_state(raw: bytes, job: dict) -> str:
    entry = authoritative_catalog_entry(raw, job["grant"]["id"])
    if entry is None:
        return "baseline" if job["mode"] == "approved_new" and job.get("expectedEntrySha256") is None else "changed"
    receipt = entry.get("publisherReceipt")
    if isinstance(receipt, dict) and receipt.get("jobId") == job["jobId"]:
        return "committed"
    return "baseline" if entry_hash(entry) == job.get("expectedEntrySha256") else "changed"


def require_previous_mirror_releases(raw, job_id, mirror):
    # A previous Git merge may be waiting for its own job-scoped COS upload.
    # Only that job has authority for those payloads. Keep its new references
    # out of COS until its complete catalog has been published there.
    foreign = [row for row in json.loads(raw)["mods"]
               if isinstance(row.get("publisherReceipt"), dict) and row["publisherReceipt"].get("jobId") != job_id]
    if not foreign:
        return
    try:
        previous = mirror.read_catalog()
        authoritative_catalog_entry(previous, foreign[0]["id"])
        stored = {row["id"]: row for row in json.loads(previous)["mods"]}
        for row in foreign:
            old = stored.get(row["id"], {})
            if any(old.get(key) != row.get(key) for key in
                   ("file", "parts", "bundle", "sha256", "size", "preview", "previewSha256")):
                raise ValueError()
    except Exception:
        raise PublishError("catalog_repair_pending") from None


def synchronize_mirror_catalog(job_id, job, lease, api, mirror, repository, payload_entry=None, changed=False):
    """Repair to a stable authoritative Git snapshot, using only catalog Get/Put.

    COS PutObject has no verified destination CAS in this integration. Bounded
    read/write/read/recheck repair narrows races; an external writer can still
    change the catalog after our last check. Never claim global atomicity.
    """
    for _ in range(5):
        try:
            commit, raw = repository.snapshot()
            authoritative_catalog_entry(raw, job["grant"]["id"])
            if payload_entry is not None and not changed:
                try:
                    _, needs_commit = rebuild_catalog(raw, job, payload_entry)
                    # A maintainer can revert our receipt to the original baseline.
                    # That is a conflict, not a successful publication of this job.
                    changed = needs_commit
                except PublishError as error:
                    if error.code not in ("catalog_entry_changed", "catalog_entry_missing", "version_conflict"):
                        raise
                    changed = True
            require_previous_mirror_releases(raw, job_id, mirror)
            # Foreign-receipt checks may be slow. Re-read Git and reauthorize next
            # to the actual mutable pointer write, narrowing the stale-write window.
            latest, _ = repository.snapshot()
            if latest != commit:
                continue
            digest = hashlib.sha256(raw).hexdigest()
            api.authorize_sync(job_id, lease, digest)
            mirror.put_catalog(raw)
            if hashlib.sha256(mirror.read_catalog()).hexdigest() != digest:
                raise PublishError("mirror_catalog_mismatch")
            latest, _ = repository.snapshot()
            if latest == commit:
                return commit, digest, changed
        except Exception:
            # A later claim can repair from Git even when this submission's
            # original staging objects have gone away. Never downgrade auth.
            raise PublishError("catalog_repair_pending") from None
    raise PublishError("catalog_repair_pending")


def process_job(job_id: str, api, inbox, mirror, repository, credential_factory=None, scanner=None, site_sync=None) -> str:
    if not isinstance(job_id, str) or not SAFE_JOB.fullmatch(job_id):
        return "invalid_job_id"
    lease = None
    try:
        claimed = api.claim(job_id); job = claimed["job"]
        lease = {"leaseToken": claimed["leaseToken"], "attempt": claimed["attempt"]}
        if job.get("jobId") != job_id:
            raise PublishError("invalid_manifest")
        inspect_manifest(job)
        try:
            initial_head, initial_catalog = repository.snapshot()
            initial_state = catalog_job_state(initial_catalog, job)
        except PublishError as error:
            if error.code not in ("invalid_catalog", "git_failed"):
                raise
            # A repair retry must stay recoverable while the authoritative file
            # is temporarily unreadable or invalid; never copy it or use inbox data.
            raise PublishError("catalog_repair_pending") from None
        if claimed.get("repairOnly") is True and initial_state != "committed":
            raise PublishError("catalog_repair_pending")
        if credential_factory is not None:
            inbox, mirror = credential_factory(job, lease)
        if initial_state == "changed":
            # The old job may have left a stale mirror before another writer
            # changed this Mod. Recovery needs no inbox bytes or Git/payload write.
            synchronize_mirror_catalog(job_id, job, lease, api, mirror, repository, changed=True)
            raise PublishError("catalog_entry_changed")
        require_previous_mirror_releases(initial_catalog, job_id, mirror)
        with tempfile.TemporaryDirectory(prefix="author-publish-") as directory:
            committed_source = (repository, initial_head) if initial_state == "committed" else None
            payload_entry, payloads = verified_payloads(job, inbox, Path(directory), committed_source)
            # Refuse obsolete baselines or versions before placing unlisted bytes in
            # the public mirror. The same checks run again after every git conflict.
            _, baseline = repository.snapshot(); rebuild_catalog(baseline, job, payload_entry)
            # Only maintainer-controlled scanner configuration can authorize bytes.
            # Every object and the reassembled DLL must pass before any public write.
            scanner = scanner if scanner is not None else configured_scanner()
            assembled = Path(directory) / "assembled.dll" if job["grant"]["kind"] == "parts" else None
            payload_entry["securityScan"] = {**scan_payloads(payloads, assembled, scanner,
                (payload_entry["sha256"], payload_entry["size"]) if assembled is not None else None), "sha256": payload_entry["sha256"]}
            # Scanner audit metadata also counts towards the final directory budget.
            rebuild_catalog(baseline, job, payload_entry)
            if committed_source is None:
                for attempt in range(4):
                    parent, raw = repository.snapshot(); updated, needs_commit = rebuild_catalog(raw, job, payload_entry)
                    if not needs_commit:
                        break
                    api.authorize(job_id, lease)
                    try:
                        repository.commit(parent, updated, payloads, job, payload_entry, lambda: api.authorize(job_id, lease))
                    except PublishError as error:
                        if error.code == "git_push_conflict" and attempt < 3:
                            continue
                        raise
                    break
                else:
                    raise PublishError("git_push_conflict")
            # An open proposal or queued merge cannot release even an unlisted
            # object to COS. Read the default branch back before touching COS.
            committed_head, committed = repository.snapshot()
            if catalog_job_state(committed, job) != "committed":
                raise PublishError("review_checks_pending")
            rebuild_catalog(committed, job, payload_entry)
            entry = authoritative_catalog_entry(committed, job["grant"]["id"])
            stored_scan = entry.get("securityScan")
            if not isinstance(stored_scan, dict) or any(stored_scan.get(k) != payload_entry["securityScan"][k]
                    for k in ("result", "sha256", "files", "payloadSetSha256")):
                raise PublishError("committed_payload_mismatch")
            repository.verify_payloads_at(committed_head, payloads)
            for payload in payloads:
                api.authorize_sync(job_id, lease); mirror.upload_payload(payload)
            commit, digest, changed = synchronize_mirror_catalog(job_id, job, lease, api, mirror, repository, payload_entry)
            if changed:
                raise PublishError("catalog_entry_changed")
            if site_sync is not None:
                api.authorize_sync(job_id, lease, digest)
                # A failed site update stays in the durable repair queue. The Git receipt
                # and verified mirror files can be reused by the next scheduled attempt.
                try:
                    site_sync(digest, job_id, lease)
                except Exception:
                    raise PublishError("catalog_repair_pending") from None
            api.result(job_id, {**lease, "status": "published", "commitSha": commit, "catalogSha256": digest, "mirrorCatalogSha256": digest})
            return "published"
    except Exception as error:
        code = error.code if isinstance(error, PublishError) else "unexpected_failure"
        if lease is not None:
            try:
                api.result(job_id, {**lease, "status": "failed", "error": code})
            except Exception:
                pass
        return code


def drain(api, inbox, mirror, repository, preferred: str | None = None, credential_factory=None, site_sync=None) -> list[tuple[str, str]]:
    # Drain the durable queue, not only the dispatch's hint: triggers may be consolidated.
    ids = [item["jobId"] for item in api.queue()]
    if not ids:
        return []
    # A scanner bootstrap failure leaves every job queued for the next run.
    # File-specific failures are handled after claim and still block publication.
    scanner = configured_scanner()
    scanner.ensure_ready(time.monotonic() + SCAN_BATCH_SECONDS)
    if preferred and preferred in ids:
        ids.remove(preferred); ids.insert(0, preferred)
    results = []
    for job_id in dict.fromkeys(ids):
        status = process_job(job_id, api, inbox, mirror, repository, credential_factory, scanner, site_sync)
        results.append((job_id, status))
        label = job_id if isinstance(job_id, str) and SAFE_JOB.fullmatch(job_id) else "invalid-job"
        print(f"{label}: {status}")
        if status == "publication_busy":
            break
    return results


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Drain trusted author updates; configure secrets using environment variables.")
    parser.add_argument("--repo-dir", type=Path, required=True); parser.add_argument("--branch", default="master"); parser.add_argument("--job-id", default=None)
    check = parser.add_mutually_exclusive_group()
    check.add_argument("--queue-status", action="store_true", help="Record runner liveness and report whether a job is due.")
    check.add_argument("--probe-queue", action="store_true", help="Check queue access without updating liveness or claiming work.")
    parser.add_argument("--site-catalog-script", type=Path, help="Trusted website synchronizer from the protected repository.")
    args = parser.parse_args(argv)
    try:
        api = AuthorApi(os.environ.get("AUTHOR_PUBLISH_API_BASE_URL", ""), os.environ.get("PUBLISH_RUNNER_TOKEN", ""))
        if args.probe_queue:
            api.probe_queue()
            print("connected")
            return 0
        if args.queue_status:
            print("pending" if api.queue() else "empty")
            return 0
        mode = os.environ.get("AUTHOR_COS_CREDENTIAL_MODE", "broker")
        if mode == "broker":
            inbox, mirror = None, None
            credential_factory = lambda job, lease: BrokerSession(api, job["jobId"], lease).stores()
        elif mode == "legacy":
            credential_factory = None
            inbox = CosObjects(os.environ.get("INBOX_COS_BUCKET", "mmm-inbox-1312774738"), os.environ.get("COS_REGION", "ap-shanghai"),
                os.environ.get("INBOX_COS_SECRET_ID", ""), os.environ.get("INBOX_COS_SECRET_KEY", ""), os.environ.get("INBOX_COS_SESSION_TOKEN", ""))
            mirror = CosObjects(os.environ.get("MIRROR_COS_BUCKET", "mmm-mirror-1312774738"), os.environ.get("COS_REGION", "ap-shanghai"),
                os.environ.get("MIRROR_COS_SECRET_ID", ""), os.environ.get("MIRROR_COS_SECRET_KEY", ""), os.environ.get("MIRROR_COS_SESSION_TOKEN", ""))
        else:
            raise PublishError("runner_not_configured")
        key = os.environ.pop("AUTHOR_CATALOG_SIGNING_KEY", None)
        require_signed = os.environ.get("AUTHOR_REQUIRE_CATALOG_SIGNATURE") == "1"
        if require_signed and (not key or not args.site_catalog_script):
            raise PublishError("catalog_signing_unavailable")
        repository = AtomicGitCatalog(args.repo_dir, args.branch, require_signed=require_signed, signing_key=key)
        repository.verify_target()
        site_sync = None
        if args.site_catalog_script:
            script = args.site_catalog_script.resolve(strict=True)

            def site_sync(digest, job_id, lease):
                subprocess.run(["node", str(script), "--scheduled", digest],
                               input=json.dumps({"jobId": job_id, **lease}), text=True, check=True, timeout=420)

        results = drain(api, inbox, mirror, repository, args.job_id, credential_factory, site_sync)
        return 0 if all(status in ("published", "publication_busy", "review_checks_pending") for _, status in results) else 1
    except Exception as error:
        print(error.code if isinstance(error, PublishError) else "unexpected_failure")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
