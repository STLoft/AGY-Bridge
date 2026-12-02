# Android / Termux 안내

## 어디에서 실행하는지 먼저 확인

**휴대폰 브라우저로 PC의 SillyTavern에 접속하는 경우:** CLI와 AGY Bridge는 PC에 설치합니다. 휴대폰에는 Termux나 AGY CLI를 따로 설치할 필요가 없습니다.

**Termux에서 SillyTavern 서버를 직접 실행하는 경우:** 공식 CLI와 서버 플러그인도 같은 Termux 환경에 설치합니다. 아래 절차를 사용하세요.

## 공식 CLI 설치

2026-12-03에 확인한 [공식 설치 스크립트](https://antigravity.google/cli/install.sh)는 Termux의 Android 사용자 환경을 감지해 Bionic용 Android 빌드를 선택합니다. ARM64 휴대폰은 이 공식 설치 경로를 사용하세요.

Termux에서 실행합니다.

```sh
pkg update
pkg install nodejs-lts git curl
curl -fsSL https://antigravity.google/cli/install.sh | bash
export PATH="$HOME/.local/bin:$PATH"
agy --version
```

기본 설치 위치는 `$HOME/.local/bin/agy`입니다. 경로 설정은 새 세션에도 유지되도록 자신이 사용하는 셸 설정 파일에 추가하세요. 서버가 실행 파일을 못 찾으면 아래처럼 명시할 수 있습니다.

```sh
export ST_AGY_BIN="$HOME/.local/bin/agy"
```

공식 설치 스크립트는 64비트 ARM64와 x86_64를 구분합니다. 확인 시점에는 ARM64 배포 목록이 제공됐지만 Android x86_64 목록은 HTTP 404였습니다. x86_64 에뮬레이터에서 설치가 실패해도 ARM64 휴대폰에서 같은 결과라고 단정할 수 없습니다. 32비트 기기는 이 안내의 대상이 아닙니다.

## 로그인·계정 확인

```sh
agy
agy usage --json
agy models
```

터미널에 표시되는 로그인·계정 확인 절차를 완료합니다. 브라우저가 자동으로 열리지 않으면 안내 주소를 휴대폰 브라우저에서 여세요. 토큰을 확장 설정에 복사하지 않습니다.

## 플러그인 설치

기존 SillyTavern을 종료하고 **SillyTavern 폴더 안에서** 실행합니다.

```sh
git clone https://github.com/STLoft/AGY-Bridge.git plugins/AGY-Bridge
```

```sh
cd plugins/AGY-Bridge
npm ci --omit=dev --ignore-scripts
```

`config.yaml`의 `enableServerPlugins: true`를 확인하고, **위에서 CLI를 확인한 같은 Termux 환경에서** SillyTavern을 시작합니다. 브라우저의 확장 설치에서 [AGY Usage](https://github.com/STLoft/AGY-Usage)를 설치하세요. 텍스트·이미지 연결 주소와 사용법은 [README](../README.md)를 따릅니다.

SillyTavern과 CLI를 서로 다른 환경(예: Termux 바깥/PRoot 안)에 나눠 설치하지 않는 편이 좋습니다. 경로·홈 디렉터리·임시 파일·이미지 아티팩트 위치가 달라질 수 있습니다. PRoot를 이미 사용한다면 두 프로그램을 모두 같은 PRoot 환경에서 실행하고 일반 Linux 설치 절차를 사용하세요. 공식 설치 스크립트는 PRoot의 GNU/Linux 환경도 별도로 구분합니다.

## 자주 생기는 문제

- `agy: command not found`: 새 셸의 `PATH` 또는 `ST_AGY_BIN`을 확인합니다.
- 설치 중 `Could not connect to the release server`: 네트워크 외에 해당 아키텍처의 배포 목록 부재일 수도 있습니다. 이번 Android x86_64 검사에서는 공식 목록 HTTP 404가 원인이었습니다.
- `No such file or directory`인데 파일은 있음: 다른 OS/아키텍처의 실행 파일이나 잘못된 인터프리터일 수 있습니다. 공식 스크립트로 다시 설치하고 `uname -m`, `uname -o`를 확인합니다.
- 화면을 끄면 작업이 끊김: Android 배터리 제한과 Termux의 백그라운드 실행 상태를 확인합니다. 필요한 경우 `termux-wake-lock`을 사용하고 작업 후 `termux-wake-unlock`으로 해제합니다.
- 잔량 조회 성공인데 생성 실패: 모델 권한·서버 503·작업별 오류는 별개입니다. Usage의 최근 요청을 확인합니다.

Termux는 일반 Linux 배포판과 실행 환경이 다릅니다. 기술적 차이는 [Termux 공식 실행 환경 설명](https://github.com/termux/termux-packages/wiki/Termux-execution-environment)을 참고하세요.

## 검증 범위

이번 Android x86_64 에뮬레이터의 실제 Termux에서는 서버 자동 검사 31개가 통과했습니다. 공식 CLI 설치는 해당 아키텍처의 배포 목록 HTTP 404로 완료하지 못했습니다. [검증 문서](TESTING.md)에 범위를 기록했습니다.

과거 같은 계열 가상기기에서 완료한 **Codex Bridge**의 로그인·생성 검증은 AGY 검증을 대신하지 않습니다. 실제 ARM 휴대폰의 AGY 로그인·생성·이미지 처리는 아직 확인하지 않았습니다.
