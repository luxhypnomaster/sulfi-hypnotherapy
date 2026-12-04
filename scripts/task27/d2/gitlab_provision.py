"""One-time APK control-plane preparation. No pipelines or secret-value reads/writes.
Use existing glab authentication. Render/lint; explicit stage mutates only control ref.
"""
import argparse
import hashlib
import fnmatch
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import urllib.parse
import urllib.request

PROJECT = 89848224
OWNER = 45138250
FULL_PATH = "luxhypnomaster/sulfi-hypnotherapy"
CONTROL = "release/apk-control"
PREP = "feat/task27-d2-build-preparation"
SHA = re.compile(r"[0-9a-f]{40}")
PREFIX = f"projects/{PROJECT}"
ZERO = "0" * 64
D = re.compile(r"[0-9a-f]{64}")
REQUIRED = ("SULFI_TEST_KEYSTORE_BASE64", "SULFI_TEST_STORE_PASSWORD",
            "SULFI_TEST_KEY_ALIAS", "SULFI_TEST_KEY_PASSWORD",
            "D2_PRIVATE_HANDOFF_VERIFIED")
TEMPLATE = Path(__file__).with_name("gitlab-ci.review.yml")
REGISTRY = "registry.gitlab.com/" + FULL_PATH


class Blocked(Exception):
    pass


def require(ok, code):
    if not ok:
        raise Blocked(code)


def digest(value):
    require(isinstance(value, str) and D.fullmatch(value) and value != ZERO,
            "INVALID_IMAGE_DIGEST")
    return value


def glab(path, body=None):
    # Deliberately use the existing authenticated CLI. Do not fetch/display tokens.
    args = ["glab", "api", "--hostname", "gitlab.com", path]
    if body is not None:
        args += ["--method", "POST", "--header", "Content-Type: application/json", "--input", "-"]
    env = {k: v for k, v in os.environ.items()
           if k not in ("DEBUG", "GLAB_DEBUG", "GLAB_DEBUG_HTTP", "GIT_TRACE", "GIT_CURL_VERBOSE")}
    try:
        r = subprocess.run(args, input=json.dumps(body).encode() if body is not None else None,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, timeout=60)
        require(r.returncode == 0, "GITLAB_API_DENIED_OR_UNAVAILABLE")
        return json.loads(r.stdout)
    except (OSError, subprocess.TimeoutExpired, ValueError):
        raise Blocked("GITLAB_API_DENIED_OR_UNAVAILABLE") from None


def identity():
    u = glab("user")
    require(u.get("id") == OWNER and u.get("username") == "luxhypnomaster", "WRONG_OWNER")
    p = glab(PREFIX)
    require(p.get("id") == PROJECT and p.get("path_with_namespace") == FULL_PATH,
            "WRONG_PROJECT")
    require(p.get("visibility") == "private", "PROJECT_NOT_PRIVATE")
    require(p.get("permissions", {}).get("project_access", {}).get("access_level") == 50,
            "OWNER_ROLE_REQUIRED")
    require(p.get("namespace", {}).get("kind") == "user", "GROUP_INHERITANCE_REVIEW_REQUIRED")
    require(p.get("ci_config_path") in (None, "", ".gitlab-ci.yml"), "CUSTOM_CI_PATH")
    return p


def variable_metadata():
    # The GraphQL selection intentionally excludes value and description.
    query = """query { project(fullPath: \"luxhypnomaster/sulfi-hypnotherapy\") {
      ciVariables(first: 100) { nodes { key protected masked hidden raw environmentScope variableType }
      pageInfo { hasNextPage } } } }"""
    r = glab("graphql", {"query": query})
    require(not r.get("errors"), "VARIABLE_METADATA_UNAVAILABLE")
    c = r.get("data", {}).get("project", {}).get("ciVariables")
    require(isinstance(c, dict) and c.get("pageInfo", {}).get("hasNextPage") is False,
            "VARIABLE_METADATA_INCOMPLETE")
    result = {}
    for key in REQUIRED:
        rows = [v for v in c.get("nodes", []) if v.get("key") == key]
        valid = len(rows) == 1 and rows[0].get("protected") is True and rows[0].get("raw") is True and rows[0].get("environmentScope") == "apk-signing" and rows[0].get("variableType") == "ENV_VAR"
        if key != REQUIRED[-1]:
            valid = valid and rows[0].get("masked") is True and rows[0].get("hidden") is True
        result[key] = "SCOPED_METADATA_OK" if valid else "MISSING_OR_UNSAFE"
    return {"bindings": result, "global_variable_count": sum(v.get("environmentScope") in (None, "", "*") for v in c.get("nodes", [])), "unexpected_sign_scope_count": sum(v.get("key") not in REQUIRED and fnmatch.fnmatchcase("apk-signing", v.get("environmentScope") or "*") for v in c.get("nodes", []))}


