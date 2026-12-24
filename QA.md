# v1.0.5 검증 기록

검증 날짜: 2026-12-24 (Asia/Seoul)

## 변경 범위

- 직접 저장 API를 호출하던 가져오기를 실리 기본 파일 선택 처리 호출로 변경
- DataTransfer/File로 한 파일씩 전달하고 jQuery triggerHandler가 반환한 비동기 작업 완료를 기다림
- 기본 가져오기가 저장과 내부 테마 등록을 함께 수행해 새로고침 없이 적용 가능
- 기본 가져오기에서 변경하는 현재 테마 이름을 복구하고 사용자 CSS와 설정은 그대로 유지
- 기본 확인창을 사용하고 파일별 취소·실패 시 다음 파일 계속 처리
- 삭제·실패 후 내부에 남을 수 있는 이름과 충돌 방지
- 실행 파일 및 core.js URL, manifest/package 버전 1.0.5 일치

## 통과한 검사

- JavaScript 문법 검사: index.js, core.js
- `npm test`: 24개 통과
- 실제 공식 importTheme/saveTheme/getNewTheme/getThemeObject 및 파일 선택 change 처리 코드를 추출한 모의 환경 실행: 즉시 내부 등록·적용, 슬라이더 문자열/null 원문 유지, 누락 CSS 기본값, @import 확인 취소, 서버 저장 실패, 실패 후 다음 파일 가져오기, 현재 선택 복구 확인
- release 및 staging의 기본 가져오기 파일 선택 처리 확인
- manifest/package/README 버전 일치 및 GitHub 배포 파일 확인

자동 테스트는 기존 파싱·중복 이름·백업·일괄 처리·설정 저장 검증에 더해 비동기 등록 대기, 새로고침 없는 즉시 적용, 원문 옵션 전달, 현재 테마와 CSS 보존, 확인 취소, 저장 실패, 연결 불가 시 처리 및 파일별 순차 실행을 확인합니다.

## 기준 소스

- [power-user.js](https://github.com/SillyTavern/SillyTavern/blob/release/public/scripts/power-user.js): importTheme, saveTheme, getNewTheme, getThemeObject, ui_preset_import_file change
- [staging power-user.js](https://github.com/SillyTavern/SillyTavern/blob/staging/public/scripts/power-user.js): 기본 가져오기 파일 선택 처리
- [script.js](https://github.com/SillyTavern/SillyTavern/blob/release/public/script.js): saveSettingsDebounced export
- [themes.js](https://github.com/SillyTavern/SillyTavern/blob/release/src/endpoints/themes.js): 테마 저장·삭제 API

## 검증 한계

모의 DOM/네트워크 환경과 자동 테스트 결과이며 Android/Termux 실기기와 전체 실리태번 화면 실행 검증은 아닙니다. 사용자에게 오류가 난 실제 테마 JSON은 제공되지 않았습니다. 기본 가져오기 파일 입력 요소와 jQuery 비동기 change 처리에 의존하며 이 구조가 바뀌는 실리 버전에서는 추가 대응이 필요합니다. 삭제와 기본 가져오기 실패 후 남은 내부 이름 정리용 수동 새로고침 기능은 유지합니다.
