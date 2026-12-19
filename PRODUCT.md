# KIVO

<!-- impeccable:product-schema 1 -->

## Platform

web

## Product Purpose

노션처럼 웹과 휴대폰에서 읽고 쓴 문서를 옵시디언처럼 일반 마크다운 파일로 관리한다. 사용자는 필요한 문서를 골라 GPT에 질문할 수 있다.

## Users

기존 마크다운 폴더를 탐색하며 문서에 근거한 답변을 얻으려는 개인 사용자를 대상으로 한다. 첫 버전은 개인용 서버를 가정한다.

## Stack

React와 TypeScript로 브라우저 화면을 구성하고 Node.js 서버에서 파일을 관리한다. 파일 소유권과 도구 간 이동성을 유지하기 위해 별도 본문 데이터베이스는 두지 않는다.

질문을 보내면 서버 컴퓨터에서 ChatGPT 계정으로 로그인한 Codex CLI를 `codex exec`로 실행한다. 모델은 GPT-6.3 Astra Ultra(`gpt-6.3-astra`, 추론 강도 `ultra`)로 고정한다.

## Capabilities and Constraints

관련 문서는 브라우저에서 찾는다. 사용자가 전송을 선택하면 CLI가 질문과 선택한 문서의 제목·전체 본문을 OpenAI에 보낸다. 추론은 OpenAI에서 이루어지며 CLI에 로그인한 계정의 사용량에 포함된다.

첫 버전에서는 한국어 문서함을 기본으로 하고 예시 문서는 실제 개인 자료와 분리한다. 사용자별 권한과 동시 공동 편집은 별도 설계가 필요하다.
