# Airport

**한국어** | [English](README.en.md)

내 서버의 폴더를 브라우저를 통해 Finder처럼 다룰 수 있게 하는 Self-Hosted 파일 저장소입니다.

## 목차

- [소개](#소개)
- [기능](#기능)
- [권장 구성](#권장-구성)
- [설치](#설치)
- [설정](#설정)
- [내부망 접속 (선택)](#내부망-접속-선택)
- [개발](#개발)

## 소개

개인 서버를 클라우드 드라이브처럼 쓸 수 있게 해 줍니다. 컴퓨터나 휴대폰의 브라우저를 통해 서버의 파일을 올리고, 받고, 정리할 수 있습니다.

## 기능

| 기능 | 설명 |
|---|---|
| 파일 탐색 | 목록, 아이콘, 단 보기, 이름 검색, 이름순, 크기순, 날짜순 정렬 |
| 파일 관리 | 새 폴더, 이름 변경, 복사, 이동, 복제, 삭제 |
| 끌어서 놓기 | 파일 이동, 파일과 폴더 업로드 |
| 대용량 업로드 | 파일당 최대 5GiB, 실패한 부분만 다시 전송 |
| 다운로드 | 이어받기, 폴더는 zip으로 일괄 다운로드 가능|
| 미리보기 | 사진, RAW 사진, 동영상, 음악, PDF, 텍스트 등 다운받지 않고 웹에서 바로 열기 지원 |
| 폴더 정보 | 폴더 전체 용량과 파일 수 |
| 단축키 | Finder와 같은 키 배치 |
| 내부망 연결 | 같은 공유기 안에서는 인터넷을 거치지 않고 서버에 직접 연결하여 보다 빠른 속도로 업로드, 다운로드 가능 |
| 기기 인증서 로그인 | 등록된 기기는 내부망에서 비밀번호 없이 로그인 가능|
| 작업 로그 | 로그인, 업로드, 다운로드, 삭제 기록 |
| 속도 측정 | 현재 연결의 Ping, 다운로드, 업로드 속도 |
| 다크 모드 지원 | 시스템 설정에 따라 다크모드 지원 |

삭제한 파일은 휴지통을 거치지 않고 바로 지워집니다.

## 권장 구성

```mermaid
flowchart LR
    internet["인터넷"] --> cf["Cloudflare"] --> tunnel["cloudflared<br/>(서버)"] --> airport["Airport<br/>127.0.0.1:41100"]
    lan["내부망"] -- "기기 인증서" --> nginx["nginx<br/>(서버)"] --> airport
```

- **인터넷:** Cloudflare Tunnel로 연결합니다. 공유기 포트를 열지 않아도 되고, HTTPS 인증서는 Cloudflare가 처리합니다.
- **내부망:** 같은 공유기 안에서는 서버의 nginx로 직접 연결해 인터넷을 거치지 않습니다.
- **Airport:** 서버 자신(`127.0.0.1`)에서만 열려 있기 때문에 서버 외부에서 직접 접속할 수 없습니다.

`docker-compose.yml`은 Airport만 실행합니다. cloudflared와 nginx는 서버에 직접 설치하고 설정합니다.

## 설치

Docker가 설치된 서버(amd64 또는 arm64)가 필요합니다. 이미지는 Docker Hub의 [`yeji73/airport`](https://hub.docker.com/r/yeji73/airport)입니다.

**1. 폴더와 compose 파일 만들기**

```bash
mkdir airport && cd airport
mkdir data config
curl -O https://raw.githubusercontent.com/miho73/AirPort/main/docker-compose.yml
```

`docker-compose.yml`의 `user`를 지금 사용자의 `id -u`:`id -g` 값으로 맞춥니다. 컨테이너가 `data`, `config` 폴더에 이 사용자로 파일을 씁니다.

**2. 실행**

```bash
docker compose up -d
```

처음 실행하면 `config/config.yml`이 만들어집니다.

**3. 비밀번호 설정**

```bash
docker exec -it airport node set-password.mjs
docker restart airport
```

**4. 인터넷에서 접속하기**

서버에 cloudflared를 설치하고 Cloudflare Tunnel을 만듭니다. 방법은 [Cloudflare Tunnel 문서](https://developers.cloudflare.com/tunnel/setup/)를 따르고, 터널의 Published application에서 Service URL을 `http://localhost:41100`으로 지정합니다.

공개 애플리케이션 주소를 `config/config.yml`의 `wan_origin`에 적고 재시작합니다.

```yaml
wan_origin: "https://airport.example.com"
```

```bash
docker restart airport
```

**업데이트**

```bash
docker compose pull && docker compose up -d
```

## 설정

설정은 `config/config.yml`에 있습니다. 서버가 켜질 때 읽기 때문에 바꾼 뒤에는 `docker restart airport`로 재시작합니다. 값이 잘못되면 `docker logs airport`에 표시됩니다.

| 키 | 기본값 | 설명 |
|---|---|---|
| `password_hash` | (없음) | 로그인 비밀번호의 bcrypt 해시. `set-password.mjs`로 설정 |
| `wan_origin` | (없음) | 외부망 주소 (예: `https://airport.example.com`) |
| `lan_origin` | (없음) | 내부망 주소 (예: `https://lan.example.com:31013`) |
| `proxy_secret` | (없음) | 내부망 nginx와 공유하는 비밀값 (32자 이상) |
| `cookie_secure` | `auto` | 쿠키 Secure 속성. `auto`는 HTTPS로 접속했을 때만 |
| `max_upload_bytes` | `5368709120` | 파일 하나의 최대 크기 (byte 단위) |
| `log_retention_days` | `90` | 로그 보관 일수 |

`wan_origin`과 `lan_origin`을 비워 두면 내부망/외부망 전환 버튼이 숨겨집니다.

### 포트와 접속 주소

`docker-compose.yml`은 Airport를 서버 자신에서만 엽니다(`"127.0.0.1:41100:41100"`). 서버의 cloudflared와 nginx가 이 주소로 연결합니다.

터널이나 nginx 없이 바로 열려면 `ports`의 앞쪽을 바꿉니다. 컨테이너 안의 포트(`41100`)는 그대로 둡니다.

```yaml
ports:
  - "80:41100"                  # 모든 네트워크 인터페이스의 80 포트
  # - "192.168.0.10:80:41100"   # 특정 네트워크 인터페이스에서만
```

컨테이너 안의 포트도 바꿔야 한다면(`network_mode: host` 등) `environment`에 `PORT`와 `HOSTNAME`을 지정합니다.

## 내부망 접속 (선택)

같은 공유기로 연결된 이더넷에서는 nginx를 통해 서버에 직접 연결해 인터넷을 거치지 않습니다. 이 경우 외부 인터넷 회선을 거치지 않고 이더넷을 통해 직접 연결되기 때문에 낮은 지연시간과 높은 전송 대역폭을 얻을 수 있습니다. 또한 nginx를 통한 client 인증서 기능을 지원하므로 기기별 인증서를 사용하여 인증된 기기에서 비밀번호 없이 접속할 수 있습니다.

### 1. 서버 인증서

내부망 도메인(예: `lan.example.com`)의 A 레코드를 서버의 사설 IP로 지정하고, certbot의 DNS 방식으로 인증서를 받습니다. A 레코드가 사설 IP를 가리키기 때문에 Cloudflare의 토큰을 발급받아 certbot가 Cloudflare를 통해 소유권 인증을 할 수 있게 해야 합니다. 

```bash
sudo certbot certonly --dns-cloudflare \
  --dns-cloudflare-credentials /etc/letsencrypt/cloudflare.ini \
  -d lan.example.com --deploy-hook "systemctl reload nginx"
```

### 2. 사설 CA 만들기

기기 인증서에 서명할 CA를 한 번만 만듭니다. `ca.key`가 있으면 누구나 인증서를 만들 수 있으니 서버 밖에 따로 백업하고 다른 곳에 두지 마십시오.

```bash
mkdir -p ~/airport-ca/devices && cd ~/airport-ca && chmod 700 .
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 \
  -keyout ca.key -out ca.crt -subj "/CN=Airport Device CA" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign"
chmod 600 ca.key
sudo mkdir -p /etc/nginx/airport && sudo cp ca.crt /etc/nginx/airport/ca.crt
```

### 3. 기기별 인증서 만들기

기기마다 이름을 정해 따로 발급합니다. 이름은 Airport 화면에 표시되고 기기를 분실했을때 해당 기기를 차단하는 데 씁니다.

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

마지막 명령에서 정한 비밀번호와 함께 `devices/$NAME.p12`를 기기로 옮겨 설치합니다.

| 기기 | 설치 방법 |
|---|---|
| macOS | `.p12`를 더블클릭해 키체인에 추가 |
| iPhone, iPad | 파일을 열고 설정 → 일반 → VPN 및 기기 관리에서 프로파일 설치 |
| Windows | `.p12`를 더블클릭해 현재 사용자 저장소에 가져오기 |
| Android | 설정 → 보안 → 인증서 설치 → VPN 및 앱 사용자 인증서 |

설치한 뒤에는 기기의 `.p12`와 서버의 `devices/$NAME.key`를 지워도 됩니다. `devices/$NAME.crt`는 차단할 때 필요하니 남겨 둡니다. 인증서는 825일 동안 유효하며, 만료되면 같은 방법으로 다시 발급합니다.

### 4. Airport 설정

`openssl rand -hex 32`로 비밀값을 만들어 `config/config.yml`에 넣고 재시작합니다.

```yaml
lan_origin: "https://lan.example.com:31013"
proxy_secret: "<만든 비밀값>"
```

### 5. nginx 설정

```nginx
# 차단할 기기 목록 (http 블록 안에 두어야 함)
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
        proxy_set_header X-Airport-Proxy "<proxy_secret 값>";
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

### 6. 기기 차단

기기를 잃어버렸거나 더 이상 쓰지 않으면, 그 기기 인증서의 일련번호를 차단 목록에 넣습니다. 같은 이름으로 새 인증서를 발급해도 일련번호가 다르므로 새 인증서는 차단되지 않습니다.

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

`sudo nginx -t && sudo systemctl reload nginx`로 적용하면 그 기기는 바로 접속할 수 없습니다. 다른 기기에는 영향이 없습니다.

## 개발

Node.js 22.13 이상이 필요합니다.

```bash
npm ci
npm run dev            # http://localhost:3000, 처음 실행하면 data/.config/config.yml 생성
npm run set-password   # 비밀번호 설정 후 개발 서버 재시작
```

이미지를 직접 빌드하려면 `docker build -t airport .`를 실행합니다.

`main`에 push하면 GitHub Actions(`.github/workflows/docker-publish.yml`)가 amd64와 arm64 이미지를 빌드해 Docker Hub에 올립니다. 저장소 설정에 Variable `DOCKERHUB_USERNAME`과 Secret `DOCKERHUB_TOKEN`이 필요합니다.
