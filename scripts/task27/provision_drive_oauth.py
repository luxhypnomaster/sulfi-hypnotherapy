"""Fill inactive P22 STAGING OAuth settings with an approved credential file."""
import argparse
import base64
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import urllib.error
import urllib.request


ORIGIN = "https://protocol22-staging-protokol22.onreza.app"
REDIRECT = ORIGIN + "/_staging/drive-oauth/callback"
IDENTIFIER = re.compile(r"[A-Za-z0-9_-]{1,180}")


class Stop(Exception):
    """A sanitized operator error."""


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        return None


def check(condition, code):
    if not condition:
        raise Stop(code)


def private_json(path):
    check(not path.is_symlink() and path.is_file(), "PROTECTED_FILE_REQUIRED")
    info = path.stat()
    check(info.st_mode & 0o077 == 0 and info.st_size <= 100_000, "PROTECTED_FILE_REQUIRED")
    return json.loads(path.read_text(encoding="utf-8-sig"))


def credential_settings(path, owner_stored=False):
    item = private_json(path)
    web = {"client_id": item["client_id"]} if owner_stored else item["google_client"]["web"]
    client_id = web["client_id"]
    match = re.fullmatch(r"([0-9]+)-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com", client_id)
    check(match and match[1] != "325102995568", "SEPARATE_GOOGLE_PROJECT_REQUIRED")
    if not owner_stored:
        check(web.get("redirect_uris") == [REDIRECT], "REDIRECT_MISMATCH")
        check(web.get("javascript_origins", []) in ([], [ORIGIN]), "ORIGIN_MISMATCH")
        check(re.fullmatch(r"[A-Za-z0-9_-]{16,128}", web["client_secret"]), "CLIENT_SECRET_INVALID")
        check(re.fullmatch(r"[A-Za-z0-9_-]{20,100}", item["picker_key"]), "PICKER_KEY_INVALID")
    check(re.fullmatch(r"[^@\s]+@[^@\s]+", item["owner_email"]), "OWNER_EMAIL_INVALID")
    check(all(IDENTIFIER.fullmatch(item[key]) for key in ("folder_id", "technical_id")),
          "FOLDER_INVALID")
    settings = {
        "P22_DRIVE_CLIENT_ID": (client_id, False),
        "P22_DRIVE_OWNER_EMAIL": (item["owner_email"], True),
        "P22_DRIVE_PROBE_FOLDER_ID": (item["folder_id"], False),
        "P22_DRIVE_PROBE_TECHNICAL_ID": (item["technical_id"], False),
        "P22_DRIVE_PICKER_APP_ID": (match[1], False),
    }
    if not owner_stored:
        settings["P22_DRIVE_CLIENT_SECRET"] = (web["client_secret"], True)
        settings["P22_DRIVE_PICKER_KEY"] = (item["picker_key"], True)
    return settings


def target(passport, read):
    project, service, environment = (passport[key] for key in
                                     ("projectId", "serviceId", "platformEnvironmentId"))
    check(all(IDENTIFIER.fullmatch(value) for value in (project, service, environment)),
          "TARGET_INVALID")
    workspace = read("/v1/workspace")
    subscription = workspace["subscription"]
    check(workspace["id"] == passport["workspaceId"] and
          subscription["planSlug"] == "HOBBY" and subscription["status"] == "ACTIVE" and
          subscription["currentPeriodSettlementMode"] == "NOT_REQUIRED", "WORKSPACE_MISMATCH")
    product = read(f"/v1/projects/{project}")
    check(product["id"] == project and product["name"] == "protocol22-staging",
          "PROJECT_MISMATCH")
    services = read(f"/v1/projects/{project}/services")["services"]
    check(len(services) == 1 and services[0]["serviceId"] == service, "SERVICE_MISMATCH")
    serving = read(f"/v1/environments/{environment}/serving")
    check(serving["environmentId"] == environment and serving["address"]["url"] == ORIGIN and
          serving["observed"]["deploymentId"] == passport["activeDeploymentId"],
          "ENVIRONMENT_MISMATCH")
    return project, service, environment


