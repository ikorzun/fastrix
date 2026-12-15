#!/usr/bin/env bash
# Signs a CI-built Google Play bundle (AAB) with the FASTRIX upload key.
# CI signs with the debug key while the FX_UPLOAD_* repository secrets are unset, and Google Play rejects that.
# This replaces the debug signature with the upload key; the bundle's content stays byte-for-byte the same.
# The key is never kept in this repository or in the shared project files (owner's copy: his Mac).
#
#   FX_UPLOAD_KEYSTORE=/path/fastrix-upload.jks FX_UPLOAD_STORE_PASSWORD=... tools/android_sign_aab.sh in.aab out.aab
set -euo pipefail
in=${1:?usage: android_sign_aab.sh in.aab out.aab}
out=${2:?usage: android_sign_aab.sh in.aab out.aab}
ks=${FX_UPLOAD_KEYSTORE:?set FX_UPLOAD_KEYSTORE to the keystore path}
: "${FX_UPLOAD_STORE_PASSWORD:?set FX_UPLOAD_STORE_PASSWORD}"
alias=${FX_UPLOAD_KEY_ALIAS:-upload}

cp "$in" "$out"
# drop the old signature so the upload key is the only signer
mapfile -t sigs < <(unzip -Z1 "$out" | grep -E '^META-INF/([^/]+\.(SF|RSA|DSA|EC)|MANIFEST\.MF)$' || true)
if [ ${#sigs[@]} -gt 0 ]; then zip -q -d "$out" "${sigs[@]}"; fi
jarsigner -sigalg SHA256withRSA -digestalg SHA-256 -keystore "$ks" -storepass:env FX_UPLOAD_STORE_PASSWORD "$out" "$alias" >/dev/null

# checks: a valid signature, the upload certificate, and the same entries as the input
jarsigner -verify "$out" 2>&1 | grep -q 'jar verified' || { echo "sign: verification failed" >&2; exit 1; }
python3 - "$in" "$out" <<'PY'
import sys, zipfile
sig = lambda n: n.startswith('META-INF/') and (n.endswith(('.SF', '.RSA', '.DSA', '.EC')) or n == 'META-INF/MANIFEST.MF')
a, b = (zipfile.ZipFile(p) for p in sys.argv[1:3])
A = {i.filename: i.CRC for i in a.infolist() if not sig(i.filename)}
B = {i.filename: i.CRC for i in b.infolist() if not sig(i.filename)}
if A != B: sys.exit('sign: bundle content changed')
print('sign: %d entries unchanged' % len(A))
PY
keytool -printcert -jarfile "$out" 2>/dev/null | grep -m1 -E 'Owner'
keytool -printcert -jarfile "$out" 2>/dev/null | grep -m1 -E 'SHA256:'
