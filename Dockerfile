FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server.js hermes.js openrouter.js index.html kantoor.png project-names.json ./
ENV AGENT_STUDIO_HOST=0.0.0.0 AGENT_STUDIO_DATA=/data
ARG GIT_SHA="" GIT_PR="" BUILD_TIME=""
ENV AGENT_STUDIO_SHA=$GIT_SHA AGENT_STUDIO_PR=$GIT_PR AGENT_STUDIO_BUILT=$BUILD_TIME
RUN mkdir /data && chown node:node /data
VOLUME /data
EXPOSE 4711
USER node
CMD ["node", "server.js"]
