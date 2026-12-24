# v1.0.7 검증 기록

검증 날짜: 2026-12-24 (Asia/Seoul)

## 변경 범위

- 고정 색상 3개를 사용하던 견본 DOM·CSS 제거
- 관리창 재열기 시 세션 캐시를 즉시 렌더링하고 서버 요청·로딩 상태 생략
- 첫 조회·수동 갱신·가져오기/삭제 전후 서버 확인 유지
- 진행 중인 조회 공유, 실패 후 재시도, 오래된 요청의 캐시 덮어쓰기 방지
- 설정 재로딩 시 캐시 초기화

### 유지한 v1.0.6 동작

- 직접 삭제 API를 호출하던 처리를 실리 기본 삭제 버튼의 비동기 처리로 변경
- 기본 삭제가 서버 파일·내부 테마 배열·선택 옵션을 함께 갱신해 새로고침 불필요
- 관리창의 일괄 확인에서 승인한 이름만, 실행 중인 한 건의 기본 삭제 확인창과 정확히 대조해 처리
- 관련 없는 팝업·가져오기 경고는 자동 확인하지 않으며 리스너는 성공·실패 모두 해제
- 기본 삭제의 자동 테마 변경 후 현재 이름·테마 설정·미저장 CSS·선택 상태 복구
- 사용 중인 테마를 삭제할 때는 승인한 대체 테마를 적용·저장한 후 삭제
- 실패한 기본 가져오기 복구용 새로고침은 유지하되 정상 삭제에는 표시하지 않음
- manifest/package 및 모듈 URL 버전 1.0.7 일치

## 통과한 검사

- 반복 조회와 빈 목록 캐시 재사용 확인
- 수동 갱신 후 새 목록 재사용, 동시 요청 공유, 실패 후 재시도 확인
- 캐시 무효화 전에 시작된 요청이 나중에 도착해도 새 목록을 덮어쓰지 않음 확인
- 설정 재로딩 및 가져오기/삭제 시 캐시 무효화 확인
- 실제 openManager 함수를 모의 DOM으로 열고 닫고 다시 열어 요청 1회, 즉시 목록 표시, 로딩 상태 및 색상 견본 없음 확인

- JavaScript 문법 검사: index.js, core.js
- `npm test`: 40개 통과
- 실제 공식 deleteTheme/importTheme/saveTheme/getNewTheme/getThemeObject/applyTheme 및 버튼·파일 선택 처리 코드를 추출한 모의 환경 실행
- 삭제 직후 서버 파일·내부 배열·선택 목록 제거 확인
- 같은 이름으로 즉시 재가져오기 후 해당 CSS 적용 확인
- 현재 이름, 미저장 CSS·색·글꼴 크기·와이프 모드 설정 복구 확인
- 삭제 서버 오류 시 파일·목록 유지, 이후 삭제 재시도 성공 확인
- 한 건에 대한 정확한 삭제 확인만 처리하고 리스너 해제 확인
- 현재 테마 삭제 시 대체 테마 적용·설정 저장이 삭제보다 먼저 수행됨을 확인
- 일괄 확인 취소 또는 대체 설정 저장 실패 시 삭제 요청 미실행 확인
- GitHub 배포 파일과 검증한 파일 일치 확인

## 기준 소스

- [power-user.js](https://github.com/SillyTavern/SillyTavern/blob/staging/public/scripts/power-user.js): deleteTheme, importTheme, saveTheme, getNewTheme, getThemeObject, applyTheme, 테마 조작 버튼 및 설정 이벤트
- [themeDelete.html](https://github.com/SillyTavern/SillyTavern/blob/staging/public/scripts/templates/themeDelete.html): 삭제 확인창의 종류와 대상 이름 식별
- [popup.js](https://github.com/SillyTavern/SillyTavern/blob/release/public/scripts/popup.js): POPUP_OPENED와 completeAffirmative

## 검증 한계

자동 테스트 및 실제 함수 소스를 실행하는 모의 DOM/네트워크 검증입니다. Chromium 실행 파일이 없는 환경이므로 브라우저 통합 렌더링 검증은 포함되지 않습니다. Android/Termux 실기기 검증은 포함되지 않습니다. 실리 기본 버튼·비동기 이벤트·삭제 확인 템플릿에 의존하며 해당 구조가 바뀌는 버전에서는 추가 대응이 필요합니다. 기본 삭제의 자동 테마 적용 과정에서 실리 자체 알림이 나타날 수 있습니다.

캐시는 현재 페이지 메모리에만 보관하며 영구 저장하지 않습니다. 외부 메뉴·다른 탭에서 변경한 목록은 수동으로 다시 읽어야 합니다.
