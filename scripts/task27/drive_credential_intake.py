"""Short-lived operator for P22 STAGING. Reads provider token from a private pipe."""
import argparse
from base64 import urlsafe_b64decode, urlsafe_b64encode
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import secrets
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from provision_drive_oauth import NoRedirect, ORIGIN, REDIRECT, Stop, check, private_json, target

ROUTE = "/_staging/drive-credentials"
WINDOW = "P22_CREDENTIAL_INTAKE"
NAMES = ("P22_DRIVE_CLIENT_ID", "P22_DRIVE_CLIENT_SECRET", "P22_DRIVE_PICKER_KEY")
MODES = ("P22_STAGING_SYNTHETIC", "P22_STAGING_GOOGLE", "P22_DRIVE_BOOTSTRAP",
         "P22_MIGRATION_MODE", "P22_DRIVE_VAULT_MIGRATION")


def emit(status, **fields):
    print(json.dumps({"status": status, **fields}), flush=True)


def encode(data):
    return urlsafe_b64encode(data).decode("ascii").rstrip("=")


def decode(data):
    return urlsafe_b64decode(data + "=" * (-len(data) % 4))


def credentials(payload):
    web, picker = payload["web"], payload["picker"]
    check(web["project_id"] == "sulfi-p22-drive" and
          re.fullmatch(r"48133443133-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com", web["client_id"]),
          "GOOGLE_PROJECT_MISMATCH")
    check(web["redirect_uris"] == [REDIRECT] and web.get("javascript_origins", []) in ([], [ORIGIN]),
          "GOOGLE_ORIGIN_MISMATCH")
    check(re.fullmatch(r"GOCSPX-[A-Za-z0-9_-]{16,128}", web["client_secret"]) and
          re.fullmatch(r"AIza[A-Za-z0-9_-]{35}", picker), "GOOGLE_CREDENTIAL_FORMAT")
    return dict(zip(NAMES, (web["client_id"], web["client_secret"], picker), strict=True))


