import json
from pathlib import Path
from types import SimpleNamespace
from tempfile import TemporaryDirectory
import unittest

import provision_drive_oauth as app


class ProvisionTest(unittest.TestCase):
    def args(self, apply=False):
        return SimpleNamespace(cli=Path("/fixture/nrz"), project="project",
                               service="service", environment="environment", apply=apply)

    def provider(self, initial=None):
        settings = dict(initial or {})
        calls = []

        def invoke(argv, *, input, **_kwargs):
            calls.append(argv)
            if argv[2] == "list":
                rows = [{"key": k, **v} if isinstance(v, dict) else {"key": k, "value": v}
                        for k, v in settings.items()]
                return SimpleNamespace(returncode=0, stdout=json.dumps({"envVars": rows}))
            self.assertNotIn(input, argv)
            self.assertIn("--stdin", argv)
            settings[argv[-3]] = input
            return SimpleNamespace(returncode=0, stdout="")
        return invoke, calls

    def test_preview_and_apply_do_not_enable_or_echo_secrets(self):
        run, calls = self.provider()
        config = {"P22_DRIVE_CLIENT_SECRET": ("fixture-secret", True)}
        preview = app.apply(self.args(), config, run)
        self.assertEqual(preview["status"], "PREVIEW_ONLY")
        self.assertEqual(len(calls), 1)
        result = app.apply(self.args(True), config, run)
        self.assertEqual(result["status"], "CONFIGURED_DISABLED")
        self.assertIn("--secret", calls[2])
        self.assertNotIn("fixture-secret", json.dumps(result))
        self.assertNotIn("P22_DRIVE_BOOTSTRAP", json.dumps(calls))

    def test_no_write_if_bootstrap_active_or_key_exists(self):
        for values in ({"P22_DRIVE_BOOTSTRAP": "enabled"},
                       {"P22_DRIVE_CLIENT_SECRET": "present"}):
            run, calls = self.provider(values)
            with self.assertRaises(app.Stop):
                app.apply(self.args(True), {"P22_DRIVE_CLIENT_SECRET": ("fixture-secret", True)}, run)
            self.assertEqual(len(calls), 1)

    def test_owner_entered_secrets_are_reused_without_materializing(self):
        run, calls = self.provider({
            "P22_DRIVE_CLIENT_ID": "fixture-client",
            "P22_DRIVE_CLIENT_SECRET": {"category": "SECRET"},
            "P22_DRIVE_PICKER_KEY": {"isSecret": True},
        })
        args = self.args(True)
        args.owner_stored_credentials = True
        config = {"P22_DRIVE_CLIENT_ID": ("fixture-client", False),
                  "P22_DRIVE_VAULT_KEY": ("new-key", True)}
        self.assertEqual(app.apply(args, config, run)["keys"], ["P22_DRIVE_VAULT_KEY"])
        self.assertNotIn("P22_DRIVE_CLIENT_SECRET", json.dumps(calls))

    def test_credential_file_accepts_only_confirmed_google_cloud_project(self):
        base = {"folder_id": "fixture-folder", "technical_id": "fixture-parent",
                "owner_email": "owner@example.test"}
        with TemporaryDirectory() as temp:
            path = Path(temp) / "fixture.json"
            def read(project):
                item = {**base, "client_id": f"{project}-test.apps.googleusercontent.com"}
                path.write_text(json.dumps(item))
                path.chmod(0o600)
                return app.credential_settings(path, owner_stored=True)
            self.assertEqual(read("48133443133")["P22_DRIVE_PICKER_APP_ID"][0], "48133443133")
            with self.assertRaisesRegex(app.Stop, "SEPARATE_GOOGLE_PROJECT_REQUIRED"):
                read("325102995568")

    def test_target_identity_refuses_swap_before_writes(self):
        passport = {"projectId": "p", "serviceId": "s", "platformEnvironmentId": "e",
                    "workspaceId": "w", "activeDeploymentId": "deployment"}
        provider = {
            "/v1/workspace": {"id": "w", "subscription": {"planSlug": "HOBBY",
                              "status": "ACTIVE", "currentPeriodSettlementMode": "NOT_REQUIRED"}},
            "/v1/projects/p": {"id": "p", "name": "protocol22-staging"},
            "/v1/projects/p/services": {"services": [{"serviceId": "s"}]},
            "/v1/environments/e/serving": {"environmentId": "e",
                                          "address": {"url": app.ORIGIN},
                                          "observed": {"deploymentId": "deployment"}},
        }
        self.assertEqual(app.target(passport, provider.__getitem__), ("p", "s", "e"))
        provider["/v1/environments/e/serving"]["observed"]["deploymentId"] = "other"
        with self.assertRaisesRegex(app.Stop, "ENVIRONMENT_MISMATCH"):
            app.target(passport, provider.__getitem__)


if __name__ == "__main__":
    unittest.main()
