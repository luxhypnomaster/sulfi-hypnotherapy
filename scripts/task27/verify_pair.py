"""Report package, version, resource and signing identity for two APKs."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
from zipfile import ZipFile

PACKAGES = {"master": "ru.sulfi.sulfi_hypnotherapy",
            "client": "ru.sulfi.sulfi_hypnotherapy.clienttest"}
CERT = "0b7435682d27200e630d5837d40457fa64e905d8c43c4ea692c7e1a2d810afc6"


def require(condition, code):
    if not condition:
        raise ValueError(code)


def verify(path, edition, tools, unsigned_smoke, expected_certificate=CERT):
    with ZipFile(path) as apk:
        require(apk.testzip() is None, "APK_ZIP_INTEGRITY")
        require("lib/arm64-v8a/libapp.so" in apk.namelist(), "APK_ARM64_MISSING")
    result = subprocess.run(
        [str(tools / "aapt2"), "dump", "badging", str(path)],
        check=True, text=True, capture_output=True,
    ).stdout
    metadata = re.search(
        r"^package: name='([^']+)' versionCode='([0-9]+)' versionName='([^']+)'",
        result, re.MULTILINE,
    )
    require(metadata is not None, "APK_PACKAGE_METADATA_MISSING")
    package, code, version = metadata.groups()
    require(package == PACKAGES[edition] and int(code) > 29, "APK_IDENTITY_CHANGED")
    require(re.search(r"^(?:minSdkVersion|sdkVersion):'24'$", result, re.MULTILINE)
            and "targetSdkVersion:'36'" in result, "APK_SDK_DRIFT")
    require("application-debuggable" not in result, "APK_DEBUGGABLE")
    resources = subprocess.run(
        [str(tools / "aapt2"), "dump", "resources", str(path)],
        check=True, text=True, capture_output=True,
    ).stdout
    icon_name = "ic_launcher_client" if edition == "client" else "ic_launcher"
    icon = re.search(
        rf"\bresource\s+(0x[0-9a-fA-F]+)\s+(?:[^\s:]+:)?mipmap/{icon_name}\b",
        resources,
    )
    manifest = subprocess.run(
        [str(tools / "aapt2"), "dump", "xmltree", "--file", "AndroidManifest.xml", str(path)],
        check=True, text=True, capture_output=True,
    ).stdout
    reference = re.search(
        r"\bA:\s+(?:http://schemas\.android\.com/apk/res/)?android:icon"
        r"(?:\([^)]*\))?=@(0x[0-9a-fA-F]+)", manifest,
    )
    require(icon is not None and reference is not None and
            int(icon.group(1), 16) == int(reference.group(1), 16) and
            ("mipmap/ic_launcher_client" in resources) == (edition == "client"),
            "APK_ICON_RESOURCE_DRIFT")
    signer = subprocess.run(
        [str(tools / "apksigner"), "verify", "--verbose", "--print-certs", str(path)],
        text=True, capture_output=True,
    )
    fingerprints = re.findall(
        r"^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]+)$",
        signer.stdout, re.MULTILINE,
    )
    if unsigned_smoke:
        require(signer.returncode != 0 and not fingerprints, "SMOKE_EXPECTED_UNSIGNED")
    else:
        require(signer.returncode == 0 and fingerprints == [expected_certificate], "APK_SIGNING_IDENTITY_CHANGED")
    with path.open("rb") as apk:
        digest = hashlib.file_digest(apk, "sha256").hexdigest()
    return {
        "edition": edition, "applicationId": package, "versionCode": int(code),
        "versionName": version, "sha256": digest, "bytes": path.stat().st_size,
        "certificateSHA256": None if unsigned_smoke else expected_certificate,
        "signed": not unsigned_smoke, "debuggable": False,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--build-tools", required=True, type=Path)
    parser.add_argument("--master", required=True, type=Path)
    parser.add_argument("--client", required=True, type=Path)
    parser.add_argument("--unsigned-smoke", action="store_true")
    parser.add_argument(
        "--expected-certificate-sha256",
        type=str.lower,
        help="Public fingerprint from the independently recorded clean-install signing baseline",
    )
    args = parser.parse_args()
    expected_certificate = args.expected_certificate_sha256
    if expected_certificate is not None:
        if args.unsigned_smoke or not re.fullmatch(r"[a-f0-9]{64}", expected_certificate):
            parser.error("A 64-digit certificate SHA-256 is only valid for a signed pair")
    pair = [
        verify(getattr(args, edition), edition, args.build_tools, args.unsigned_smoke,
               expected_certificate or CERT)
        for edition in PACKAGES
    ]
    require(len({(apk["versionCode"], apk["versionName"]) for apk in pair}) == 1,
            "APK_PAIR_VERSIONS_DIFFER")
    print(json.dumps({
        "status": "UNSIGNED_SMOKE_ONLY" if args.unsigned_smoke else "SIGNED_METADATA_VERIFIED",
        "pair": pair,
    }, indent=2))
