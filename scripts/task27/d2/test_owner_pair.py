import copy
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import owner_pair as d

def approval():
    flags = {k: False for k in d.FLAGS}
    flags["SULFI_P22_CATALOG_READ"] = True
    flags["SULFI_P22_PACKAGE_MEDIA"] = True
    return {"authorization": d.BUILD_CONFIRM, "sourceSha": "a" * 40,
            "versionCode": 30, "versionName": "0.4.22",
            "d1Status": "PASS", "d1ReleaseId": "11111111-2222-3333-4444-555555555555",
            "d1Generation": 52, "p22Host": d.HOST,
            "legacyApi": "https://script.google.com/macros/s/test/exec",
            "googleWebClientId": d.WEB,
            "flags": {e: dict(flags) for e in d.PACKAGES},
            "applications": list(d.PACKAGES),
            "previousVersionCodes": {e: 29 for e in d.PACKAGES}}

class Gates(unittest.TestCase):
    def test_explicit_config(self):
        a = d.validate_approval(approval())
        self.assertEqual(d.defines(a, "master")["SULFI_EDITION"], "master")
        self.assertEqual(d.defines(a, "client")["SULFI_P22_ADMIN_READ"], "false")
        self.assertEqual(len(d.defines(a, "client")), len(d.FLAGS) + 3)

    def test_reject_approval_and_version(self):
        for key, value in (("d1Status", "BLOCKED"), ("authorization", "DRAFT"),
                           ("sourceSha", "main"), ("versionCode", 29),
                           ("versionCode", True), ("p22Host", "other.invalid"),
                           ("legacyApi", "https://other.invalid/exec"),
                           ("legacyApi", "https://script.google.com/macros/s/test/exec?x=y"),
                           ("googleWebClientId", "other")):
            with self.subTest(key=key):
                a = approval()
                a[key] = value
                with self.assertRaises(d.GateError):
                    d.validate_approval(a)

    def test_reject_flags(self):
        for key, value in (("SULFI_P22_ADMIN_READ", True),
                           ("SULFI_P22_ADMIN_IAM_WRITES", True),
                           ("SULFI_P22_CLIENT_EVENTS", True),
                           ("SULFI_P22_CATALOG_READ", False),
                           ("SULFI_P22_PACKAGE_MEDIA", "true"),
                           ("SULFI_NEW_UNKNOWN", True)):
            a = approval()
            a["flags"]["client"][key] = value
            with self.assertRaises(d.GateError):
                d.validate_approval(a)
        a = approval()
        del a["flags"]["master"]["SULFI_P22_FILES_V2"]
        with self.assertRaises(d.GateError):
            d.validate_approval(a)

    def test_selection_and_monotonic_version(self):
        for apps in (["master"], ["client"], ["master", "client"]):
            a = approval()
            a["applications"] = apps
            a["flags"] = {e: a["flags"][e] for e in apps}
            a["previousVersionCodes"] = {e: 29 for e in apps}
            self.assertEqual(d.selected(d.validate_approval(a)), apps)
            for e in apps:
                self.assertEqual(d.defines(a, e)["SULFI_EDITION"], e)
            a["previousVersionCodes"][apps[0]] = 30
            with self.assertRaisesRegex(d.GateError, "VERSION_NOT_ABOVE_RECORDED_MAXIMUM"):
                d.validate_approval(a)
        for apps in ([], ["pro"], ["master", "master"], ["client", "master"], [42]):
            a = approval()
            a["applications"] = apps
            with self.assertRaises(d.GateError):
                d.validate_approval(a)

    def test_single_app_receipt_rejects_pair_or_other_edition(self):
        a = approval()
        a["applications"] = ["client"]
        a["flags"] = {"client": a["flags"]["client"]}
        a["previousVersionCodes"] = {"client": 29}
        d.validate_approval(a)
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            row = {"edition": "client", "sha256": "a" * 64}
            receipt = {"approvalSHA256": d.object_digest(a), "sourceSha": a["sourceSha"],
                       "configuration": {"client": d.defines(a, "client")},
                       "pipelineVersion": d.PIPELINE_VERSION, "toolchain": d.TOOLCHAIN,
                       "pair": [row], "status": "UNSIGNED_QUARANTINE", "distributable": False}
            f = path / "unsigned-receipt.json"
            d.write_json(f, receipt)
            with patch.object(d, "inspect_apk", return_value=row):
                d.verified_pair(path, a, d.sha(f))
            f.unlink()
            receipt["pair"].append({"edition": "master"})
            d.write_json(f, receipt)
            with self.assertRaisesRegex(d.GateError, "EXACT_PAIR_REQUIRED"):
                d.verified_pair(path, a, d.sha(f))

    def test_signing_guard_fail_closed(self):
        with self.assertRaises(d.GateError):
            d.signing_guard({})
        env = {"GITHUB_REPOSITORY": d.REPO, "GITHUB_EVENT_NAME": "workflow_dispatch",
               "GITHUB_REF": "refs/heads/main", "GITHUB_REF_PROTECTED": "true",
               "GITHUB_ACTOR": d.OWNER, "GITHUB_TRIGGERING_ACTOR": d.OWNER,
               "GITHUB_WORKFLOW_REF": d.REPO + "/.github/workflows/sulfi-d2-owner.yml@refs/heads/main",
               "D2_CONFIRMATION": d.SIGN_CONFIRM, "D2_PRIVATE_HANDOFF_VERIFIED": "true",
               "GITHUB_SHA": "b" * 40}
        env.update({k: "synthetic-test-only" for k in d.KEYS})
        d.signing_guard(env)
        for key in env:
            with self.subTest(key=key), self.assertRaises(d.GateError):
                d.signing_guard({k: v for k, v in env.items() if k != key})

    def test_gitlab_guard_fail_closed(self):
        import gitlab_gate as gl
        env = {"GITLAB_CI": "true", "CI_SERVER_URL": "https://gitlab.com",
               "CI_PROJECT_ID": gl.PROJECT_ID, "CI_PROJECT_PATH": gl.PROJECT_PATH,
               "CI_PIPELINE_SOURCE": "web", "CI_COMMIT_REF_NAME": gl.CONTROL_REF,
               "CI_COMMIT_REF_PROTECTED": "true", "CI_CONFIG_PATH": ".gitlab-ci.yml",
               "GITLAB_USER_LOGIN": gl.OWNER, "GITLAB_USER_ID": gl.OWNER_ID,
               "CI_JOB_NAME": "apk_sign",
               "CI_ENVIRONMENT_NAME": gl.SIGN_ENV, "D2_CONFIRMATION": d.SIGN_CONFIRM,
               "D2_PRIVATE_HANDOFF_VERIFIED": "true", "D2_PHASE": "release", "CI_COMMIT_SHA": "b" * 40,
               "D2_GITLAB_CONTROL_SHA": "b" * 40}
        env.update({k: "synthetic-test-only" for k in d.KEYS})
        d.signing_guard(env)
        for key in env:
            with self.subTest(key=key), self.assertRaises(d.GateError):
                d.signing_guard({k: v for k, v in env.items() if k != key})
        build = dict(env, CI_JOB_NAME="apk_build", D2_CONFIRMATION=d.BUILD_CONFIRM)
        build.pop("CI_ENVIRONMENT_NAME")
        self.assertTrue(gl.matches(build, "build"))
        self.assertFalse(gl.matches(build, "sign"))
        build["CI_PIPELINE_SOURCE"] = "push"
        self.assertFalse(gl.matches(build, "build"))

    def test_private_folder_and_secretless_build(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "out"
            d.private_folder(path, create=True)
            path.chmod(0o755)
            with self.assertRaises(d.GateError):
                d.private_folder(path)
        with patch.dict(os.environ, {d.KEYS[0]: "synthetic"}, clear=True):
            with self.assertRaisesRegex(d.GateError, "BUILD_MUST_NOT_RECEIVE_SIGNING_KEYS"):
                d.source_preflight(Path("/not-a-source"), approval())

    def test_non_signing_process_environment_has_no_key(self):
        with patch.dict(os.environ, {d.KEYS[0]: "synthetic", d.KEYS[1]: "synthetic",
                                    "SULFI_SIGNING_STORE_FILE": "synthetic", "PATH": "/bin"}, clear=True):
            with patch.object(d.subprocess, "run") as run:
                run.return_value.returncode = 0
                run.return_value.stdout = b"ok"
                self.assertEqual(d.command(["fixture"]), b"ok")
                self.assertEqual(run.call_args.kwargs["env"], {"PATH": "/bin"})

    def test_apk_readback_synthetic(self):
        a = approval()
        with tempfile.TemporaryDirectory() as temp:
            p = Path(temp) / "sample.apk"
            def fixture(extra=None, markers=True):
                with zipfile.ZipFile(p, "w") as z:
                    z.writestr("AndroidManifest.xml", b"fixture")
                    z.writestr("lib/arm64-v8a/libflutter.so", b"fixture")
                    z.writestr("lib/arm64-v8a/libapp.so",
                               "|".join([a["legacyApi"], a["googleWebClientId"], a["p22Host"]])
                               if markers else "wrong")
                    if extra:
                        z.writestr(extra, b"fixture")
            fixture()
            good = ("package: name='%s' versionCode='30' versionName='0.4.22'\n"
                    "sdkVersion:'24'\ntargetSdkVersion:'36'\n" % d.PACKAGES["master"]).encode()
            def cmd(args, **kw):
                if str(args[0]).endswith("/aapt"):
                    return good
                if str(args[0]).endswith("/aapt2"):
                    if args[2] == "resources":
                        return b"resource 0x7f010001 mipmap/ic_launcher\n"
                    return b"A: android:icon(0x01010002)=@0x7f010001\n"
                if str(args[0]).endswith("/apksigner"):
                    return ("Signer #1 certificate SHA-256 digest: " + d.CERT + "\n").encode()
                return b""
            with patch.object(d, "command", side_effect=cmd):
                r = d.inspect_apk(p, "master", a, signed=False, android_tools=Path("/fixture"))
                self.assertFalse(r["signed"])
                self.assertEqual(r["effectiveRuntimeFlags"], "NOT_RUN")
                self.assertEqual(d.inspect_apk(p, "master", a, signed=True,
                                 android_tools=Path("/fixture"))["certificateSHA256"], d.CERT)
                with self.assertRaises(d.GateError):
                    d.inspect_apk(p, "client", a, signed=False, android_tools=Path("/fixture"))
                fixture("META-INF/OLD.RSA")
                with self.assertRaisesRegex(d.GateError, "UNSIGNED_INPUT_REQUIRED"):
                    d.inspect_apk(p, "master", a, signed=False, android_tools=Path("/fixture"))
                fixture("private/test.keystore")
                with self.assertRaisesRegex(d.GateError, "UNSAFE_ZIP_CONTENT"):
                    d.inspect_apk(p, "master", a, signed=False, android_tools=Path("/fixture"))
                fixture("assets/flutter_assets/kernel_blob.bin")
                with self.assertRaisesRegex(d.GateError, "RELEASE_AOT_REQUIRED"):
                    d.inspect_apk(p, "master", a, signed=False, android_tools=Path("/fixture"))
                fixture(markers=False)
                with self.assertRaisesRegex(d.GateError, "AOT_PUBLIC_CONFIG_MARKER_MISSING"):
                    d.inspect_apk(p, "master", a, signed=False, android_tools=Path("/fixture"))

    def test_readback_rejects_changed_receipt_and_pair(self):
        a = approval()
        with tempfile.TemporaryDirectory() as temp:
            p = Path(temp)
            rows = [{"edition": e, "sha256": "a" * 64} for e in d.PACKAGES]
            r = {"approvalSHA256": d.object_digest(a), "sourceSha": a["sourceSha"],
                 "configuration": {e: d.defines(a, e) for e in d.PACKAGES},
                 "pipelineVersion": d.PIPELINE_VERSION, "toolchain": d.TOOLCHAIN,
                 "pair": rows, "status": "UNSIGNED_QUARANTINE", "distributable": False}
            path = p / "unsigned-receipt.json"
            d.write_json(path, r)
            with patch.object(d, "inspect_apk", side_effect=rows):
                d.verified_pair(p, a, d.sha(path))
            with self.assertRaisesRegex(d.GateError, "RECEIPT_HASH_MISMATCH"):
                d.verified_pair(p, a, "b" * 64)
            with patch.object(d, "inspect_apk", return_value={"edition": "wrong"}):
                with self.assertRaisesRegex(d.GateError, "UNSIGNED_PAIR_BYTES_CHANGED"):
                    d.verified_pair(p, a, d.sha(path))

if __name__ == "__main__":
    unittest.main()