def main(args, token):
    check(re.fullmatch(r"nrz_[A-Za-z0-9_-]{20,}", token), "ONREZA_PROTECTED_ACCESS_REQUIRED")
    opener = urllib.request.build_opener(NoRedirect())
    passport = private_json(args.passport)

    def http(url, *, bearer=None, method=None, body=None, browser_form=False, headers=None):
        req_headers = dict(headers or {})
        if bearer:
            req_headers["Authorization"] = "Bearer " + bearer
        if body is not None:
            req_headers["Content-Type"] = "application/json"
        if browser_form:
            req_headers["Origin"] = ORIGIN
        req = urllib.request.Request(url, data=body, method=method, headers=req_headers)
        try:
            with opener.open(req, timeout=16) as response:
                return response.status, response.headers, response.read(2_500_000)
        except urllib.error.HTTPError as exc:
            return exc.code, exc.headers, b""

    def read(path):
        status, _, data = http("https://api.onreza.ru" + path, bearer=token)
        check(status == 200, "ONREZA_READ_FAILED")
        return json.loads(data)

    project, service, env = target(passport, read)
    product = read("/v1/projects/" + project)
    check(product.get("branch") == "deploy/task26-hobby-context" and
          product.get("autoDeployEnabled") is True, "STAGING_BRANCH_MISMATCH")
    status, headers, _ = http(ORIGIN + "/healthz")
    check(status == 200 and headers.get("x-onreza-commit-sha") == args.release and
          headers.get("x-onreza-deployment-id") == passport["activeDeploymentId"], "STAGING_RELEASE_MISMATCH")

    def cli(operation, tail=(), value=None):
        result = subprocess.run(
            [str(args.cli), "env", operation, "--project-id", project, "--service", service,
             "--environment", env, "--json", *tail], input=value, text=True, capture_output=True,
            timeout=30, env={**os.environ, "NRZ_TOKEN": token},
        )
        check(result.returncode == 0, "ONREZA_CONFIG_" + operation.upper() + "_FAILED")
        return json.loads(result.stdout)["envVars"] if operation == "list" else None

    def settings():
        return {row.get("key", row.get("name")): row for row in cli("list")}

    def before_write(rows, new=()):
        check(all(k not in rows or rows[k].get("value") in ("off", "disabled") for k in MODES),
              "ACTIVE_OAUTH_OR_MIGRATION_WINDOW")
        check(not set(new).intersection(rows), "SETTINGS_ALREADY_PRESENT")
        check(rows.get("P22_ENVIRONMENT", {}).get("value") == "staging", "STAGING_ENVIRONMENT_REQUIRED")

    def remote(suffix, bearer=None, method=None, body=None, browser_form=False):
        return http(ORIGIN + ROUTE + suffix, bearer=bearer, method=method, body=body,
                    browser_form=browser_form)

    before_write(settings(), (*NAMES, WINDOW))
    check(remote("")[0] == 404, "INTAKE_NOT_CLOSED")
    private = rsa.generate_private_key(public_exponent=65537, key_size=3072)
    public = private.public_key()
    public_key = encode(public.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo))
    owner, operator = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    until = int(time.time() * 1000) + args.minutes * 60_000
    config = {"owner": sha256(owner.encode()).hexdigest(), "operator": sha256(operator.encode()).hexdigest(),
              "key": public_key, "until": until}

    def open_envelope(data):
        box = json.loads(data)
        key = private.decrypt(decode(box["boxed"]), padding.OAEP(
            mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None))
        return json.loads(AESGCM(key).decrypt(decode(box["iv"]), decode(box["sealed"]), None))

    window_attempted = True
    try:
        cli("set", [WINDOW, "--stdin", "--secret"], json.dumps(config))
        while time.time() * 1000 < until:
            status, headers, data = remote("/challenge", owner)
            if status == 200:
                check(json.loads(data) == {"key": public_key} and
                      "no-store" in headers.get("Cache-Control", ""), "CHALLENGE_MISMATCH")
                break
            time.sleep(4)
        else:
            raise Stop("ONREZA_INTAKE_CONFIG_NOT_LIVE")
        check(remote("/challenge")[0] == 404 and remote("/take", owner, "POST")[0] == 404 and
              remote("/take", operator, "POST")[0] == 204, "LIVE_PERMISSION_CHECK_FAILED")
        if args.probe:
            synthetic = {"test": "P22 credential window: no Google credentials"}
            key, nonce = os.urandom(32), os.urandom(12)
            box = public.encrypt(key, padding.OAEP(mgf=padding.MGF1(algorithm=hashes.SHA256()),
                                                  algorithm=hashes.SHA256(), label=None))
            body = json.dumps({"boxed": encode(box), "iv": encode(nonce),
                               "sealed": encode(AESGCM(key).encrypt(nonce, json.dumps(synthetic).encode(), None))}).encode()
            check(remote("/submit", owner, "POST", body, True)[0] == 202 and
                  remote("/submit", owner, "POST", body, True)[0] == 404, "LIVE_REPLAY_CHECK_FAILED")
        else:
            emit("READY", url=ORIGIN + ROUTE + "#" + owner, expires=until)
        while time.time() * 1000 < until:
            status, _, data = remote("/take", operator, "POST")
            if status == 200:
                break
            check(status == 204, "INTAKE_WINDOW_INTERRUPTED")
            time.sleep(3)
        else:
            raise Stop("INTAKE_EXPIRED_NO_UPLOAD")
        payload = open_envelope(data)
        check(remote("/finish", operator, "POST")[0] == 200 and
              remote("/take", operator, "POST")[0] == 404 and remote("")[0] == 404, "LIVE_CLOSURE_UNVERIFIED")
        cli("delete", [WINDOW, "--yes"])
        check(WINDOW not in settings(), "TEMPORARY_SETTING_NOT_REMOVED")
        window_attempted = False
        if args.probe:
            check(payload == synthetic, "SYNTHETIC_DECRYPTION_MISMATCH")
            emit("PASS_LIVE_SYNTHETIC", imported=False, windowRemoved=True)
            return
        values = credentials(payload)
        rows = settings()
        before_write(rows, NAMES)
        # The provider's service config endpoint writes these overrides as a single request.
        body = json.dumps({"environmentId": env, "variables": [
            {"key": key, "value": value, "isSecret": True} for key, value in values.items()
        ]}).encode()
        endpoint = f"https://api.onreza.ru/v1/projects/{project}/services/{service}/config"
        status, _, _ = http(endpoint, bearer=token, method="PUT", body=body)
        after = settings()
        check(status in (200, 204) and all(after.get(key, {}).get("isSecret") is True for key in NAMES)
              and set(rows) <= set(after) and WINDOW not in after, "ONREZA_SECRET_READBACK_FAILED")
        emit("IMPORTED", keyCount=len(values), windowRemoved=True)
    finally:
        if window_attempted:
            try:
                remote("/finish", operator, "POST")
                if WINDOW in settings():
                    cli("delete", [WINDOW, "--yes"])
                emit("WINDOW_CLEANUP", removed=WINDOW not in settings())
            except Exception:
                emit("WINDOW_CLEANUP_UNVERIFIED")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--passport", type=Path, required=True)
    parser.add_argument("--cli", type=Path, required=True)
    parser.add_argument("--release", required=True)
    parser.add_argument("--minutes", type=int, default=25)
    parser.add_argument("--probe", action="store_true")
    options = parser.parse_args()

    def interrupt(*_):
        raise Stop("OPERATOR_STOPPED")

    signal.signal(signal.SIGTERM, interrupt)
    try:
        check(2 <= options.minutes <= 30 and re.fullmatch(r"[a-f0-9]{40}", options.release), "INVALID_OPTIONS")
        main(options, sys.stdin.readline().strip())
    except Stop as exc:
        emit("BLOCKED", code=str(exc))
        sys.exit(1)
    except Exception:
        emit("BLOCKED", code="INTAKE_OR_PROVIDER_FAILURE")
        sys.exit(1)
