FROM node:22-slim AS build
WORKDIR /srv
COPY package*.json ./
RUN npm ci
COPY tsconfig*.json ./
COPY src src
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /srv
COPY --from=build /srv/node_modules node_modules
COPY --from=build /srv/dist dist
RUN mkdir storage && chown node storage
USER node
EXPOSE 3001
CMD ["node", "dist/main.js"]