def apply(args, config, run=subprocess.run):
    scope = ["--project-id", args.project, "--service", args.service,
             "--environment", args.environment, "--json"]

    def command(operation, params=(), value=None):
        result = run([str(args.cli), "env", operation, *scope, *params], input=value,
                     capture_output=True, text=True, timeout=35)
        check(result.returncode == 0, "ONREZA_ENV_" + operation.upper() + "_FAILED")
        if operation == "list":
            rows = json.loads(result.stdout)["envVars"]
            return {row.get("key", row.get("name")): row for row in rows}
        return None

    existing = command("list")
    for guard in ("P22_DRIVE_BOOTSTRAP", "P22_DRIVE_VAULT_MIGRATION",
                  "P22_STAGING_GOOGLE", "P22_STAGING_SYNTHETIC"):
        check(guard not in existing or existing[guard].get("value") == "disabled",
              "ACTIVE_OAUTH_OR_MIGRATION_WINDOW")
    if getattr(args, "owner_stored_credentials", False):
        config = dict(config)
        client_id, _ = config.pop("P22_DRIVE_CLIENT_ID")
        check(existing.get("P22_DRIVE_CLIENT_ID", {}).get("value") == client_id,
              "OWNER_CLIENT_ID_MISMATCH")
        for name in ("P22_DRIVE_CLIENT_SECRET", "P22_DRIVE_PICKER_KEY"):
            row = existing.get(name, {})
            is_secret = (row.get("isSecret") is True or row.get("secret") is True or
                         str(row.get("category", "")).upper() in ("SECRET", "SENSITIVE"))
            check(is_secret, "OWNER_SECRET_CLASSIFICATION_UNVERIFIED")
    check(not config.keys() & existing.keys(), "SETTINGS_ALREADY_PRESENT")
    if not args.apply:
        return {"status": "PREVIEW_ONLY", "keys": sorted(config)}
    written = []
    for name, (value, secret) in config.items():
        try:
            command("set", [name, "--stdin", "--secret" if secret else "--plain"], value)
        except Stop:
            return {"status": "PARTIAL_DISABLED", "written": written, "blockedAt": name}
        written.append(name)
    readback = command("list")
    check(set(written) <= readback.keys(), "ONREZA_READBACK_INCOMPLETE")
    return {"status": "CONFIGURED_DISABLED", "keys": written}


def main():
    parser = argparse.ArgumentParser()
    for name in ("passport", "credential-file", "cli"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--apply", action="store_true", help="requires owner approval")
    parser.add_argument("--owner-stored-credentials", action="store_true",
                        help="accept owner-entered named secrets without materializing them")
    args = parser.parse_args()
    token = os.environ.get("NRZ_TOKEN", "")
    check(re.fullmatch(r"nrz_[A-Za-z0-9_-]{20,}", token), "ONREZA_PROTECTED_ACCESS_REQUIRED")
    opener = urllib.request.build_opener(NoRedirect())

    def read(path):
        request = urllib.request.Request("https://api.onreza.ru" + path,
                                         headers={"Authorization": "Bearer " + token})
        with opener.open(request, timeout=20) as response:
            return json.loads(response.read(2_500_000))

    passport = private_json(args.passport)
    config = credential_settings(args.credential_file, args.owner_stored_credentials)
    args.project, args.service, args.environment = target(passport, read)
    config["P22_DRIVE_VAULT_KEY"] = (base64.b64encode(secrets.token_bytes(32)).decode(), True)
    result = apply(args, config)
    print(json.dumps(result))
    return int(result["status"] == "PARTIAL_DISABLED")


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Stop as error:
        print(json.dumps({"status": "BLOCKED", "code": str(error)}))
        raise SystemExit(1) from None
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.TimeoutExpired):
        print('{"status":"BLOCKED","code":"ONREZA_PREFLIGHT_OR_INPUT_INVALID"}')
        raise SystemExit(1) from None
