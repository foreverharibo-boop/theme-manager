# v1.0.3 검증 기록

검증 날짜: 2026-12-24 (Asia/Seoul)

## 통과한 검사

- `node --check index.js`, `node --check core.js`
- `npm test`: 자동 테스트 26개 통과
- manifest/package/README 버전 일치 및 GitHub 업로드 파일 확인
- v1.0.0 ZIP은 별도로 검증한 초기 배포본이며, 후속 버전은 GitHub 업데이트로 배포

## v1.0.3 부가 옵션 보정 및 모듈 갱신

원본 테마 JSON은 제공되지 않아 특정 파일 값이나 사용자 기기의 캐시 상태를 확정하지 않습니다. 알려지지 않은 슬라이더 모드 옵션값으로도 불러오기를 계속할 수 있게 바꾸고, 코드 캐시 재사용 가능성도 함께 처리했습니다.

- `enableZenSliders`/`enableLabMode`만 제한적으로 보정하며 다른 필드의 검사는 유지
- 유효한 현재 값 유지, 현재 값까지 무효면 false 기본값 사용
- 보정 안내는 작업 결과로 전달하고 저장 JSON에는 진단용 메타데이터를 추가하지 않음
- CSS·색상 및 원본 입력 객체의 불변성 검사
- 유효한 true/false 값에는 보정 안내가 나오지 않음
- manifest의 실행 URL 및 core.js import URL에 같은 릴리스 버전 적용
- 공식 확장 로더가 manifest의 js 경로를 script.src URL로 사용하는 구조 확인

## v1.0.2 불러오기 호환성

현재 값의 `typeof`로 알려진 옵션의 형식을 판단하던 검사를 수정했습니다. `enableZenSliders` 등을 명시적인 형식으로 판단하고, 0/1 및 문자열 불리언·유한 숫자 문자열을 변환합니다. null은 미지정 값으로 처리합니다. 호환되지 않는 현재 기본값을 복사하다가 정상 파일을 거부하지 않도록 했습니다.

추가 회귀 검사 7개:

- 불리언의 문자열·숫자 표현 변환 및 문자열 false의 의미 보존
- 현재 테마의 null/문자열/숫자 값과 무관하게 알려진 옵션 형식 판단
- null 옵션의 현재 값 보완·잘못된 현재 옵션 생략 및 CSS 유지
- 숫자 문자열 변환과 범위·비유한 값 검사
- 옵션의 객체·배열·모호한 값 거부
- 누락 옵션의 현재 값 정규화 및 원본 불변성
- 과거 형식 모의 테마 2개의 묶음 파싱→검사→배치 저장 경로 통과

오류가 표시된 실제 테마 JSON 파일은 제공되지 않아 원본 두 파일로 실행한 검사는 아닙니다.

## v1.0.1 표시 수정 검토

- 관리창과 바로가기 버튼의 크기를 줄이고 상단 버전·소개 문구 제거
- 일반 테마 행의 커스텀 CSS/저장 상태 설명 제거; 현재 적용·갱신 필요 상태만 유지
- 고정 색상값을 제거하고 SillyTavern `--SmartTheme*` CSS 변수를 사용
- 공식 `public/style.css`의 `input[type="checkbox"]:checked::before`가 기존 네이티브 체크표시와 중첩되는 원인 확인
- 이 확장의 체크박스에만 `::before`/`::after` 장식을 제거하고 네이티브 표시 하나 유지
- 기존 자동 검사 16개 통과. 파일 저장·삭제·적용 로직 변경 없음

## 자동 테스트 범위

1. 일반 테마 CSS·설정 유지와 누락 기본값 보완
2. 테마가 아닌 파일, 잘못된 타입·숫자 거부
3. 프로토타입 키·무관한 설정 제외
4. BOM JSON·파일명 대체·깨진 JSON 처리
5. 여러 테마 백업 직렬화와 복원 파싱
6. 기존 파일·같은 배치·대소문자 중복 이름 처리
7. 기존 슬래시 포함 이름의 서버 파일명 충돌 방지
8. 예약 파일명·긴 유니코드 이름·경로 문자 처리
9. 일부 실패 시 순차 작업 계속 진행 및 진행 수 집계
10. 500개 초과 묶음 거부
11. 기존 계정 API 사용·요청 헤더 유지·잘못된 목록 항목 제외
12. HTTP/네트워크 오류 표시·묵시적 쓰기 재시도 방지
13. 설정 저장 성공 이벤트 확인과 이벤트 리스너 정리
14. 특수문자 테마명의 정확한 선택 및 기본 change 이벤트 연결
15. 생성 중·메시지 수정 중·설정 저장 실패 시 새로고침 차단
16. 설정 저장 후 재열기 상태·검색어·입력 초안 보관

연결부 테스트는 실제 확장 모듈에 모의 네트워크·실리태번 전역 객체를 주입하여 실행했습니다. 실서버 통합 테스트는 아닙니다.

## 대조한 공식 소스

- [power-user.js](https://github.com/SillyTavern/SillyTavern/blob/release/public/scripts/power-user.js): `getThemeObject`, 기본 테마 선택 이벤트, 비공개 테마 목록
- [themes.js](https://github.com/SillyTavern/SillyTavern/blob/release/src/endpoints/themes.js): `/api/themes/save`, `/api/themes/delete`
- [settings.js](https://github.com/SillyTavern/SillyTavern/blob/release/src/endpoints/settings.js): `/api/settings/get`
- [script.js](https://github.com/SillyTavern/SillyTavern/blob/release/public/script.js): `saveSettings`, 설정·앱 초기화 이벤트
- [popup.js](https://github.com/SillyTavern/SillyTavern/blob/release/public/scripts/popup.js): 확인 반환값, 표시·닫기 API

대조 기준: release 1.20.1, 조회 시 release HEAD `591f1ebe607ef8939317be695b4c6235b98ae4fc`.

## 미검증 사항

브라우저 실행 환경에서 로컬 테스트 서버를 열지 못했습니다. 따라서 화면 배치·스크롤·파일 선택창·다운로드 권한, 실제 SillyTavern 전체 초기화 및 Android/Termux 실기기 동작은 검증 완료로 표시하지 않습니다. 다른 실리태번 버전과 커스텀 CSS 조합은 별도 확인이 필요합니다.
