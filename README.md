# AGY Bridge

공식 **Antigravity CLI(`agy`)**를 SillyTavern에 연결하는 서버 플러그인입니다. 텍스트 연결프로필과 기존 이미지 생성 확장을 지원합니다.

화면에서 연결·잔량·사용량을 관리하려면 [AGY Usage](https://github.com/STLoft/AGY-Usage)도 설치하세요. 두 저장소를 각각 설치해야 합니다.

## 설치 전 확인

- Node.js 20 이상으로 실행되는 SillyTavern이 필요합니다. 개발 검증은 Node.js 24에서 진행했습니다.
- **SillyTavern 서버를 실행하는 환경**에 공식 AGY CLI를 설치하고 로그인하세요. 휴대폰 브라우저로 PC 서버에 접속한다면 PC에 설치합니다.
- 기존 `ag-bridge`가 있다면 새 플러그인과 동시에 실행하지 마세요. 중복 ID와 포트 충돌이 발생합니다. [기존 설치 업데이트](#기존-설치에서-업데이트)를 참고하세요.

## 1. 공식 AGY CLI 설치·로그인

공식 [설치 안내](https://antigravity.google/docs/getting-started?tab=cli)를 따릅니다.

Windows PowerShell:

```powershell
irm https://antigravity.google/cli/install.ps1 | iex
```

macOS / Linux:

```sh
curl -fsSL https://antigravity.google/cli/install.sh | bash
export PATH="$HOME/.local/bin:$PATH"
```

설치 후 새 터미널에서 다음을 실행합니다.

```sh
agy --version
agy
agy usage --json
```

`agy`에서 로그인하고, 계정 확인 안내가 있으면 완료하세요. 로그인이 된 것과 해당 모델의 사용 권한·서버 여유는 별개입니다.

**Android/Termux 사용자는 [별도 안내](docs/TERMUX.md)를 읽어 주세요.** 현재 공식 설치 스크립트에는 Android/Bionic 빌드 선택이 있습니다. 이 저장소의 Android 검증 범위도 해당 문서에서 구분합니다.

## 2. 서버 플러그인 설치

SillyTavern을 종료한 뒤 **SillyTavern 폴더에서** 실행합니다.

```sh
git clone https://github.com/STLoft/AGY-Bridge.git plugins/AGY-Bridge
```

의존성을 설치합니다.

```sh
cd plugins/AGY-Bridge
npm ci --omit=dev --ignore-scripts
```

SillyTavern의 `config.yaml`에서 다음 설정을 켭니다.

```yaml
enableServerPlugins: true
```

SillyTavern을 다시 실행합니다. 시작 로그에 `[AGY Usage]`가 나오면 플러그인이 로드된 것입니다. 플러그인 ID는 기존 호환을 위해 `ag-bridge`를 유지합니다.

## 3. AGY Usage 설치

SillyTavern의 **확장 프로그램 → 확장 프로그램 설치**에 다음 주소를 입력합니다.

```text
https://github.com/STLoft/AGY-Usage
```

새로고침 후 마법봉 메뉴 또는 확장 설정에서 **AGY Usage**를 엽니다. 설치했는데 보이지 않으면 확장 프로그램 관리에서 활성화 상태를 확인하세요.

## 텍스트 연결프로필

AGY Usage의 **연결 설정**에서 모델·추론 단계를 선택하고 **대화 행의 연결**을 누릅니다. API 연결 화면에서 연결을 확인한 뒤 프로필로 저장하세요.

수동 설정:

| 항목 | 값 |
|---|---|
| API | Chat Completion |
| 공급자 | Custom / OpenAI 호환 |
| 주소 | `http://127.0.0.1:7860/v1` |
| API 키 | 비워 둠 |
| 모델 | 공식 CLI 목록에서 선택한 모델 ID |

모델별 추론 변형은 Usage에서 하나로 묶어 보여 주며 선택한 단계에 맞는 실제 ID를 입력합니다. 기존 프로필에 새 선택을 반영하려면 연결 설정을 다시 입력하고 프로필을 저장하세요.

다른 확장에서도 저장한 연결프로필을 선택할 수 있습니다. 확장 자체의 제한 시간이 짧으면 AGY 작업이 끝나기 전에 취소될 수 있고, 일부 확장은 실패 시 다른 API로 재시도합니다. 이 플러그인은 자동으로 다른 모델에 전환하지 않습니다.

CLI의 작업 중 설명이 결과에 섞이지 않도록 **완성된 최종 답변을 받은 뒤** 본문을 전달합니다. 진행 표시는 AGY Usage 창에서 확인할 수 있습니다. 텍스트 프로필의 이미지 첨부·영상·음성·외부 함수 호출은 지원하지 않습니다.

## 기존 이미지 생성 확장 연결

SillyTavern의 이미지 생성 확장을 켜고, AGY Usage의 **연결 설정 → 이미지 행의 연결**을 누릅니다.

| 항목 | 값 |
|---|---|
| 공급자 | AUTOMATIC1111 |
| 주소 | `http://127.0.0.1:7860` |
| 인증 | 비워 둠 |
| 모델 | `agy-image` |

공식 CLI의 내장 이미지 생성 기능을 사용하며, 실제 이미지 파일을 받아 PNG로 반환합니다. 별도의 이미지 엔진을 지정하는 기능은 없습니다. 한 번에 한 장을 지원하고 비율·해상도는 모델이 지원하는 가까운 값으로 생성됩니다. SD의 샘플러·스텝·CFG·시드 설정은 적용되지 않습니다.

Usage 안에 별도의 이미지 생성 화면은 없습니다. 기존 이미지 생성 확장에서 생성·저장·대화 추가를 사용하세요. API의 `img2img`는 PNG/JPEG/WebP 참고 이미지 최대 4장·합계 16MB를 받습니다.

## 잔량과 기록

- 잔량은 공식 `agy usage --json` 결과입니다. Gemini와 Claude·GPT 공유 그룹을 구분합니다. 계정에서 제공하지 않는 그룹은 `—`로 표시합니다.
- 잔량 조회는 최대 5분 캐시합니다. Usage의 잔량 새로고침 버튼으로 즉시 갱신합니다.
- 확장 기록은 서버의 `data/cli-state.json`에 최신 **1,000건**을 보관합니다. 시간으로 자동 만료하지 않으며 오래된 기록부터 교체합니다.
- 기록에는 시각·모델·성공 여부·소요 시간·CLI가 반환한 토큰 수 등을 저장합니다. 프롬프트·답변 본문·이미지 바이트는 사용 기록에 넣지 않습니다.
- 공식 CLI의 자체 대화·이미지 아티팩트 보관은 별개입니다. Usage의 기록 초기화는 그 파일이나 공식 구독 잔량을 초기화하지 않습니다.

## 기존 설치에서 업데이트

이 저장소를 Git으로 설치했다면 SillyTavern을 종료하고 실행합니다.

```sh
git -C plugins/AGY-Bridge pull --ff-only
```

의존성도 갱신한 뒤 SillyTavern을 다시 실행하세요.

```sh
cd plugins/AGY-Bridge
npm ci --omit=dev --ignore-scripts
```

예전 수동 설치 `plugins/ag-bridge`에서 옮길 때는 종료 후 해당 폴더를 `plugins` **밖으로** 백업하고 새 저장소를 설치하세요. 옛 1.x OAuth 브리지의 데이터·토큰은 가져오지 않습니다. 같은 2.x CLI 브리지의 사용 기록·설정을 유지하려면 새 플러그인을 처음 실행하기 전에 기존 `data/cli-state.json`만 새 플러그인의 같은 위치로 복사할 수 있습니다. 기존 폴더가 있는 상태에서 두 브리지를 동시에 켜지 마세요.

## 문제 해결

| 증상 | 확인 |
|---|---|
| 공식 CLI 확인 필요 | SillyTavern과 같은 환경에서 `agy --version` 실행 |
| 로그인·계정 확인 오류 | `agy` 및 `agy usage --json`의 안내 완료 |
| HTTP 503 / No capacity available | 선택 모델의 서버 용량 부족. 잔량이 남아 있어도 발생할 수 있음 |
| 주소·포트 충돌 | 다른 브리지나 중복 설치의 7860 사용 여부 확인 |
| 이미지 파일 없음 | CLI가 이미지 대신 거절·오류·설명만 반환했는지 확인 |
| 폰에서 `127.0.0.1` 연결 실패 | 위 주소는 ST **서버 내부 연결용**. 서버 없이 휴대폰에서 직접 접속하는 주소가 아님 |

CLI 경로를 자동으로 찾지 못하면 **ST 실행 전에** `ST_AGY_BIN`을 공식 실행 파일의 절대 경로로 지정하세요. 포트는 `ST_AGY_PORT`로 바꿀 수 있으며 기본값은 7860입니다. [설정·문제 해결](docs/CONFIGURATION.md)을 참고하세요.

## 지원·검증 범위

Windows에서 공식 CLI 로그인·텍스트 호출·잔량/모델 조회·이미지 생성·참고 이미지 편집과 PNG 반환을 확인했습니다. 자동 검사는 모의 CLI로 실행하므로 실제 계정의 사용 가능 여부를 보장하지 않습니다. macOS/Linux/Android의 범위는 [검증 문서](docs/TESTING.md)에 구분합니다.

Google의 공식 플러그인이 아닌 SillyTavern용 비공식 연결입니다. 공식 CLI를 수정하거나 OAuth 토큰을 직접 사용하는 방식은 포함하지 않습니다. 서비스 이용은 [Antigravity 약관](https://antigravity.google/terms/)과 [공식 안내](https://antigravity.google/docs/getting-started?tab=cli)를 확인하세요.

MIT License.