def audit():
    p = identity()
    members = glab(PREFIX + "/members/all?per_page=100")
    branches = glab(PREFIX + "/protected_branches?per_page=100")
    scope = glab(PREFIX + "/job_token_scope")
    projects = glab(PREFIX + "/job_token_scope/allowlist?per_page=100")
    groups = glab(PREFIX + "/job_token_scope/groups_allowlist?per_page=100")
    repos = glab(PREFIX + "/registry/repositories?per_page=100")
    require(all(isinstance(x, list) and len(x) < 100 for x in (members, branches, projects, groups, repos)), "AUDIT_PAGINATION_REQUIRED")
    safe = len(members) == 1 and members[0].get("id") == OWNER and members[0].get("access_level") == 50
    report = {"owner_only_members": safe, "private": True,
              "registry_enabled": p.get("container_registry_enabled"),
              "public_jobs_setting": p.get("public_jobs"),
              "builds_access_level": p.get("builds_access_level"),
              "ci_config_path": p.get("ci_config_path"),
              "variable_override_disabled": p.get("ci_pipeline_variables_minimum_override_role") == "no_one_allowed",
              "inbound_allowlist_enabled": scope.get("inbound_enabled"),
              "external_allowed_project_count": sum(x.get("id") != PROJECT for x in projects),
              "allowed_group_count": len(groups),
              "protected_rules": [{"name": x.get("name"), "force_push": x.get("allow_force_push"),
                                   "push_levels": [y.get("access_level") for y in x.get("push_access_levels", [])],
                                   "merge_levels": [y.get("access_level") for y in x.get("merge_access_levels", [])]} for x in branches],
              "apk_registry": [{"id": x.get("id"), "path": x.get("path")} for x in repos
                               if x.get("path", "").endswith(("/apk-toolchain", "/apk-signer"))],
              "variables_metadata": variable_metadata(),
              "status": "READBACK_ONLY_NOT_AUTHORIZATION"}
    return report


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def public_get(url, headers=None):
    # Public registry credentials are separate from GitLab authentication.
    opener = urllib.request.build_opener(NoRedirect())
    with opener.open(urllib.request.Request(url, headers=headers or {}), timeout=30) as r:
        b = r.read(2 * 1024 * 1024 + 1)
        require(len(b) <= 2 * 1024 * 1024, "REGISTRY_RESPONSE_TOO_LARGE")
        return b, r.headers


def public_pin(repo, tag):
    require(repo in ("library/ubuntu", "moby/buildkit"), "UNAPPROVED_IMAGE_REPOSITORY")
    require(re.fullmatch(r"[A-Za-z0-9_.-]{1,128}", tag), "BAD_IMAGE_TAG")
    params = urllib.parse.urlencode({"service": "registry.docker.io", "scope": "repository:" + repo + ":pull"})
    token = json.loads(public_get("https://auth.docker.io/token?" + params)[0])["token"]
    headers = {"Authorization": "Bearer " + token,
               "Accept": "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json"}
    base = "https://registry-1.docker.io/v2/" + repo + "/manifests/"
    body, hdr = public_get(base + tag, headers)
    index_digest = hashlib.sha256(body).hexdigest()
    require(hdr.get("Docker-Content-Digest") == "sha256:" + index_digest, "REGISTRY_DIGEST_MISMATCH")
    index = json.loads(body)
    rows = [x for x in index.get("manifests", []) if x.get("platform", {}).get("os") == "linux" and x.get("platform", {}).get("architecture") == "amd64" and x.get("platform", {}).get("variant") in (None, "", "v1")]
    require(len(rows) == 1, "AMD64_MANIFEST_INDEX_REQUIRED")
    child = rows[0]["digest"]
    require(child.startswith("sha256:"), "BAD_CHILD_DIGEST")
    pin = digest(child[7:])
    data, ch = public_get(base + child, headers)
    require(hashlib.sha256(data).hexdigest() == pin and ch.get("Docker-Content-Digest") == child,
            "CHILD_MANIFEST_DIGEST_MISMATCH")
    require(isinstance(json.loads(data).get("config"), dict), "CHILD_NOT_IMAGE_MANIFEST")
    return {"repository": repo, "tag": tag, "index": index_digest, "linux_amd64": pin}


