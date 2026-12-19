#!/bin/sh
# Local development: a private CA and one edge certificate for app.localhost, models.localhost and
# *.agents.localhost, written to ../dev-ca (git-ignored). Also records the CA's absolute path in
# ../.env as VIXI_AGENT_CA_BUNDLE_HOST_PATH, which the provisioner mounts into agents.
#
# Python 3.13 verifies strictly (X509_STRICT): the CA has a subject key id and the leaf an
# authority key id. The CA key never leaves this machine. Re-running keeps an existing CA and re-issues the edge cert.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
out="$here/dev-ca"
domain="${VIXI_DOMAIN:-localhost}"
mkdir -p "$out"
chmod 700 "$out"
umask 077

if [ ! -s "$out/ca.pem" ]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 825 \
    -subj "/CN=Vixi local development CA" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -addext "subjectKeyIdentifier=hash" \
    -keyout "$out/ca-key.pem" -out "$out/ca.pem" 2>/dev/null
  echo "created a new CA: $out/ca.pem"
fi

cat > "$out/edge.ext" <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=serverAuth
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid:always
subjectAltName=DNS:app.$domain,DNS:models.$domain,DNS:agents.$domain,DNS:*.agents.$domain
EOF
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=app.$domain" \
  -keyout "$out/edge-key.pem" -out "$out/edge.csr" 2>/dev/null
openssl x509 -req -in "$out/edge.csr" -CA "$out/ca.pem" -CAkey "$out/ca-key.pem" -CAcreateserial \
  -days 397 -extfile "$out/edge.ext" -out "$out/edge.pem" 2>/dev/null
rm -f "$out/edge.csr" "$out/edge.ext"
# Traefik and agents read these as other users; the CA key stays private.
chmod 644 "$out/ca.pem" "$out/edge.pem"; chmod 600 "$out/edge-key.pem"
chmod 755 "$out"

env_file="$here/.env"
touch "$env_file"
grep -v '^VIXI_AGENT_CA_BUNDLE_HOST_PATH=' "$env_file" > "$env_file.tmp" || true
echo "VIXI_AGENT_CA_BUNDLE_HOST_PATH=$out/ca.pem" >> "$env_file.tmp"
mv "$env_file.tmp" "$env_file"
echo "edge certificate for app.$domain, models.$domain, *.agents.$domain: $out/edge.pem"
echo "set VIXI_AGENT_CA_BUNDLE_HOST_PATH in $env_file"
