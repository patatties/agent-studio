FROM node:22-alpine
WORKDIR /app
COPY server.js index.html ./
ENV AGENT_STUDIO_HOST=0.0.0.0 AGENT_STUDIO_DATA=/data
RUN mkdir /data && chown node:node /data
VOLUME /data
EXPOSE 4711
USER node
CMD ["node", "server.js"]
