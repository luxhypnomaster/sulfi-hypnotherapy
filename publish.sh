#!/usr/bin/env bash
set -euo pipefail

work=${1:?temporary working directory required}
transport="$work/transport.git"
mode=${2:-publish}
if [[ "$mode" != publish && "$mode" != verify-only ]]; then
    echo 'Usage: publish.sh DIRECTORY [verify-only]' >&2
    exit 2
fi
url=https://github.com/luxhypnomaster/sulfi-hypnotherapy.git
ref=refs/heads/prep/p22-r4c-public-57
sha=a315bf1559bedd22f75f3213c715d5711b59e97f
tree=ba73bf1da34827a6e15bb16aad1c17402a4f1611
checksum=a5cb01ad30e5e03f8b015a4cfbe734f4a327346143ad117dd7d271baaa289036
bundle="$work/P22-R4C-exact-package.bundle"

python3 -E - "$transport" "$bundle" "$checksum" <<'PY'
import hashlib
import pathlib
import subprocess
import sys

repo, bundle, checksum = sys.argv[1:]
def git(*args):
    return subprocess.check_output(["git", "-C", repo, *args])

names = [f"parts/part-{i:03d}" for i in range(43)]
assert git("ls-tree", "-r", "--name-only", "FETCH_HEAD", "--", "parts").decode().splitlines() == names
manifest = dict(line.split("  ", 1)[::-1] for line in git(
    "show", "FETCH_HEAD:PARTS.sha256").decode().splitlines())
assert list(manifest) == names
sha256 = hashlib.sha256()
with pathlib.Path(bundle).open("wb") as file:
    for name in names:
        data = git("show", "FETCH_HEAD:" + name)
        expected_size = 319621 if name == names[-1] else 1048576
        assert len(data) == expected_size, name
        assert hashlib.sha256(data).hexdigest() == manifest[name], name
        file.write(data)
        sha256.update(data)
assert sha256.hexdigest() == checksum
print("Transport readback PASS: 43/43 parts, original bundle SHA-256 confirmed")
PY

verify_commit() {
    local repo=$1 commit=$2
    [[ "$(git -C "$repo" rev-parse "$commit")" == "$sha" ]]
    [[ "$(git -C "$repo" rev-parse "$commit^{tree}")" == "$tree" ]]
    python3 -E - "$repo" "$commit" <<'PY'
import hashlib
import json
import subprocess
import sys

repo, commit = sys.argv[1:]
def git(*args):
    return subprocess.check_output(["git", "-C", repo, *args])

assert len(git("rev-list", "--parents", commit).split()) == 1
files = {}
for item in git("ls-tree", "-rz", commit).split(b"\0")[:-1]:
    metadata, path = item.split(b"\t", 1)
    mode, kind, oid = metadata.decode().split()
    assert kind == "blob" and mode in {"100644", "100755"}
    files[path.decode()] = oid
assert len(files) == 238
pin = json.loads(git("cat-file", "blob", files["SOURCE_PIN.json"]))["runtimeFiles"]
assert len(pin) == 237 and pin.keys() == files.keys() - {"SOURCE_PIN.json"}
for path, expected in pin.items():
    assert hashlib.sha256(git("cat-file", "blob", files[path])).hexdigest() == expected, path
print("Exact tree PASS: 238 files, SOURCE_PIN PASS 237/237")
PY
}

git init -q --bare "$work/package.git"
git -C "$work/package.git" bundle verify "$bundle"
git -C "$work/package.git" fetch --no-tags "$bundle" "$ref"
verify_commit "$work/package.git" FETCH_HEAD
if [[ "$mode" == verify-only ]]; then
    exit 0
fi

export GIT_TERMINAL_PROMPT=0
existing=$(git ls-remote "$url" "$ref")
if [[ -z "$existing" ]]; then
    git -C "$work/package.git" -c push.followTags=false push --porcelain "$url" "$sha:$ref"
elif [[ "$existing" != "$sha"$'\t'"$ref" ]]; then
    echo 'The target branch exists with a different commit.' >&2
    exit 1
fi
published=$(git ls-remote --exit-code "$url" "$ref")
[[ "$published" == "$sha"$'\t'"$ref" ]]
printf '%s\n' "$published"
git init -q --bare "$work/readback.git"
git -C "$work/readback.git" fetch --no-tags "$url" "$ref"
verify_commit "$work/readback.git" FETCH_HEAD
