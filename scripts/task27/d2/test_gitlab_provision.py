import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import gitlab_provision as p


T = '\n'.join(['$D2_PHASE != "disabled"', 'docker.io/library/ubuntu@sha256:' + p.ZERO,
               'docker.io/moby/buildkit@sha256:' + p.ZERO,
               p.REGISTRY + '/apk-toolchain@sha256:' + p.ZERO,
               p.REGISTRY + '/apk-signer@sha256:' + p.ZERO])
A, B = 'a' * 64, 'b' * 64
BASE, NEXT = 'c' * 40, 'd' * 40


def protection():
    return {"name": p.CONTROL, "allow_force_push": False,
            "push_access_levels": [{"access_level": 40}],
            "merge_access_levels": [{"access_level": 40}]}


class Tests(unittest.TestCase):
    def test_render_modes(self):
        x = p.render(T, base=A, buildkit=B)
        self.assertIn('$D2_PHASE == "prepare_images" && $D2_SDK_LICENSE == "true"', x)
        self.assertIn('ubuntu@sha256:' + A, x)
        self.assertIn('apk-toolchain@sha256:' + p.ZERO, x)
        y = p.render(T, builder=A, signer=B)
        self.assertIn('($D2_PHASE == "build" || $D2_PHASE == "release")', y)
        self.assertIn('apk-signer@sha256:' + B, y)
        self.assertIn('ubuntu@sha256:' + p.ZERO, y)
        for kw in ({"base": p.ZERO, "buildkit": B}, {"builder": "latest", "signer": B}, {"base": A, "buildkit": B, "builder": A}):
            with self.assertRaises(p.Blocked): p.render(T, **kw)
        with self.assertRaises(p.Blocked): p.render(T + T, builder=A, signer=B)

    def test_public_manifest(self):
        child = json.dumps({"config": {}, "layers": []}).encode()
        sha = hashlib.sha256(child).hexdigest()
        index = json.dumps({"manifests": [{"digest": "sha256:" + sha, "platform": {"os": "linux", "architecture": "amd64"}}]}).encode()
        reply = [(b'{"token":"fixture"}', {}), (index, {"Docker-Content-Digest": "sha256:" + hashlib.sha256(index).hexdigest()}), (child, {"Docker-Content-Digest": "sha256:" + sha})]
        with patch.object(p, 'public_get', side_effect=reply) as get:
            self.assertEqual(p.public_pin('library/ubuntu', '24.04')['linux_amd64'], sha)
            self.assertIn('registry-1.docker.io', get.call_args_list[-1].args[0])
        with patch.object(p, 'public_get', side_effect=reply[:2] + [(b'changed', reply[-1][1])]):
            with self.assertRaisesRegex(p.Blocked, 'CHILD_MANIFEST_DIGEST_MISMATCH'): p.public_pin('library/ubuntu', '24.04')
        with self.assertRaises(p.Blocked): p.public_pin('other/repo', 'latest')

    def test_protection(self):
        self.assertTrue(p.protection_ok([protection()]))
        self.assertFalse(p.protection_ok([protection(), dict(protection(), name='release/*')]))
        self.assertFalse(p.protection_ok([dict(protection(), allow_force_push=True)]))
        self.assertFalse(p.protection_ok([dict(protection(), push_access_levels=[{"access_level": 30}])]))

    def test_metadata_only(self):
        rows = [dict(key=k, protected=True, masked=True, hidden=True, raw=True, environmentScope='apk-signing', variableType='ENV_VAR') for k in p.REQUIRED]
        response = {"data": {"project": {"ciVariables": {"nodes": rows, "pageInfo": {"hasNextPage": False}}}}}
        with patch.object(p, 'glab', return_value=response) as call:
            r = p.variable_metadata()
            self.assertTrue(all(v == 'SCOPED_METADATA_OK' for v in r['bindings'].values()))
            query = call.call_args.args[1]['query']
            self.assertNotIn(' value ', query)
            self.assertEqual(r['global_variable_count'], 0)
        rows[0]['environmentScope'] = '*'
        with patch.object(p, 'glab', return_value=response):
            r = p.variable_metadata()
            self.assertEqual(r['global_variable_count'], 1)
            self.assertEqual(r['bindings'][p.REQUIRED[0]], 'MISSING_OR_UNSAFE')

    def test_lint_denial_and_success(self):
        with patch.object(p, 'identity'), patch.object(p, 'glab', return_value={"valid": False, "errors": ["private error"]}):
            with self.assertRaisesRegex(p.Blocked, 'CI_LINT_REJECTED'): p.lint('config')
        with patch.object(p, 'identity'), patch.object(p, 'glab', return_value={"valid": True, "warnings": []}):
            self.assertEqual(p.lint('config')['sha256'], hashlib.sha256(b'config').hexdigest())

    def test_registry_pins(self):
        repos = [{"id": 1, "path": p.FULL_PATH + '/apk-toolchain'}, {"id": 2, "path": p.FULL_PATH + '/apk-signer'}]
        with patch.object(p, 'identity'), patch.object(p, 'glab', side_effect=[repos, {"digest": 'sha256:' + A}, {"digest": 'sha256:' + B}]):
            self.assertEqual(p.verified_registry_pins(BASE, A, B), {"builder": A, "signer": B})
        with patch.object(p, 'identity'), patch.object(p, 'glab', side_effect=[repos, {"digest": 'sha256:' + B}]):
            with self.assertRaisesRegex(p.Blocked, 'REGISTRY_TAG_DIGEST_MISMATCH'): p.verified_registry_pins(BASE, A, B)

    def test_stage_bootstrap_no_pipeline(self):
        with tempfile.TemporaryDirectory() as tmp:
            template = Path(tmp) / 'gitlab-ci.review.yml'; template.write_text(T)
            config = Path(tmp) / 'bootstrap.yml'; config.write_text(p.render(T, base=A, buildkit=B))
            sha = hashlib.sha256(config.read_bytes()).hexdigest()
            receipt = {"pins": {"base": {"linux_amd64": A}, "buildkit": {"linux_amd64": B}}, "lint": {"sha256": sha}}
            Path(str(config) + '.receipt.json').write_text(json.dumps(receipt))
            state = {"branch": False, "protected": False, "head": BASE}
            writes = []
            def api(path, body=None):
                if body is not None:
                    writes.append(path)
                    if path.endswith('/repository/branches'): state['branch'] = True; return {}
                    if path.endswith('/protected_branches'): state['protected'] = True; return {}
                    if path.endswith('/repository/commits'):
                        self.assertTrue(state['protected']); state['head'] = NEXT
                        return {"id": NEXT, "parent_ids": [BASE]}
                    raise AssertionError(path)
                if '/repository/files/' in path:
                    if 'gitlab-ci.review.yml' in path: return {"content_sha256": hashlib.sha256(template.read_bytes()).hexdigest()}
                    if 'gitlab_provision.py' in path: return {"content_sha256": hashlib.sha256(Path(p.__file__).read_bytes()).hexdigest()}
                    if '.gitlab-ci.yml' in path: return {"content_sha256": sha}
                if '/repository/branches?search=' in path: return [] if not state['branch'] else [{"name": p.CONTROL, "commit": {"id": state['head']}}]
                if '/protected_branches?' in path: return [protection()] if state['protected'] else []
                if '/repository/branches/feat' in path: return {"commit": {"id": BASE}}
                if '/repository/branches/release' in path: return {"protected": state['protected'], "commit": {"id": state['head']}}
                if '/repository/tree?' in path or '/pipelines?' in path: return []
                raise AssertionError(path)
            report = dict(owner_only_members=True, variable_override_disabled=True, registry_enabled=True, inbound_allowlist_enabled=True, external_allowed_project_count=0, allowed_group_count=0, variables_metadata={"global_variable_count": 0, "unexpected_sign_scope_count": 0})
            with patch.object(p, 'TEMPLATE', template), patch.object(p, 'lint', return_value={"sha256": sha}), patch.object(p, 'audit', return_value=report), patch.object(p, 'glab', side_effect=api):
                with self.assertRaisesRegex(p.Blocked, 'EXPLICIT_PROVISION_CONFIRMATION_REQUIRED'): p.stage(config, BASE, 'no')
                self.assertEqual(writes, [])
                report['variables_metadata']['global_variable_count'] = 1
                with self.assertRaisesRegex(p.Blocked, 'GLOBAL_VARIABLE_SCOPE_REVIEW_REQUIRED'): p.stage(config, BASE, 'PROVISION_APK_CONTROL_NO_PIPELINE')
                self.assertEqual(writes, [])
                report['variables_metadata']['global_variable_count'] = 0
                r = p.stage(config, BASE, 'PROVISION_APK_CONTROL_NO_PIPELINE')
                self.assertEqual(r['control_sha'], NEXT)
                self.assertEqual(writes, [p.PREFIX + '/repository/branches', p.PREFIX + '/protected_branches', p.PREFIX + '/repository/commits'])
                self.assertFalse(any('/pipeline' in x for x in writes))


if __name__ == '__main__': unittest.main()
