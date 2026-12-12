FROM node:22-alpine

WORKDIR /app

RUN npm init -y \
    && npm install --omit=dev --save-exact @bgx4k3p/huly-mcp-server@2.2.4 @hcengineering/api-client@0.7.18

ENV PORT=3001
EXPOSE 3001
COPY token-verifier.mjs run.mjs ./

CMD ["node", "run.mjs"]