def render(template, *, base=None, buildkit=None, builder=None, signer=None):
    if base is not None or buildkit is not None:
        require(builder is None and signer is None, "MIXED_RENDER_MODE")
        pins = {"docker.io/library/ubuntu": digest(base), "docker.io/moby/buildkit": digest(buildkit)}
        phase = '$D2_PHASE == "prepare_images" && $D2_SDK_LICENSE == "true"'
    else:
        pins = {REGISTRY + "/apk-toolchain": digest(builder), REGISTRY + "/apk-signer": digest(signer)}
        phase = '($D2_PHASE == "build" || $D2_PHASE == "release")'
    marker = '$D2_PHASE != "disabled"'
    require(template.count(marker) == 1, "WORKFLOW_TEMPLATE_CHANGED")
    result = template.replace(marker, phase)
    for name, value in pins.items():
        old = name + "@sha256:" + ZERO
        require(old in result, "IMAGE_PLACEHOLDER_MISSING")
        result = result.replace(old, name + "@sha256:" + value)
    return result


def lint(content):
    identity()
    r = glab(PREFIX + "/ci/lint", {"content": content, "dry_run": False, "include_jobs": True})
    # Do not echo merged YAML or arbitrary API errors (may contain sensitive values).
    require(r.get("valid") is True, "CI_LINT_REJECTED_REVIEW_AUTHENTICATED_UI")
    return {"valid": True, "warning_count": len(r.get("warnings", [])),
            "sha256": hashlib.sha256(content.encode()).hexdigest()}


def verified_registry_pins(tag, builder, signer):
    require(SHA.fullmatch(tag), "EXACT_BOOTSTRAP_CONTROL_SHA_REQUIRED")
    identity()
    repos = glab(PREFIX + "/registry/repositories?per_page=100")
    require(isinstance(repos, list) and len(repos) < 100, "REGISTRY_PAGINATION_REQUIRED")
    pins = {}
    for key, name, expected in (("builder", "apk-toolchain", builder), ("signer", "apk-signer", signer)):
        matching = [x for x in repos if x.get("path") == FULL_PATH + "/" + name]
        require(len(matching) == 1, "REGISTRY_REPOSITORY_NOT_VERIFIED")
        repo_id = matching[0].get("id")
        require(type(repo_id) is int and repo_id > 0, "REGISTRY_REPOSITORY_ID_INVALID")
        t = glab(f"{PREFIX}/registry/repositories/{repo_id}/tags/{tag}")
        require(t.get("digest") == "sha256:" + digest(expected), "REGISTRY_TAG_DIGEST_MISMATCH")
        pins[key] = expected
    return pins


def protection_ok(rules):
    matches = [r for r in rules if fnmatch.fnmatchcase(CONTROL, r.get("name", ""))]
    if len(matches) != 1 or matches[0].get("name") != CONTROL:
        return False
    r = matches[0]
    return bool(r.get("allow_force_push") is False
            and r.get("push_access_levels") and r.get("merge_access_levels")
            and any(x.get("access_level") == 40 for x in r["push_access_levels"])
            and all(x.get("access_level") in (0, 40) and not any(x.get(k) for k in ("user_id", "group_id", "deploy_key_id"))
                    for k in ("push_access_levels", "merge_access_levels") for x in r[k]))


