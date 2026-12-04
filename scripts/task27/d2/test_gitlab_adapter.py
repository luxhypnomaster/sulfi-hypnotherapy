import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, Mock
from urllib.error import HTTPError
import gitlab_gate as g
import gitlab_fetch as f


def context(phase):
    e = {"GITLAB_CI": "true", "CI_SERVER_URL": "https://gitlab.com",
         "CI_PROJECT_ID": g.PROJECT_ID, "CI_PROJECT_PATH": g.PROJECT_PATH,
         "CI_PIPELINE_SOURCE": "web", "CI_COMMIT_REF_NAME": g.CONTROL_REF,
         "CI_COMMIT_REF_PROTECTED": "true", "CI_CONFIG_PATH": ".gitlab-ci.yml",
         "GITLAB_USER_LOGIN": g.OWNER, "GITLAB_USER_ID": g.OWNER_ID,
         "CI_JOB_NAME": "apk_" + phase, "CI_COMMIT_SHA": "a" * 40,
         "D2_PHASE": "release",
         "D2_GITLAB_CONTROL_SHA": "a" * 40,
         "D2_CONFIRMATION": g.SIGN_CONFIRM if phase == "sign" else g.BUILD_CONFIRM}
    if phase == "sign":
        e.update(CI_ENVIRONMENT_NAME=g.SIGN_ENV, D2_PRIVATE_HANDOFF_VERIFIED="true")
    return e


class Gates(unittest.TestCase):
    def test_exact_context(self):
        for phase in ("build", "verify", "sign"):
            e = context(phase)
            self.assertTrue(g.matches(e, phase))
            for k in e:
                with self.subTest(phase=phase, missing=k):
                    self.assertFalse(g.matches({x: y for x, y in e.items() if x != k}, phase))
            self.assertTrue(g.matches(dict(e, CI_PIPELINE_SOURCE="api"), phase))
            self.assertFalse(g.matches(dict(e, CI_PIPELINE_SOURCE="push"), phase))
            self.assertFalse(g.matches(dict(e, CI_DEBUG_TRACE="true"), phase))
            self.assertFalse(g.matches(dict(e, D2_PHASE="disabled"), phase))
            self.assertFalse(g.matches(dict(e, CI_COMMIT_SHA="b" * 40), phase))
            self.assertFalse(g.matches(dict(e, GITLAB_USER_ID="1"), phase))
        self.assertFalse(g.matches(dict(context("build"), CI_ENVIRONMENT_NAME=g.SIGN_ENV), "build"))
        self.assertFalse(g.matches(context("sign"), "unknown"))
        self.assertFalse(g.matches(dict(context("sign"), D2_PHASE="build"), "sign"))


class Transport(unittest.TestCase):
    def exercise(self, responses, limit=100):
        opener = Mock()
        opener.open.side_effect = responses
        with tempfile.TemporaryDirectory() as tmp, patch.object(f.urllib.request, "build_opener", return_value=opener):
            p = Path(tmp) / "fixture"
            f.fetch("https://gitlab.com/artifact", "fixture-token", p, limit)
            return p.read_bytes(), opener.open.call_args_list

    def test_redirect_strips_token(self):
        result, calls = self.exercise([HTTPError("https://gitlab.com/artifact", 302, "redirect", {"Location": "https://cdn.invalid/file"}, io.BytesIO()), io.BytesIO(b"ok")])
        self.assertEqual(result, b"ok")
        self.assertEqual(calls[0].args[0].get_header("Job-token"), "fixture-token")
        self.assertIsNone(calls[1].args[0].get_header("Job-token"))

    def test_http_downgrade(self):
        with self.assertRaisesRegex(ValueError, "unsafe redirect"):
            self.exercise([HTTPError("https://gitlab.com/artifact", 302, "redirect", {"Location": "http://cdn.invalid/file"}, io.BytesIO())])

    def test_oversize(self):
        with self.assertRaisesRegex(ValueError, "artifact too large"):
            self.exercise([io.BytesIO(b"12345")], 4)

    def test_denial(self):
        with self.assertRaises(HTTPError):
            self.exercise([HTTPError("https://gitlab.com/artifact", 403, "denied", {}, io.BytesIO())])


if __name__ == "__main__":
    unittest.main()
