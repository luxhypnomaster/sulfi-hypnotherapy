"""Fetch ONLY the reviewed unsigned files from an exact same-project job.
No archive extraction; no forwarding the job token to a redirected host.
"""
import os
from pathlib import Path
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def fetch(url, token, target, limit):
    opener = urllib.request.build_opener(NoRedirect())
    headers = {"JOB-TOKEN": token}
    for _ in range(4):
        req = urllib.request.Request(url, headers=headers)
        try:
            response = opener.open(req, timeout=60)
            break
        except urllib.error.HTTPError as error:
            if error.code not in (301, 302, 303, 307, 308):
                raise
            dest = urllib.parse.urlsplit(urllib.parse.urljoin(url, error.headers["Location"]))
            error.close()
            if dest.scheme != "https" or not dest.hostname or dest.username or dest.password:
                raise ValueError("unsafe redirect")
            url = dest.geturl()
            # Never forward GitLab credentials after any redirect.
            headers = {}
    else:
        raise ValueError("too many redirects")
    with response, target.open("xb") as out:
        total = 0
        while True:
            chunk = response.read(1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            if total > limit:
                raise ValueError("artifact too large")
            out.write(chunk)

def main():
    import owner_pair as d
    if len(sys.argv) != 4:
        raise ValueError("arguments")
    job, approval, output = sys.argv[1:]
    if not re.fullmatch(r"[1-9][0-9]{0,15}", job):
        raise ValueError("job id")
    a = d.validate_approval(d.read_json(approval))
    root = d.private_folder(output, create=True)
    base = "https://gitlab.com/api/v4/projects/89848224/jobs/" + job + "/artifacts/d2-out/"
    token = os.environ["CI_JOB_TOKEN"]
    fetch(base + "unsigned-receipt.json", token, root / "unsigned-receipt.json", 1024 * 1024)
    if d.sha(root / "unsigned-receipt.json") != os.environ["D2_RECEIPT_SHA"]:
        raise ValueError("receipt mismatch")
    for edition in d.selected(a):
        name = edition + "-unsigned.apk"
        fetch(base + name, token, root / name, d.MAX_APK)
    print("EXACT_ARTIFACT_READBACK; APK_VERIFICATION_PENDING")

if __name__ == "__main__":
    try:
        os.umask(0o077)
        main()
    except Exception:
        sys.exit("BLOCKED: ARTIFACT_FETCH_FAILED (details redacted)")