def stage(config_path, base, confirmation):
    # Explicit, one-time, tightly scoped mutation. Never invokes a pipeline.
    require(confirmation == "PROVISION_APK_CONTROL_NO_PIPELINE", "EXPLICIT_PROVISION_CONFIRMATION_REQUIRED")
    require(SHA.fullmatch(base), "EXACT_BASE_SHA_REQUIRED")
    text = config_path.read_text(encoding="utf-8")
    receipt = json.loads(Path(str(config_path) + ".receipt.json").read_text(encoding="utf-8"))
    pins = receipt["pins"]
    bootstrap = set(pins) == {"base", "buildkit"}
    template = TEMPLATE.read_text(encoding="utf-8")
    if bootstrap:
        expected = render(template, base=pins["base"]["linux_amd64"], buildkit=pins["buildkit"]["linux_amd64"])
    else:
        require(set(pins) == {"builder", "signer", "image_tag"}, "UNRECOGNIZED_RECEIPT")
        confirmed = verified_registry_pins(pins["image_tag"], pins["builder"], pins["signer"])
        expected = render(template, **confirmed)
    require(text == expected and receipt["lint"]["sha256"] == hashlib.sha256(text.encode()).hexdigest(), "CONFIG_OR_RECEIPT_CHANGED")
    checked = lint(text)
    report = audit()
    require(report["owner_only_members"] and report["variable_override_disabled"] and report["registry_enabled"] is True and report["inbound_allowlist_enabled"] is True and report["external_allowed_project_count"] == 0 and report["allowed_group_count"] == 0, "PROJECT_SECURITY_REVIEW_REQUIRED")
    # Do not expose unrelated global variables to the image-builder/compiler.
    require(report["variables_metadata"]["global_variable_count"] == 0, "GLOBAL_VARIABLE_SCOPE_REVIEW_REQUIRED")
    require(report["variables_metadata"]["unexpected_sign_scope_count"] == 0, "UNEXPECTED_SIGN_ENVIRONMENT_VARIABLES")
    if not bootstrap:
        require(all(v == "SCOPED_METADATA_OK" for v in report["variables_metadata"]["bindings"].values()), "SIGNING_BINDINGS_METADATA_NOT_READY")
    for path in (TEMPLATE, Path(__file__)):
        f = glab(PREFIX + "/repository/files/" + urllib.parse.quote("scripts/task27/d2/" + path.name, safe="") + "?ref=" + base)
        require(f.get("content_sha256") == hashlib.sha256(path.read_bytes()).hexdigest(), "LOCAL_CONTROL_HELPER_PIN_MISMATCH")
    branch_query = PREFIX + "/repository/branches?search=" + urllib.parse.quote(CONTROL, safe="") + "&per_page=100"
    found = glab(branch_query)
    require(isinstance(found, list) and len(found) < 100, "CONTROL_BRANCH_QUERY_INCOMPLETE")
    rows = [x for x in found if x.get("name") == CONTROL]
    require(len(rows) <= 1, "CONTROL_BRANCH_AMBIGUOUS")
    rules = glab(PREFIX + "/protected_branches?per_page=100")
    require(isinstance(rules, list) and len(rules) < 100, "PROTECTION_QUERY_INCOMPLETE")
    if not rows:
        require(bootstrap, "BOOTSTRAP_CONTROL_MISSING")
        require(not any(fnmatch.fnmatchcase(CONTROL, r.get("name", "")) for r in rules), "EXISTING_PROTECTION_REVIEW_REQUIRED")
        prep = glab(PREFIX + "/repository/branches/" + urllib.parse.quote(PREP, safe=""))
        require(prep.get("commit", {}).get("id") == base, "PREPARATION_HEAD_CHANGED")
        tree = glab(PREFIX + "/repository/tree?ref=" + base + "&per_page=100")
        require(isinstance(tree, list) and len(tree) < 100 and not any(x.get("path") == ".gitlab-ci.yml" for x in tree), "SOURCE_CI_CONFIG_NOT_INERT")
        glab(PREFIX + "/repository/branches", {"branch": CONTROL, "ref": base})
    else:
        require(rows[0].get("commit", {}).get("id") == base, "CONTROL_HEAD_CHANGED")
    if not protection_ok(rules):
        require(bootstrap and not any(fnmatch.fnmatchcase(CONTROL, r.get("name", "")) for r in rules), "PROTECTION_RULE_REVIEW_REQUIRED")
        glab(PREFIX + "/protected_branches", {"name": CONTROL, "push_access_level": 40, "merge_access_level": 40, "allow_force_push": False})
    rules = glab(PREFIX + "/protected_branches?per_page=100")
    require(protection_ok(rules), "CONTROL_PROTECTION_READBACK_FAILED")
    ref = urllib.parse.quote(CONTROL, safe="")
    current = glab(PREFIX + "/repository/branches/" + ref)
    require(current.get("protected") is True and current.get("commit", {}).get("id") == base, "CONTROL_REF_READBACK_FAILED")
    jobs = glab(PREFIX + "/pipelines?ref=" + ref + "&per_page=100")
    require(isinstance(jobs, list) and len(jobs) < 100 and all(x.get("status") in ("success", "failed", "canceled", "skipped") for x in jobs), "ACTIVE_OR_UNRECONCILED_PIPELINE")
    tree = glab(PREFIX + "/repository/tree?ref=" + base + "&per_page=100")
    require(isinstance(tree, list) and len(tree) < 100, "CONTROL_TREE_INCOMPLETE")
    has_root = any(x.get("path") == ".gitlab-ci.yml" for x in tree)
    require(bootstrap != has_root, "UNEXPECTED_EXISTING_ROOT_CONFIG")
    action = {"action": "create" if bootstrap else "update", "file_path": ".gitlab-ci.yml", "content": text}
    if has_root:
        old = glab(PREFIX + "/repository/files/" + urllib.parse.quote(".gitlab-ci.yml", safe="") + "?ref=" + base)
        require(old.get("last_commit_id"), "OLD_CONFIG_READBACK_FAILED")
        action["last_commit_id"] = old["last_commit_id"]
    commit = glab(PREFIX + "/repository/commits", {"branch": CONTROL, "commit_message": "APK control config [skip ci]", "actions": [action]})
    sha = commit.get("id", "")
    require(SHA.fullmatch(sha) and commit.get("parent_ids") == [base], "COMMIT_OUTCOME_UNCERTAIN_READBACK_REQUIRED")
    fresh = glab(PREFIX + "/repository/branches/" + ref)
    f = glab(PREFIX + "/repository/files/" + urllib.parse.quote(".gitlab-ci.yml", safe="") + "?ref=" + sha)
    require(fresh.get("protected") is True and fresh.get("commit", {}).get("id") == sha and f.get("content_sha256") == checked["sha256"], "STAGED_CONFIG_READBACK_FAILED")
    return {"control_sha": sha, "config_sha256": checked["sha256"], "phase": "bootstrap" if bootstrap else "release", "status": "CONFIG_STAGED_NO_PIPELINE_LIVE_NOT_RUN"}


