# KIVO의 첫 버전에서 가져온 기능

문서는 폴더에 있는 마크다운 파일 하나다. 브라우저, 휴대폰, 로컬 도구가 같은 파일을 사용한다. 아래 비교는 두 제품의 주요 사용 흐름을 기준으로 한다.

| 작업 | 노션 | 옵시디언 | KIVO의 구현 방향 |
|---|---|---|---|
| 쓰기 | [블록](https://www.notion.com/help/what-is-a-block)으로 문단, 목록, 표 등을 배치한다. | [보관함](https://help.obsidian.md/Files+and+folders/How+Obsidian+stores+data)의 일반 텍스트 파일에 작성한다. | 제목과 본문, 체크박스와 표를 편집하고 같은 내용을 UTF-8 .md로 보관한다. |
| 분류 | [데이터베이스](https://www.notion.com/help/intro-to-databases)에서 페이지별 속성을 함께 본다. | [Bases](https://help.obsidian.md/bases)는 마크다운 속성으로 여러 보기를 만든다. | 폴더와 태그로 필터링하고 문서 속성을 표에서 정렬한다. |
| 연결 | 페이지를 링크하고 관련 자료로 이동한다. | [내부 링크](https://help.obsidian.md/Linking+notes+and+files/Internal+links)로 연결한 문서를 [그래프](https://help.obsidian.md/plugins/graph)로 탐색한다. | 본문의 위키 링크에서 나가는 연결과 들어오는 연결을 계산한다. |
| 접근 | [모바일 앱](https://www.notion.com/help/notion-for-mobile)에서도 읽고 편집하며 [권한](https://www.notion.com/help/sharing-and-permissions)으로 공유를 관리한다. | 로컬 파일을 쓰며 기기 간에는 별도 동기화 수단을 쓸 수 있다. | 개인용 서버 한 곳을 PC와 휴대폰 브라우저로 열고, 수정본이 충돌하면 덮어쓰기를 막는다. |
| LLM 활용 | 문서 안에서 필요한 본문을 골라 작업한다. | 일반 텍스트를 도구가 직접 읽을 수 있다. | 파일 직접 접근, 문맥 복사, 지정한 모델에 선택한 문서로 질문하는 경로를 제공한다. |

팀원별 접근 권한, 여러 사람이 동시에 같은 줄을 편집하는 기능, 완전한 오프라인 동기화, 임의 데이터베이스 수식, 플러그인 호환과 네이티브 앱은 첫 버전의 범위 밖이다.
