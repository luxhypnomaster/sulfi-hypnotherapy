#!/usr/bin/env bash
# Build-only, no provider connection, no deployment.
set -euo pipefail
upstream=$(realpath "$1")
out="$2"
: "${JAVA_HOME:?Java 21 JDK required}"
test "$(git -C "$upstream" rev-parse HEAD)" = ecf7a1c042be7a5810802078729a87d195234ea1
test "$(uname -m)" = x86_64
test ! -e "$out"
mkdir -p "$out/lib" "$out/licenses"
cp "$upstream"/build/install/keyattestation/lib/*.jar "$out/lib/"
cp "$upstream/LICENSE" "$out/licenses/android-keyattestation-LICENSE"
# Classpath dependencies, including security providers, can load classes
# reflectively. Keep EC, JCA/SASL and common runtime modules explicitly.
# Runtime validation uses actual hardware fixture, not just java -version.
modules=java.base,java.logging,java.naming,java.management,java.security.jgss,java.security.sasl,java.xml,java.sql,java.compiler,java.net.http,jdk.crypto.ec,jdk.unsupported,jdk.zipfs
"$JAVA_HOME/bin/jlink" --add-modules "$modules" --strip-debug --no-header-files --no-man-pages --compress=2 --output "$out/jre"
# jlink deduplicates legal notices using symlinks. Materialize only
# regular files whose fully resolved targets remain inside the bundle.
# Never copy arbitrary host files or ship a link outside the bundle.
out=$(realpath "$out")
while IFS= read -r -d '' link; do
  target=$(realpath -e "$link")
  case "$target" in
    "$out"/*) test -f "$target" ;;
    *) echo "External runtime symlink rejected: ${link#"$out"/}" >&2; exit 1 ;;
  esac
  cp --remove-destination --preserve=mode,timestamps "$target" "$link"
done < <(find "$out" -type l -print0)
test -z "$(find "$out" -type l -print -quit)"
"$out/jre/bin/java" -version
test -x "$out/jre/bin/java"
(
 cd "$out"
 find jre lib licenses -type f -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
 sha256sum -c SHA256SUMS --quiet
)
echo "IAM_PACK_MODULES=$modules"
echo "IAM_PACK_BYTES=$(du -sb "$out" | cut -f1)"
echo "IAM_PACK_FILES=$(find "$out" -type f | wc -l)"
echo "IAM_PACK_GLIBC=$(getconf GNU_LIBC_VERSION)"
echo "IAM_PACK_ARCH=$(uname -m)"
# Capture maximum required glibc symbol version from all ELF files, not host ABI.
find "$out/jre" -type f -print0 | while IFS= read -r -d '' f; do
 if file -b "$f" | grep -q '^ELF'; then
   readelf --version-info "$f" 2>/dev/null | grep -oE 'GLIBC_[0-9]+(\.[0-9]+)+' || true
 fi
done | sort -Vu | tail -1 | sed 's/^/IAM_PACK_REQUIRED_ABI=/'
tar -C "$(dirname "$out")" -czf "$out.tar.gz" "$(basename "$out")"
echo "IAM_PACK_GZIP_BYTES=$(stat -c %s "$out.tar.gz")"
echo "IAM_PACK_ARCHIVE_SHA256=$(sha256sum "$out.tar.gz" | cut -d' ' -f1)"
