#!/bin/sh
# TEST-ONLY PKI. Regenerates a throwaway root, intermediate and leaves shaped like Apple's App Store
# signing chain (EC P-256, Apple's marker OIDs), so tests can sign StoreKit / App Store Server
# Notification JWS. Nothing here is trusted by the server: production pins Apple Root CA - G3 by
# fingerprint (src/lib/store/apple-jws.ts), and tests inject this root's fingerprint explicitly.
set -eu
cd "$(dirname "$0")"
DAYS=36500
ec() { openssl ecparam -name prime256v1 -genkey -noout | openssl pkcs8 -topk8 -nocrypt -out "$1"; }

ec root.key
openssl req -x509 -new -key root.key -sha256 -days "$DAYS" -subj "/CN=Vixi TEST Root CA - not Apple" \
  -addext "basicConstraints=critical,CA:true" -addext "keyUsage=critical,keyCertSign,cRLSign" -out root.crt

ec intermediate.key
openssl req -new -key intermediate.key -subj "/CN=Vixi TEST WWDR - not Apple" -out intermediate.csr
printf 'basicConstraints=critical,CA:true,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\n1.2.840.113635.100.6.2.1=ASN1:NULL\n' > intermediate.ext
openssl x509 -req -in intermediate.csr -CA root.crt -CAkey root.key -set_serial 2 -days "$DAYS" -sha256 \
  -extfile intermediate.ext -out intermediate.crt

ec leaf.key
openssl req -new -key leaf.key -subj "/CN=Vixi TEST StoreKit signing - not Apple" -out leaf.csr
printf 'basicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\n1.2.840.113635.100.6.11.1=ASN1:NULL\n' > leaf.ext
openssl x509 -req -in leaf.csr -CA intermediate.crt -CAkey intermediate.key -set_serial 3 -days "$DAYS" -sha256 \
  -extfile leaf.ext -out leaf.crt

# A leaf signed by the same intermediate but without Apple's leaf marker OID (must be refused).
ec leaf-no-oid.key
openssl req -new -key leaf-no-oid.key -subj "/CN=Vixi TEST leaf without marker - not Apple" -out leaf-no-oid.csr
printf 'basicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\n' > leaf-no-oid.ext
openssl x509 -req -in leaf-no-oid.csr -CA intermediate.crt -CAkey intermediate.key -set_serial 4 -days "$DAYS" -sha256 \
  -extfile leaf-no-oid.ext -out leaf-no-oid.crt

rm -f ./*.csr ./*.ext root.key intermediate.key
