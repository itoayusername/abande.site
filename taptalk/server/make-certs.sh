#!/bin/sh
# Optional, for the "never online" setup. Creates a private CA once, then a server
# certificate for the hotspot IP(s). Re-run with the new IP whenever it changes.
#   sh make-certs.sh 192.168.43.1
#   node relay.js --cert certs/server.crt --key certs/server.key
set -e
[ -n "$1" ] || { echo "usage: sh make-certs.sh <hotspot-ip> [more-ips]"; exit 1; }
cd "$(dirname "$0")"; mkdir -p certs; cd certs; umask 077
SAN="DNS:localhost,IP:127.0.0.1"
for ip in "$@"; do SAN="$SAN,IP:$ip"; done
if [ ! -f ca.key ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout ca.key -out ca.crt -subj "/CN=TapTalk Local CA" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign"
fi
openssl req -newkey rsa:2048 -nodes -keyout server.key -out server.csr -subj "/CN=TapTalk Relay"
printf 'subjectAltName=%s\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n' "$SAN" > ext.cnf
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 397 -extfile ext.cnf -out server.crt
rm server.csr ext.cnf
echo "Done. Install certs/ca.crt (also served at https://<ip>:8787/ca.crt) on each phone. Never share ca.key."
