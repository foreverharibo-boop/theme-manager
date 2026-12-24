# v1.0.4 검증 기록

검증 날짜: 2026-12-24 (Asia/Seoul)

## 변경 범위

- 옵션별 스키마·타입 검사, 숫자 범위 검사, 강제 변환, 슬라이더 옵션 보정 제거
- 테마 JSON 객체와 비어 있지 않은 이름만 확인
- 공식 `getNewTheme`와 동일하게 현재 테마를 바탕으로 지원되는 필드의 입력값을 그대로 덮어씀
- 누락된 필드는 현재 값 유지, 명시된 null·문자열·숫자·객체·배열은 임의로 변경하지 않음
- 일반 CSS url() 확인 제거, 기본 실리태번의 @import 확인 유지
- 확장 자체의 10MB·500개 제한 제거
- 중복 이름 처리, 파일별 실패 처리, 백업/복원, 적용/삭제 기능 유지
- 실행 파일 및 core.js 모듈 URL 버전 1.0.4 일치

## 통과한 검사

- JavaScript 문법 검사: index.js, core.js
- `npm test`: 19개 통과
- GitHub에서 읽은 실제 공식 `getNewTheme` 함수와 13개 입력 사례의 반환 결과 비교: 일치
- manifest/package/README 버전 일치 및 GitHub 배포 파일 확인

자동 테스트는 정상 테마·이름만 있는 테마·누락된 이름·잘못된 JSON, 여러 형태의 옵션값 원문 유지, 현재 값과의 형식 차이, 알려지지 않은 필드 제외, CSS 확인 범위, BOM, 501개 백업 파싱, 중복 파일명, 유니코드 이름, 배치 중 일부 실패, 요청 헤더, 설정 저장 실패와 새로고침 차단을 확인합니다.

## 기준 소스

SillyTavern release 1.20.1의 다음 공식 소스를 대조했습니다.

- [power-user.js](https://github.com/SillyTavern/SillyTavern/blob/release/public/scripts/power-user.js): importTheme, getNewTheme, getThemeObject
- [themes.js](https://github.com/SillyTavern/SillyTavern/blob/release/src/endpoints/themes.js): 테마 저장·삭제 API
- [extensions.js](https://github.com/SillyTavern/SillyTavern/blob/release/public/scripts/extensions.js): manifest.js 경로를 script.src로 사용하는 로더

## 검증 한계

테스트는 원문 옵션값이 저장 준비 단계에서 바뀌거나 거부되지 않는지와 모의 네트워크 연결부를 확인합니다. 사용자에게 오류가 난 실제 테마 JSON 파일은 제공되지 않아 그 파일 자체로 실행한 검사는 아닙니다. Android/Termux 실기기 및 전체 실리태번 화면 실행은 이번 검증에 포함되지 않습니다. 실리태번 자체가 해석할 수 없는 옵션을 가진 파일의 적용 결과까지 보장하지 않습니다.
