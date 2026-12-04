"""GitLab control-plane checks. Defense in depth, NOT an authorization issuer."""
import re

PROJECT_ID = "89848224"
PROJECT_PATH = "luxhypnomaster/sulfi-hypnotherapy"
CONTROL_REF = "release/apk-control"
OWNER = "luxhypnomaster"
OWNER_ID = "45138250"
SIGN_ENV = "apk-signing"
SIGN_CONFIRM = "SIGN_D2_EXISTING_KEY_OWNER_ONLY"
BUILD_CONFIRM = "BUILD_D2_OWNER_ONLY_NO_DEPLOY"

def matches(env, phase):
    if phase not in ("build", "verify", "sign"):
        return False
    expected = {
        "GITLAB_CI": "true", "CI_SERVER_URL": "https://gitlab.com",
        "CI_PROJECT_ID": PROJECT_ID, "CI_PROJECT_PATH": PROJECT_PATH,
        "CI_COMMIT_REF_NAME": CONTROL_REF,
        "CI_COMMIT_REF_PROTECTED": "true", "CI_CONFIG_PATH": ".gitlab-ci.yml",
        "GITLAB_USER_LOGIN": OWNER, "GITLAB_USER_ID": OWNER_ID, "CI_JOB_NAME": "apk_" + phase,
        "D2_CONFIRMATION": SIGN_CONFIRM if phase == "sign" else BUILD_CONFIRM,
    }
    if phase == "sign":
        expected.update({"CI_ENVIRONMENT_NAME": SIGN_ENV,
                         "D2_PRIVATE_HANDOFF_VERIFIED": "true"})
    elif env.get("CI_ENVIRONMENT_NAME"):
        return False
    if env.get("CI_PIPELINE_SOURCE") not in ("web", "api") or env.get("CI_DEBUG_TRACE") == "true":
        return False
    if phase == "sign" and env.get("D2_PHASE") != "release":
        return False
    if phase != "sign" and env.get("D2_PHASE") not in ("build", "release"):
        return False
    sha = env.get("CI_COMMIT_SHA", "")
    return (all(env.get(k) == v for k, v in expected.items())
            and re.fullmatch(r"[0-9a-f]{40}", sha) is not None
            and env.get("D2_GITLAB_CONTROL_SHA") == sha)

if __name__ == "__main__":
    import os
    import sys
    if len(sys.argv) != 2 or not matches(os.environ, sys.argv[1]):
        sys.exit("BLOCKED: GITLAB_TRUST_CONTEXT_REQUIRED")
    print("GITLAB_CONTEXT_MATCH; PROVIDER_AUTHORIZATION_SEPARATELY_REQUIRED")
