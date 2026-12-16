# 만천초등학교 산업안전 회람 서명

휴대폰으로 **만천초등학교 위치에서만** 산업안전 회람 확인서에 서명하고, 서명이 모이면
A4 세로 **회람 확인서**로 바로 인쇄·PDF 저장할 수 있는 웹 앱입니다.

- 앱: `index.html` (이 저장소의 GitHub Pages 주소) — 서버 주소는 `DEFAULT_SCRIPT_URL` 상수에 들어 있습니다.
- 자료 저장: 구글 시트 `만천초_산업안전_회람서명_DB` (비공개) — 교직원 명단·서명은 **시트에만** 있습니다.
- 서버: `apps-script/Code.gs` (Google Apps Script 웹 앱)

> 이 저장소에는 교직원 이름·연락처·사진 등 개인정보가 **한 건도 들어 있지 않습니다.**
> 명단은 앱이 실행될 때 비공개 시트에서 Apps Script를 통해 받아옵니다.

## 화면 구성

| 탭 | 내용 |
| --- | --- |
| ✍️ 서명하기 | 위치 확인 → 교직원 선택 → 손가락·S펜 서명 → 제출 |
| 📋 회람 현황 | 서명 완료 인원/전체, 미서명·서명완료 필터, 확인서 인쇄·PDF |
| ⚙️ 관리자 | 회람 내용(제목·자료·기간·방법·문구), 위치 중심·반경, 연락처 확인, 서명 삭제·초기화, 공유 링크 |

### 위치 확인(GPS)
- 기본 중심: 만천초등학교 `37.88435, 127.75770`, 반경 `200m` (관리자에서 100/200/300/500m 또는 제한 없음으로 변경)
- 반경 밖이면 서명란이 잠기고 제출 버튼이 열리지 않습니다.
- 브라우저의 위치 권한을 허용해야 하며, 실내에서는 오차가 커질 수 있습니다.

### 서명 저장 방식
- 서명은 캔버스에서 여백을 잘라 압축한 PNG(data URL)로 저장합니다.
- 같은 사람이 다시 서명하면 새 서명으로 덮어씁니다(중복 행이 쌓이지 않음).
- 서버가 제출된 좌표와 중심 좌표의 거리를 다시 계산해 반경 밖 서명을 거부합니다(앱 화면 조작으로 우회 불가).

## 설치 (관리자 1회)

### 1) 구글 시트
`만천초_산업안전_회람서명_DB` 스프레드시트에 세 개의 탭이 있습니다.

- `Staff` — `seq, name, role, duty, group, phoneLast4`
- `Campaigns` — `campaignId, title, material, period, method, noticeText, lat, lng, radiusM, requirePhoneLast4, active, updatedAt`
- `Signatures` — `campaignId, seq, name, role, sigDataUrl, signedDate, signedAt, lat, lng, distanceM`

`Staff`의 `phoneLast4`는 '연락처 뒤 4자리 확인'을 켰을 때만 쓰이며 앱으로는 전송되지 않습니다.
`Campaigns`에서 `active`가 `TRUE`인 줄이 현재 회람입니다.

### 2) Apps Script
1. 시트에서 **확장 프로그램 → Apps Script** 를 엽니다.
2. `apps-script/Code.gs` 내용을 그대로 붙여 넣고 저장합니다.
3. **배포 → 새 배포 → 웹 앱**
   - 다음 사용자로 실행: **나**
   - 액세스 권한: **모든 사용자**
4. 배포 후 나오는 `https://script.google.com/macros/s/…/exec` 주소를 복사합니다.

### 3) 앱 연결
배포 주소는 `index.html` 의 `DEFAULT_SCRIPT_URL` 에 미리 넣어 두었습니다. 앱을 열면 바로 서버에 연결됩니다.

- 주소를 바꿀 때: **⚙️ 관리자 → 서버 주소** 에서 새 `/exec` 주소로 고치거나, `…?script=…/exec` 링크로 한 번 열면 그 기기에 저장됩니다(저장된 주소가 기본값보다 우선).
- 교직원에게는 **🔗 교직원 공유 링크**를 복사해 보냅니다. (`…?script=…/exec` 형태라 각자 주소를 넣을 필요가 없습니다.)

### 4) GitHub Pages
저장소 **Settings → Pages** 에서 Source를 `Deploy from a branch`, Branch를 `main` / `root` 로 지정하면
`https://hong3256.github.io/mancheon-edu/` 에서 열립니다.

## 관리자
- 비밀번호는 코드에 적지 않고 **Apps Script 스크립트 속성** `ADMIN_PIN` 에 둡니다.
  (Apps Script → ⚙️ 프로젝트 설정 → 스크립트 속성 → 행 추가: `ADMIN_PIN` / 값 입력 → 저장)
  값을 넣지 않으면 관리자 탭에 '아직 설정되지 않았습니다' 안내가 나옵니다.
- 회람 기간이 지난 뒤 새 회람을 돌릴 때는 관리자 탭에서 기간·자료 문구를 고치고,
  필요하면 **서명 전체 초기화**를 누른 뒤 다시 서명을 받습니다.

## API 요약 (`Code.gs`)
| action | 방식 | 설명 |
| --- | --- | --- |
| `ping` | GET/POST | 상태 확인 |
| `state` | GET/POST | 현재 회람 + 명단(연락처 제외) + 서명 목록 |
| `sign` | POST | 위치·(선택)연락처 뒤 4자리 확인 후 서명 저장 |
| `adminCheck` | POST | 관리자 비밀번호 확인 |
| `adminSaveCampaign` | POST | 회람 내용·위치·반경 수정 |
| `adminDeleteSignature` | POST | 서명 1건 삭제 |
| `adminResetSignatures` | POST | 현재 회람 서명 전체 삭제 |

요청 본문은 `Content-Type: text/plain` 인 JSON 문자열입니다.

## 주의
- 공개 저장소에는 개인정보를 넣지 마세요. 명단·서명은 시트에서만 관리합니다.
- 서명 자료가 필요하면 시트 `Signatures` 탭을 내려받거나, 앱의 **인쇄 / PDF 저장**을 사용하세요.
