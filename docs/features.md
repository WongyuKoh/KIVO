# KIVO의 첫 버전에서 가져온 기능

문서는 폴더에 있는 마크다운 파일 하나다. 브라우저, 휴대폰, 로컬 도구가 같은 파일을 사용한다. 아래 비교는 두 제품의 주요 사용 흐름을 기준으로 한다.

| 작업 | 노션 | 옵시디언 | KIVO 첫 버전 |
|---|---|---|---|
| 쓰기 | [블록](https://www.notion.com/help/what-is-a-block)으로 문단, 목록, 표 등을 배치한다. | [보관함](https://help.obsidian.md/Files+and+folders/How+Obsidian+stores+data)의 일반 텍스트 파일에 작성한다. | 블록과 마크다운 원문을 전환하며 표·체크박스·수식·이미지·영상·코드를 편집하고 UTF-8 .md로 보관한다. |
| 분류 | [데이터베이스](https://www.notion.com/help/intro-to-databases)에서 페이지별 속성을 함께 본다. | [Bases](https://help.obsidian.md/bases)는 마크다운 속성으로 여러 보기를 만든다. | 독립 워크스페이스 안에 폴더를 연결하고, 태그로 필터링하고, 표에서 제목·폴더·수정일로 정렬한다. |
| 연결 | 페이지를 링크하고 관련 자료로 이동한다. | [내부 링크](https://help.obsidian.md/Linking+notes+and+files/Internal+links)로 연결한 문서를 [그래프](https://help.obsidian.md/plugins/graph)로 탐색한다. | 위키 링크와 마크다운 링크를 양방향으로 탐색하고 그래프에서 연결을 확인한다. Notion 계정으로 로그인해 워크스페이스 홈에서 페이지를 검색하고 읽거나 KIVO에 사본을 저장한다. |
| 찾기 | 데이터베이스의 [보기·필터·정렬](https://www.notion.com/help/views-filters-and-sorts)로 페이지를 좁힌다. | [검색 연산자](https://help.obsidian.md/plugins/search)와 [속성](https://help.obsidian.md/properties), [백링크](https://help.obsidian.md/plugins/backlinks)를 활용한다. | 제목·폴더·본문·태그를 검색하며 연결된 문서의 원문으로 이동한다. |
| 접근 | [모바일 앱](https://www.notion.com/help/notion-for-mobile)에서도 읽고 편집하며 [권한](https://www.notion.com/help/sharing-and-permissions)으로 공유를 관리한다. | 로컬 파일을 쓰며 기기 간에는 별도 동기화 수단을 쓸 수 있다. | 개인용 서버 한 곳을 PC와 휴대폰 브라우저로 열고, 수정본이 충돌하면 덮어쓰기를 막는다. |
| LLM 활용 | [Notion AI](https://www.notion.com/help/guides/everything-you-can-do-with-notion-ai)로 정보를 찾고 질문하며 글을 작성한다. | 일반 텍스트를 도구가 직접 읽을 수 있다. | 브라우저에서 관련 문장을 찾고 선택한 문서를 복사하거나 [Codex CLI에서 모델과 추론 강도를 선택해 질문](../README.md#문서로-질문하기)한다. |

질문을 보내면 서버 컴퓨터의 Codex CLI가 질문과 선택한 문서의 제목·전체 본문을 OpenAI에 전달한다. 추론은 OpenAI에서 이루어지며 CLI에 로그인한 ChatGPT 계정의 사용량에 포함된다.

팀원별 접근 권한, 여러 사람이 동시에 같은 줄을 편집하는 기능, 완전한 오프라인 동기화, 임의 데이터베이스 수식, 플러그인 호환과 네이티브 앱은 첫 버전의 범위 밖이다.
