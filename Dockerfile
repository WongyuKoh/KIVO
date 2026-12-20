# KIVO 개인 서버 이미지
# 빌드: docker compose build  /  실행: docker compose up -d (compose.yaml 참고)

FROM node:22-bookworm-slim

WORKDIR /app

# 앱 디렉터리와 문서함(/app/vault)을 node 소유로 미리 만든다.
# named volume은 처음 연결될 때 이 소유권을 그대로 물려받는다.
RUN mkdir -p /app/vault && chown -R node:node /app

USER node
RUN mkdir -m 700 -p /home/node/.kivo

# 의존성 레이어를 먼저 만들어 소스만 바뀌면 npm ci를 다시 하지 않는다.
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY --chown=node:node tsconfig.json vite.config.ts index.html ./
COPY --chown=node:node public ./public
COPY --chown=node:node shared ./shared
COPY --chown=node:node server ./server
COPY --chown=node:node src ./src

# 빌드 후 devDependencies를 정리한다. tsx는 dependencies라 남는다.
RUN npm run build \
 && npm prune --omit=dev --no-audit --no-fund \
 && npm cache clean --force

ENV NODE_ENV=production \
    KIVO_HOST=0.0.0.0 \
    PORT=4317

EXPOSE 4317

VOLUME ["/app/vault"]

# KIVO_PASSWORD가 12자 미만이면 서버를 띄우지 않고 종료한다.
CMD ["sh", "-c", "if [ \"${#KIVO_PASSWORD}\" -lt 12 ]; then echo 'KIVO_PASSWORD는 12자 이상이어야 합니다.' >&2; exit 1; fi; exec npm start"]
