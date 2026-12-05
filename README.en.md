# Airport

[한국어](README.md) | **English**

A self-hosted file storage that lets you manage folders on your server from a browser, like Finder.

## Contents

- [Overview](#overview)
- [Features](#features)
- [Recommended setup](#recommended-setup)
- [Installation](#installation)
- [Configuration](#configuration)
- [LAN access (optional)](#lan-access-optional)
- [Development](#development)

## Overview

Airport turns your personal server into a cloud drive. Upload, download and organize files on the server from the browser on your computer or phone.

## Features

| Feature | Description |
|---|---|
| Browsing | List, icon and column views, search by name, sort by name, size or date |
| File management | New folder, rename, copy, move, duplicate, delete |
| Drag and drop | Move files, upload files and folders |
| Large uploads | Up to 5GiB per file, resends only the failed parts |
| Downloads | Resumable downloads, folders download as a zip |
| Preview | Open photos, RAW photos, videos, music, PDFs, text and more in the browser without downloading |
| Folder info | Total size and file count of a folder |
| Shortcuts | Same key layout as Finder |
| LAN connection | Inside the same router, connects to the server directly without going through the internet for faster uploads and downloads |
| Device certificate login | Registered devices log in on the LAN without a password |
| Activity log | Records of logins, uploads, downloads and deletions |
| Speed test | Ping, download and upload speed of the current connection |
| Dark mode | Follows the system setting |

Deleted files are removed immediately. There is no trash.

## Recommended setup

```mermaid
flowchart LR
    internet["Internet"] --> cf["Cloudflare"] --> tunnel["cloudflared<br/>(server)"] --> airport["Airport<br/>127.0.0.1:41100"]
    lan["LAN"] -- "Device certificate" --> nginx["nginx<br/>(server)"] --> airport
```

- **Internet:** Connect through Cloudflare Tunnel. No router ports need to be opened, and Cloudflare handles the HTTPS certificate.
- **LAN:** Inside the same router, devices connect directly to nginx on the server without going through the internet.
- **Airport:** Listens only on the server itself (`127.0.0.1`), so it cannot be reached directly from outside the server.

`docker-compose.yml` runs only Airport. Install and configure cloudflared and nginx on the server yourself.

## Installation

You need a server (amd64 or arm64) with Docker installed. The image is [`yeji73/airport`](https://hub.docker.com/r/yeji73/airport) on Docker Hub.

**1. Create the folders and the compose file**

```bash
mkdir airport && cd airport
mkdir data config
curl -O https://raw.githubusercontent.com/miho73/AirPort/main/docker-compose.yml
```

Set `user` in `docker-compose.yml` to your `id -u`:`id -g`. The container writes files to `data` and `config` as this user.

**2. Start**

```bash
docker compose up -d
```

`config/config.yml` is created on the first start.

**3. Set the password**

```bash
docker exec -it airport node set-password.mjs
docker restart airport
```

**4. Access from the internet**

Install cloudflared on the server and create a Cloudflare Tunnel by following the [Cloudflare Tunnel docs](https://developers.cloudflare.com/tunnel/setup/). In the tunnel's Published application, set the Service URL to `http://localhost:41100`.

Put the public application address in `wan_origin` in `config/config.yml` and restart.

```yaml
wan_origin: "https://airport.example.com"
```

```bash
docker restart airport
```

**Updating**

```bash
docker compose pull && docker compose up -d
```

## Configuration

Settings are in `config/config.yml`. They are read when the server starts, so restart with `docker restart airport` after changing them. Invalid values are reported in `docker logs airport`.

| Key | Default | Description |
|---|---|---|
| `password_hash` | (none) | bcrypt hash of the login password. Set with `set-password.mjs` |
| `wan_origin` | (none) | Internet address (e.g. `https://airport.example.com`) |
| `lan_origin` | (none) | LAN address (e.g. `https://lan.example.com:31013`) |
| `proxy_secret` | (none) | Secret shared with the LAN nginx (32+ characters) |
| `cookie_secure` | `auto` | Secure attribute of the cookie. `auto` sets it only over HTTPS |
| `max_upload_bytes` | `5368709120` | Maximum size of a single file in bytes |
| `log_retention_days` | `90` | Days to keep logs |

If `wan_origin` and `lan_origin` are empty, the LAN/WAN switch button is hidden.

### Port and address

`docker-compose.yml` opens Airport only on the server itself (`"127.0.0.1:41100:41100"`). cloudflared and nginx on the server connect to this address.

To expose it directly without a tunnel or nginx, change the host part of `ports`. Leave the container port (`41100`) as it is.

```yaml
ports:
  - "80:41100"                  # Port 80 on all network interfaces
  # - "192.168.0.10:80:41100"   # Only on a specific network interface
```

If the port inside the container must change as well (for example with `network_mode: host`), set `PORT` and `HOSTNAME` under `environment`.

## LAN access (optional)

On the same router, devices connect to the server directly through nginx without going through the internet. Since traffic stays on the local network instead of the internet line, you get lower latency and higher bandwidth. nginx also handles client certificates, so devices with a certificate can log in without a password.

### 1. Server certificate

Point the A record of the LAN domain (e.g. `lan.example.com`) to the server's private IP, and get a certificate with certbot's DNS challenge. Because the A record points to a private IP, create a Cloudflare API token so certbot can prove domain ownership through Cloudflare.

```bash
sudo certbot certonly --dns-cloudflare \
  --dns-cloudflare-credentials /etc/letsencrypt/cloudflare.ini \
  -d lan.example.com --deploy-hook "systemctl reload nginx"
```

### 2. Create a private CA

Create the CA that signs device certificates once. Anyone with `ca.key` can issue certificates, so back it up off the server and keep no other copies.

```bash
mkdir -p ~/airport-ca/devices && cd ~/airport-ca && chmod 700 .
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 \
  -keyout ca.key -out ca.crt -subj "/CN=Airport Device CA" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign"
chmod 600 ca.key
sudo mkdir -p /etc/nginx/airport && sudo cp ca.crt /etc/nginx/airport/ca.crt
```

### 3. Issue a certificate per device

Give each device its own name and certificate. The name is shown in Airport and is used to block the device if it is lost.

```bash
cd ~/airport-ca
NAME=my-iphone
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
  -keyout devices/$NAME.key -out devices/$NAME.csr -subj "/CN=$NAME"
openssl x509 -req -in devices/$NAME.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 825 \
  -extfile <(printf "basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n") \
  -out devices/$NAME.crt
openssl pkcs12 -export -in devices/$NAME.crt -inkey devices/$NAME.key -certfile ca.crt \
  -name "Airport $NAME" -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 \
  -out devices/$NAME.p12
```

Copy `devices/$NAME.p12` to the device and install it with the password you set in the last command.

| Device | How to install |
|---|---|
| macOS | Double-click the `.p12` to add it to Keychain |
| iPhone, iPad | Open the file, then install the profile in Settings → General → VPN & Device Management |
| Windows | Double-click the `.p12` and import it into the Current User store |
| Android | Settings → Security → Install a certificate → VPN & app user certificate |

After installing, you can delete the `.p12` on the device and `devices/$NAME.key` on the server. Keep `devices/$NAME.crt`, which is needed to block the device. Certificates are valid for 825 days. When one expires, issue a new one the same way.

### 4. Configure Airport

Generate a secret with `openssl rand -hex 32`, put it in `config/config.yml` and restart.

```yaml
lan_origin: "https://lan.example.com:31013"
proxy_secret: "<generated secret>"
```

### 5. Configure nginx

```nginx
# Blocked devices (must be inside the http block)
map $ssl_client_serial $airport_revoked {
    default 0;
}

server {
    listen 31013 ssl;
    http2 on;
    server_name lan.example.com;

    ssl_certificate        /etc/letsencrypt/live/lan.example.com/fullchain.pem;
    ssl_certificate_key    /etc/letsencrypt/live/lan.example.com/privkey.pem;
    ssl_client_certificate /etc/nginx/airport/ca.crt;
    ssl_verify_client on;

    client_max_body_size 0;
    proxy_request_buffering off;

    location / {
        if ($airport_revoked) { return 403; }
        proxy_pass http://127.0.0.1:41100;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Airport-Proxy "<proxy_secret value>";
        proxy_set_header X-Client-Verify $ssl_client_verify;
        proxy_set_header X-Client-DN $ssl_client_s_dn;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

### 6. Block a device

If a device is lost or no longer used, add its certificate's serial number to the block list. A new certificate issued under the same name has a different serial number, so it is not blocked.

```bash
openssl x509 -in ~/airport-ca/devices/my-iphone.crt -noout -serial
# serial=5A3F0C...
```

```nginx
map $ssl_client_serial $airport_revoked {
    default 0;
    5A3F0C...  1;   # my-iphone
}
```

Apply it with `sudo nginx -t && sudo systemctl reload nginx`. That device can no longer connect, and other devices are not affected.

## Development

Requires Node.js 22.13 or later.

```bash
npm ci
npm run dev            # http://localhost:3000, creates data/.config/config.yml on first run
npm run set-password   # Set the password, then restart the dev server
```

To build the image yourself, run `docker build -t airport .`.

Pushing to `main` makes GitHub Actions (`.github/workflows/docker-publish.yml`) build amd64 and arm64 images and push them to Docker Hub. The repository needs the Variable `DOCKERHUB_USERNAME` and the Secret `DOCKERHUB_TOKEN`.
