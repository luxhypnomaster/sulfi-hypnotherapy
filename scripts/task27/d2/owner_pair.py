"""D2 review candidate. Offline, no publishing, no server or repository writes.

Build unsigned release APKs without signing secrets. In a separate reviewed
protected-main signer, consume exact approved APK bytes as data, never app code.
No signing workflow is activated by this module.
"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
from urllib.parse import urlsplit
import zipfile

REPO = "luxhypnomaster/sulfi-hypnotherapy"
OWNER = "luxhypnomaster"
CERT = "0b7435682d27200e630d5837d40457fa64e905d8c43c4ea692c7e1a2d810afc6"
FLUTTER = "c197ca5199e9ee5661e865596c9c07294dfab51c"
HOST = "protocol22-staging-protokol22.onreza.app"
WEB = "325102995568-07pk1fcqvfnkp27kkmv7ple39enin31d.apps.googleusercontent.com"
PACKAGES = {"master": "ru.sulfi.sulfi_hypnotherapy",
            "client": "ru.sulfi.sulfi_hypnotherapy.clienttest"}
# PRO deliberately unregistered until its source, ID, signing and config are approved.
PIPELINE_VERSION = "1.0-preparation"
TOOLCHAIN = {"flutter": "3.47.9", "frameworkRevision": FLUTTER,
             "engineRevision": "89c39edfdfae2949f6806e4a315c0c08522238b7",
             "dartSdkVersion": "3.13.7", "buildTools": "36.0.0"}
ICONS = {"master": "ic_launcher", "client": "ic_launcher_client"}
SCOPED_TOKENS = ("GH_TOKEN", "GITHUB_TOKEN", "NRZ_TOKEN", "GITLAB_TOKEN",
                 "CI_JOB_TOKEN", "CI_REPOSITORY_URL", "CI_REGISTRY_PASSWORD",
                 "CI_DEPENDENCY_PROXY_PASSWORD", "CI_JOB_JWT", "CI_JOB_JWT_V2")
FLAGS = frozenset({
    "SULFI_PROJECT22", "SULFI_METADATA_V1", "SULFI_P22_CATALOG_READ",
    "SULFI_P22_PACKAGE_MEDIA", "SULFI_P22_FILES_V2", "SULFI_P22_ADMIN_READ",
    "SULFI_P22_ADMIN_V1", "SULFI_P22_ADMIN_IAM_WRITES",
    "SULFI_P22_CLIENT_EVENTS", "SULFI_P22_EVENT_POLICY_APPROVED",
})
KEYS = ("SULFI_TEST_KEYSTORE_BASE64", "SULFI_TEST_STORE_PASSWORD",
        "SULFI_TEST_KEY_ALIAS", "SULFI_TEST_KEY_PASSWORD")
SIGN_CONFIRM = "SIGN_D2_EXISTING_KEY_OWNER_ONLY"
BUILD_CONFIRM = "BUILD_D2_OWNER_ONLY_NO_DEPLOY"
MAX_APK = 512 * 1024 * 1024

class GateError(Exception):
    pass

def require(condition, code):
    if not condition:
        raise GateError(code)

def sha(path):
    with Path(path).open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()

def object_digest(value):
    return hashlib.sha256(canonical(value)).hexdigest()

def read_json(path):
    require(Path(path).stat().st_size <= 1024 * 1024, "JSON_TOO_LARGE")
    return json.loads(Path(path).read_text(encoding="utf-8"))

def write_json(path, value):
    with Path(path).open("x", encoding="utf-8") as stream:
        json.dump(value, stream, sort_keys=True, indent=2)
        stream.write("\n")

def valid_hash(value, size=64):
    return isinstance(value, str) and re.fullmatch("[0-9a-f]{%d}" % size, value) is not None

def selected(a):
    apps = a.get("applications")
    require(isinstance(apps, list) and bool(apps) and
            all(isinstance(e, str) and e in PACKAGES for e in apps) and
            apps == [e for e in PACKAGES if e in apps], "APPLICATION_SELECTION_INVALID")
    return apps

def validate_approval(a):
    expected = {"authorization", "sourceSha", "versionCode", "versionName",
                "d1Status", "d1ReleaseId", "d1Generation", "p22Host",
                "legacyApi", "googleWebClientId", "flags", "applications", "previousVersionCodes"}
    require(isinstance(a, dict) and set(a) == expected, "APPROVAL_FIELDS")
    require(a["authorization"] == BUILD_CONFIRM and a["d1Status"] == "PASS",
            "D1_AND_OWNER_APPROVAL_REQUIRED")
    require(valid_hash(a["sourceSha"], 40), "SOURCE_PIN_REQUIRED")
    require(type(a["versionCode"]) is int and 29 < a["versionCode"] < 2100000000,
            "VERSION_MUST_EXCEED_29")
    apps = selected(a)
    previous = a["previousVersionCodes"]
    require(isinstance(previous, dict) and set(previous) == set(apps) and
            all(type(v) is int and 29 <= v < a["versionCode"] for v in previous.values()),
            "VERSION_NOT_ABOVE_RECORDED_MAXIMUM")
    require(isinstance(a["versionName"], str) and
            re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", a["versionName"]) is not None,
            "VERSION_NAME_INVALID")
    require(isinstance(a["d1ReleaseId"], str) and re.fullmatch(
            r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", a["d1ReleaseId"]),
            "D1_RELEASE_REQUIRED")
    require(type(a["d1Generation"]) is int and a["d1Generation"] > 0,
            "D1_GENERATION_REQUIRED")
    require(a["p22Host"] == HOST and a["googleWebClientId"] == WEB, "PUBLIC_CONFIG_PIN")
    require(isinstance(a["legacyApi"], str), "LEGACY_API_INVALID")
    u = urlsplit(a["legacyApi"])
    require(u.scheme == "https" and u.netloc == "script.google.com"
            and re.fullmatch(r"/macros/s/[A-Za-z0-9_-]+/exec", u.path)
            and not u.query and not u.fragment, "LEGACY_API_INVALID")
    require(isinstance(a["flags"], dict) and set(a["flags"]) == set(apps),
            "EDITION_FLAGS_REQUIRED")
    for edition, flags in a["flags"].items():
        require(isinstance(flags, dict) and set(flags) == FLAGS and
                all(type(v) is bool for v in flags.values()), "EXPLICIT_FLAGS_REQUIRED")
        require(flags["SULFI_P22_CATALOG_READ"] and flags["SULFI_P22_PACKAGE_MEDIA"],
                "P22_CORE_NOT_APPROVED")
        require(not flags["SULFI_P22_FILES_V2"] or flags["SULFI_P22_PACKAGE_MEDIA"],
                "V2_REQUIRES_MEDIA")
        require(not flags["SULFI_P22_ADMIN_V1"] or flags["SULFI_P22_ADMIN_READ"],
                "ADMIN_V1_REQUIRES_ADMIN")
        require(not flags["SULFI_P22_ADMIN_IAM_WRITES"] or flags["SULFI_P22_ADMIN_V1"],
                "IAM_REQUIRES_ADMIN_V1")
        require(not flags["SULFI_P22_CLIENT_EVENTS"] or flags["SULFI_P22_EVENT_POLICY_APPROVED"],
                "EVENT_POLICY_REQUIRED")
        if edition == "client":
            require(not any(flags[k] for k in (
                "SULFI_P22_ADMIN_READ", "SULFI_P22_ADMIN_V1", "SULFI_P22_ADMIN_IAM_WRITES")),
                "CLIENT_ADMIN_FORBIDDEN")
    return a

def defines(a, edition):
    require(edition in selected(a), "EDITION_INVALID")
    result = {"SULFI_EDITION": edition, "SULFI_ALCHEMIST_API": a["legacyApi"],
              "SULFI_GOOGLE_WEB_CLIENT_ID": a["googleWebClientId"]}
    result.update({k: str(v).lower() for k, v in sorted(a["flags"][edition].items())})
    return result

def command(args, *, cwd=None, env=None, capture=True, timeout=1800):
    # Inspection/build subprocesses never inherit signing secrets. Only the
    # explicit minimal keytool/apksigner signing environment may carry passwords.
    if env is None:
        env = {k: v for k, v in os.environ.items()
               if k not in KEYS and k not in SCOPED_TOKENS and not k.startswith("SULFI_SIGNING_")}
    try:
        r = subprocess.run([str(x) for x in args], cwd=cwd, env=env,
                           stdout=subprocess.PIPE if capture else None,
                           stderr=subprocess.PIPE, timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise GateError("TOOL_EXECUTION_FAILED") from None
    require(r.returncode == 0, "TOOL_NONZERO")
    return r.stdout or b""

def private_folder(path, *, create=False):
    p = Path(path).absolute()
    if create:
        p.mkdir(mode=0o700, parents=False, exist_ok=False)
    require(p.is_dir() and not p.is_symlink() and p.resolve() == p,
            "PRIVATE_DIRECTORY_REQUIRED")
    require(stat.S_IMODE(p.stat().st_mode) & 0o077 == 0, "PRIVATE_DIRECTORY_PERMISSIONS")
    return p

def tools():
    p = Path(os.environ.get("ANDROID_HOME", "")) / "build-tools" / "36.0.0"
    require(all((p / k).is_file() for k in ("aapt", "aapt2", "apksigner", "zipalign")),
            "ANDROID_BUILD_TOOLS_36_REQUIRED")
    return p

def unsigned_signature_marker(path):
    # APK signing block ends immediately before the ZIP central directory.
    # This rejects a damaged or unverified signed input as well as a valid one.
    with zipfile.ZipFile(path) as z, Path(path).open("rb") as f:
        if any(re.match(r"^META-INF/[^/]+\.(RSA|DSA|EC|SF)$", n, re.I) for n in z.namelist()):
            return True
        if z.start_dir >= 16:
            f.seek(z.start_dir - 16)
            return f.read(16) == b"APK Sig Block 42"
    return False

def inspect_apk(path, edition, a, *, signed, android_tools=None):
    p = Path(path)
    require(p.is_file() and not p.is_symlink() and 0 < p.stat().st_size <= MAX_APK,
            "APK_FILE_INVALID")
    t = android_tools or tools()
    with zipfile.ZipFile(p) as z:
        names = z.namelist()
        require(len(names) == len(set(names)) and len(names) <= 50000, "APK_ZIP_ENTRIES")
        require(sum(x.file_size for x in z.infolist()) <= 2 * MAX_APK,
                "APK_ZIP_EXPANSION")
        require(not any(n.startswith("/") or ".." in n.split("/") or
                        re.search(r"\.(?:jks|keystore|p12)$|(?:^|/)\.env(?:$|\.)", n, re.I)
                        for n in names), "UNSAFE_ZIP_CONTENT")
        require(z.testzip() is None, "APK_CRC")
        require("AndroidManifest.xml" in names and
                "assets/flutter_assets/kernel_blob.bin" not in names, "RELEASE_AOT_REQUIRED")
        libraries = sorted(n for n in names if re.fullmatch(r"lib/[^/]+/libapp\.so", n))
        require("lib/arm64-v8a/libapp.so" in libraries and
                "lib/arm64-v8a/libflutter.so" in names, "ARM64_AOT_REQUIRED")
        # These are binary string evidence only, not proof of effective flag state.
        markers = (a["legacyApi"], a["googleWebClientId"], a["p22Host"])
        for n in libraries:
            data = z.read(n)
            require(all(v.encode() in data or v.encode("utf-16le") in data for v in markers),
                    "AOT_PUBLIC_CONFIG_MARKER_MISSING")
    badging = command([t / "aapt", "dump", "badging", p], timeout=120).decode(errors="replace")
    package = re.search(r"^package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'",
                        badging, re.M)
    require(package is not None and package.groups() ==
            (PACKAGES[edition], str(a["versionCode"]), a["versionName"]), "APK_ID_OR_VERSION")
    require(re.search(r"^sdkVersion:'24'$", badging, re.M) is not None and
            re.search(r"^targetSdkVersion:'36'$", badging, re.M) is not None,
            "APK_SDK_MISMATCH")
    require("application-debuggable" not in badging and
            "application-testOnly" not in badging, "DEBUGGABLE_FORBIDDEN")
    resources = command([t / "aapt2", "dump", "resources", p], timeout=120).decode(errors="replace")
    manifest = command([t / "aapt2", "dump", "xmltree", "--file", "AndroidManifest.xml", p],
                       timeout=120).decode(errors="replace")
    icon = re.search(rf"\bresource\s+(0x[0-9a-fA-F]+)\s+(?:[^\s:]+:)?mipmap/{ICONS[edition]}\b", resources)
    reference = re.search(r"\bA:\s+(?:http://schemas\.android\.com/apk/res/)?android:icon"
                          r"(?:\([^)]*\))?=@(0x[0-9a-fA-F]+)", manifest)
    require(icon is not None and reference is not None and
            int(icon.group(1), 16) == int(reference.group(1), 16) and
            ("mipmap/ic_launcher_client" in resources) == (edition == "client"),
            "APK_ICON_RESOURCE_DRIFT")
    require(not any(re.search(r"(?:debuggable|testOnly|usesCleartextTraffic)", line) and
                    re.search(r"(?:0xffffffff|=true)", line)
                    for line in manifest.splitlines()), "UNSAFE_MANIFEST_FLAG")
    command([t / "zipalign", "-c", "-P", "16", "4", p], timeout=120)
    cert = None
    if signed:
        output = command([t / "apksigner", "verify", "--print-certs", p],
                         timeout=120).decode(errors="replace")
        digests = re.findall(r"^Signer #[0-9]+ certificate SHA-256 digest: ([0-9a-fA-F]+)$",
                             output, re.M)
        require(len(digests) == 1 and digests[0].lower() == CERT, "CERTIFICATE_MISMATCH")
        cert = CERT
    else:
        require(not unsigned_signature_marker(p), "UNSIGNED_INPUT_REQUIRED")
    return {"edition": edition, "package": PACKAGES[edition], "versionCode": a["versionCode"],
            "versionName": a["versionName"], "sha256": sha(p), "bytes": p.stat().st_size,
            "certificateSHA256": cert, "signed": signed, "debuggable": False,
            "minSdk": 24, "targetSdk": 36, "abis": [n.split("/")[1] for n in libraries],
            "zipCrc": "PASS", "publicConfigMarkers": "PASS", "iconResource": "PASS",
            "effectiveRuntimeFlags": "NOT_RUN"}

def source_preflight(source, a):
    require(not any(k in os.environ for k in (*KEYS, *SCOPED_TOKENS)) and
            not any(k.startswith("SULFI_SIGNING_") for k in os.environ),
            "BUILD_MUST_NOT_RECEIVE_SIGNING_KEYS")
    require(command(["git", "rev-parse", "HEAD"], cwd=source).decode().strip() ==
            a["sourceSha"], "SOURCE_SHA_MISMATCH")
    require(not command(["git", "status", "--porcelain", "--untracked-files=normal"],
                        cwd=source).strip(), "SOURCE_NOT_CLEAN")
    flutter = json.loads(command(["flutter", "--version", "--machine"], cwd=source))
    require(all(flutter.get(k) == v for k, v in
                {"frameworkVersion": TOOLCHAIN["flutter"], "frameworkRevision": FLUTTER,
                 "engineRevision": TOOLCHAIN["engineRevision"],
                 "dartSdkVersion": TOOLCHAIN["dartSdkVersion"]}.items()), "FLUTTER_PIN_MISMATCH")
    oauth = read_json(source / "server/alchemist/android-oauth-public.json")
    require(oauth["webClientId"] == WEB and oauth["signingSha256"] == CERT and
            oauth["authorPackage"] == PACKAGES["master"] and
            oauth["clientPackage"] == PACKAGES["client"], "SOURCE_OAUTH_PIN_MISMATCH")
    require("signingConfig = null" in
            (source / "android/app/build.gradle.kts").read_text(), "UNSIGNED_RELEASE_REQUIRED")

def build(source, root, a):
    source = Path(source).resolve()
    root = private_folder(root, create=True)
    require(not root.is_relative_to(source), "OUTPUT_OUTSIDE_SOURCE_REQUIRED")
    source_preflight(source, a)
    command(["flutter", "pub", "get", "--enforce-lockfile"], cwd=source, capture=False)
    records = []
    for edition in selected(a):
        args = ["flutter", "build", "apk", "--release", "--no-pub",
                "--build-name=" + a["versionName"], "--build-number=" + str(a["versionCode"])]
        args += ["--dart-define=" + k + "=" + v for k, v in defines(a, edition).items()]
        output = source / "build/app/outputs/flutter-apk/app-release.apk"
        output.unlink(missing_ok=True)
        command(args, cwd=source, capture=False)
        dest = root / (edition + "-unsigned.apk")
        require(output.is_file() and not output.is_symlink(), "BUILD_OUTPUT_MISSING")
        shutil.copyfile(output, dest)
        records.append(inspect_apk(dest, edition, a, signed=False))
    require(not command(["git", "diff", "--name-only", "HEAD"], cwd=source).strip(),
            "TRACKED_SOURCE_CHANGED")
    receipt = {"approvalSHA256": object_digest(a), "sourceSha": a["sourceSha"],
               "configuration": {e: defines(a, e) for e in selected(a)}, "pair": records,
               "pipelineVersion": PIPELINE_VERSION, "toolchain": TOOLCHAIN,
               "status": "UNSIGNED_QUARANTINE", "distributable": False}
    write_json(root / "unsigned-receipt.json", receipt)
    return receipt

def verified_pair(root, a, expected_receipt_sha):
    root = private_folder(root)
    require(valid_hash(expected_receipt_sha), "EXACT_RECEIPT_HASH_REQUIRED")
    receipt_path = root / "unsigned-receipt.json"
    require(not receipt_path.is_symlink() and sha(receipt_path) == expected_receipt_sha,
            "RECEIPT_HASH_MISMATCH")
    receipt = read_json(receipt_path)
    require(receipt.get("approvalSHA256") == object_digest(a) and
            receipt.get("sourceSha") == a["sourceSha"] and
            receipt.get("configuration") == {e: defines(a, e) for e in selected(a)} and
            receipt.get("pipelineVersion") == PIPELINE_VERSION and
            receipt.get("toolchain") == TOOLCHAIN and
            receipt.get("status") == "UNSIGNED_QUARANTINE" and
            receipt.get("distributable") is False, "RECEIPT_CONTEXT_MISMATCH")
    require(isinstance(receipt.get("pair"), list) and
            [r.get("edition") for r in receipt["pair"]] == selected(a),
            "EXACT_PAIR_REQUIRED")
    for edition, expected in zip(selected(a), receipt["pair"]):
        actual = inspect_apk(root / (edition + "-unsigned.apk"), edition, a, signed=False)
        require(actual == expected, "UNSIGNED_PAIR_BYTES_CHANGED")
    return receipt

def signing_guard(env):
    if env.get("GITLAB_CI") == "true":
        from gitlab_gate import matches
        require(matches(env, "sign"), "TRUSTED_GITLAB_OWNER_SIGNING_REQUIRED")
        require(all(env.get(k) for k in KEYS), "EXISTING_SIGNING_BINDINGS_REQUIRED")
        return
    expected = {"GITHUB_REPOSITORY": REPO, "GITHUB_EVENT_NAME": "workflow_dispatch",
                "GITHUB_REF": "refs/heads/main", "GITHUB_REF_PROTECTED": "true",
                "GITHUB_ACTOR": OWNER, "GITHUB_TRIGGERING_ACTOR": OWNER,
                "GITHUB_WORKFLOW_REF": REPO + "/.github/workflows/sulfi-d2-owner.yml@refs/heads/main",
                "D2_CONFIRMATION": SIGN_CONFIRM,
                "D2_PRIVATE_HANDOFF_VERIFIED": "true"}
    require(all(env.get(k) == v for k, v in expected.items()), "TRUSTED_OWNER_SIGNING_REQUIRED")
    require(valid_hash(env.get("GITHUB_SHA"), 40), "TRUSTED_WORKFLOW_SHA_REQUIRED")
    require(all(env.get(k) for k in KEYS), "EXISTING_SIGNING_BINDINGS_REQUIRED")

def sign(root, output, a, expected_receipt_sha):
    signing_guard(os.environ)
    root = private_folder(root)
    unsigned_receipt = verified_pair(root, a, expected_receipt_sha)
    output = private_folder(output, create=True)
    require(not output.is_relative_to(root) and not root.is_relative_to(output),
            "ISOLATED_OUTPUT_REQUIRED")
    t = tools()
    require(len(os.environ[KEYS[0]]) <= 2 * 1024 * 1024, "KEYSTORE_SIZE")
    key_bytes = base64.b64decode("".join(os.environ[KEYS[0]].split()), validate=True)
    require(0 < len(key_bytes) <= 1024 * 1024, "KEYSTORE_SIZE")
    # Minimal child environment; no GitHub token or base64 key.
    child_env = {k: os.environ[k] for k in ("PATH", "JAVA_HOME", "HOME", "LANG")
                 if k in os.environ}
    child_env.update({k: os.environ[k] for k in (KEYS[1], KEYS[3])})
    records = []
    with tempfile.TemporaryDirectory(prefix=".d2-sign-", dir=output) as temp:
        key = Path(temp) / "existing.keystore"
        fd = os.open(key, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, "wb") as stream:
            stream.write(key_bytes)
        cert = command(["keytool", "-exportcert", "-keystore", key,
                        "-alias", os.environ[KEYS[2]], "-storepass:env", KEYS[1]],
                       env=child_env, timeout=120)
        require(hashlib.sha256(cert).hexdigest() == CERT, "EXISTING_CERTIFICATE_MISMATCH")
        for edition, expected in zip(selected(a), unsigned_receipt["pair"]):
            src = Path(temp) / (edition + "-input.apk")
            shutil.copyfile(root / (edition + "-unsigned.apk"), src)
            require(sha(src) == expected["sha256"], "UNSIGNED_PAIR_BYTES_CHANGED")
            dst = Path(temp) / (edition + ".apk")
            command([t / "apksigner", "sign", "--ks", key, "--ks-key-alias", os.environ[KEYS[2]],
                     "--ks-pass", "env:" + KEYS[1], "--key-pass", "env:" + KEYS[3],
                     "--v4-signing-enabled", "false", "--out", dst, src],
                    env=child_env, timeout=120)
            records.append(inspect_apk(dst, edition, a, signed=True, android_tools=t))
        for edition in selected(a):
            shutil.move(Path(temp) / (edition + ".apk"), output / (edition + ".apk"))
    receipt = {"approvalSHA256": object_digest(a), "sourceSha": a["sourceSha"],
               "unsignedReceiptSHA256": expected_receipt_sha, "pair": records,
               "pipelineVersion": PIPELINE_VERSION, "toolchain": TOOLCHAIN,
               "configuration": {e: defines(a, e) for e in selected(a)},
               "status": "SIGNED_QUARANTINE", "distributable": False,
               "physicalAcceptance": "NOT_RUN", "nativeSafety": "NOT_RUN",
               "keyCleanup": "PASS"}
    write_json(output / "signed-receipt.json", receipt)
    return receipt

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["validate", "build", "verify-unsigned", "sign"])
    parser.add_argument("--approval", required=True, type=Path)
    parser.add_argument("--source", type=Path)
    parser.add_argument("--unsigned", type=Path)
    parser.add_argument("--signed", type=Path)
    parser.add_argument("--receipt-sha")
    parser.add_argument("--approval-sha", help="Independently reviewed exact approval file SHA256")
    args = parser.parse_args()
    try:
        os.umask(0o077)
        if args.action != "validate":
            require(valid_hash(args.approval_sha) and sha(args.approval) == args.approval_sha,
                    "APPROVAL_FILE_HASH_REQUIRED")
        a = validate_approval(read_json(args.approval))
        if args.action == "validate":
            print("APPROVAL_STRUCTURE_PASS; LIVE_AUTHORIZATION_NOT_PROVEN")
        elif args.action == "build":
            require(args.source is not None and args.unsigned is not None, "BUILD_PATHS_REQUIRED")
            build(args.source, args.unsigned, a)
            print("UNSIGNED_QUARANTINE_ONLY")
        elif args.action == "verify-unsigned":
            require(args.unsigned is not None, "INPUT_REQUIRED")
            verified_pair(args.unsigned, a, args.receipt_sha)
            print("UNSIGNED_PAIR_READBACK_PASS")
        else:
            require(args.unsigned is not None and args.signed is not None, "SIGN_PATHS_REQUIRED")
            sign(args.unsigned, args.signed, a, args.receipt_sha)
            print("SIGNED_QUARANTINE_ONLY; NO_DELIVERY")
    except GateError as e:
        print("BLOCKED: " + str(e))
        return 1
    except Exception:
        print("BLOCKED: UNEXPECTED_ERROR_REDACTED")
        return 1
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
