# KIVO 작업 지침

## 공통 원칙

- KIVO의 기능 기준은 웹, Electron 데스크탑 앱, iOS·Android 휴대폰 앱이 같습니다. 공용 동작을 바꿀 때는 세 플랫폼에 미치는 영향을 함께 확인하고, 필요한 변경과 검증을 같은 작업에서 처리합니다.
- 웹 UI와 API가 기능의 원본입니다. 모바일 앱은 연결 화면과 네이티브 셸만 번들하고, 검증된 KIVO 서버의 공용 React UI를 그대로 엽니다. 플랫폼별로 문서함 UI를 복제하지 않습니다.
- 데스크탑 전용 동작은 `window.kivoDesktop`으로, 휴대폰 앱 전용 동작은 `src/platform.ts`의 앱 모드로 구분합니다. 일반 웹 브라우저에서는 기존 동작이 바뀌지 않게 합니다.
- 모바일 네이티브 동작을 바꾸면 iOS(`ios/App/App/KivoMobile.swift`, `Info.plist`)와 Android(`KivoMobilePlugin.java`, `MainActivity.java`, `AndroidManifest.xml`)에 같은 정책을 반영합니다.
- 기존 사용자 데이터와 미커밋 변경을 덮어쓰지 않습니다. 실제 검증에는 별도 포트·임시 문서함·별도 비밀번호를 사용하고, 사용자의 `127.0.0.1:4317` 서버는 건드리지 않습니다.

## 모바일 보안 경계

- `capacitor.config.json`에 `server.allowNavigation: ["*"]`를 추가하지 않습니다. 원격 KIVO 페이지에 Capacitor 브리지 권한을 주지 않습니다.
- `KivoMobile.setServer`는 로컬 부트스트랩 출처에서만 호출할 수 있게 네이티브에서 다시 검증합니다. 허용 출처는 http/https, 계정 정보·경로·쿼리 없음, 루프백 아님 조건을 만족해야 합니다.
- WebView는 저장된 KIVO 서버 출처의 http/https 문서만 내부에서 엽니다. 외부 링크는 `kivo://open?url=...`를 거쳐 http/https/mailto만 시스템 브라우저나 메일 앱으로 넘깁니다.
- 서버 변경은 `kivo://connect`로 로컬 부트스트랩을 다시 열고 저장된 주소를 유지합니다. 비밀번호는 KIVO 로그인 화면에서만 입력하며 앱에 저장하지 않습니다.
- LAN HTTP는 신뢰할 수 있는 Wi-Fi에서만 사용합니다. 외부 접속은 HTTPS 리버스 프록시와 `KIVO_SECURE_COOKIE=true`를 사용합니다.
- 앱 모드는 `?kivoApp=1`과 세션 표시, Capacitor가 추가하는 `KIVOApp` 사용자 에이전트로 감지합니다. 일반 브라우저에서 `?kivoApp=1`만 붙여도 앱 모드가 되지 않아야 합니다.

## 주요 명령

```sh
npm run typecheck
npm test
npm run build
npm run test:e2e
npm run desktop:build
node scripts/test-electron.mjs

npm run mobile:build       # dist-mobile/ 부트스트랩 빌드
npm run mobile:sync        # 웹 UI·부트스트랩 빌드 + iOS/Android 동기화
npm run mobile:ios         # Xcode 열기
npm run mobile:android     # Android Studio 열기
npm run mobile:ios:run     # 선택한 iOS 시뮬레이터/기기에서 실행
npm run mobile:android:run # 선택한 Android 에뮬레이터/기기에서 실행
npm run mobile:android:release # 서명된 릴리스 APK -> release/mobile/KIVO-<version>-android.apk
python3 scripts/build-mobile-assets.py # KIVO 아이콘·스플래시 재생성
```

- `npm run mobile`은 휴대폰 브라우저용 LAN 서버 실행 모드입니다. 네이티브 앱 빌드 명령과 다릅니다.
- Node.js 22 환경에서는 Capacitor 8.x를 사용합니다. Capacitor 9는 Node.js 24 이상이 필요합니다.
- iOS는 Xcode와 Swift Package Manager, Android는 JDK 21과 Android SDK가 필요합니다. 생성된 네이티브 프로젝트의 의존성은 `npx cap sync`가 갱신합니다.

## 검증 매트릭스

| 변경 범위 | 최소 검증 |
| --- | --- |
| 공용 React UI·API | `npm run typecheck`, `npm test`, `npm run build`, 관련 Playwright 테스트, Electron 회귀 |
| 모바일 연결 화면 | `tests/mobile.test.ts`, `npm run mobile:sync`, iOS·Android 빌드 |
| 외부 링크·서버 전환 | 웹 단위 테스트와 iOS 시뮬레이터·Android 에뮬레이터에서 실제 클릭 확인 |
| 네이티브 플러그인·권한 | `xcodebuild` 시뮬레이터 빌드, `./gradlew assembleDebug`, 양쪽에서 연결·로그인·재실행 확인 |
| 아이콘·스플래시 | `python3 scripts/build-mobile-assets.py`, iOS·Android 실행 화면 확인 |

Android 릴리스 서명 키는 `~/.kivo/android`에 생성되며 백업해야 같은 서명으로 업데이트할 수 있습니다. iPhone 실기기 설치와 스토어 배포에는 플랫폼별 서명·프로비저닝이 추가로 필요합니다.