def save(path, content):
    # Never overwrite an existing approved file.
    with Path(path).open("x", encoding="utf-8", newline="\n") as f:
        f.write(content)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    s = p.add_subparsers(dest="action", required=True)
    s.add_parser("audit")
    b = s.add_parser("bootstrap")
    b.add_argument("--buildkit-tag", required=True)
    b.add_argument("--output", type=Path, required=True)
    r = s.add_parser("release-config")
    r.add_argument("--builder", required=True)
    r.add_argument("--signer", required=True)
    r.add_argument("--image-tag", required=True)
    r.add_argument("--output", type=Path, required=True)
    l = s.add_parser("lint")
    l.add_argument("file", type=Path)
    q = s.add_parser("stage")
    q.add_argument("file", type=Path)
    q.add_argument("--base", required=True)
    q.add_argument("--confirm", required=True)
    args = p.parse_args()
    os.umask(0o077)
    if args.action == "audit":
        result = audit()
    elif args.action == "lint":
        result = lint(args.file.read_text(encoding="utf-8"))
    elif args.action == "stage":
        result = stage(args.file, args.base, args.confirm)
    else:
        template = TEMPLATE.read_text(encoding="utf-8")
        if args.action == "bootstrap":
            pins = {"base": public_pin("library/ubuntu", "24.04"),
                    "buildkit": public_pin("moby/buildkit", args.buildkit_tag)}
            config = render(template, base=pins["base"]["linux_amd64"], buildkit=pins["buildkit"]["linux_amd64"])
        else:
            pins = verified_registry_pins(args.image_tag, args.builder, args.signer)
            config = render(template, **pins)
            pins["image_tag"] = args.image_tag
        result = {"pins": pins, "lint": lint(config), "status": "REVIEW_REQUIRED_NOT_ACTIVATED"}
        save(args.output, config)
        save(str(args.output) + ".receipt.json", json.dumps(result, indent=2) + "\n")
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Blocked as e:
        sys.exit("BLOCKED: " + str(e))
    except Exception:
        sys.exit("BLOCKED: UNEXPECTED_ERROR_REDACTED")
