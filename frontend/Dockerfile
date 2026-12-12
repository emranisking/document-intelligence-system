FROM node:22-slim
WORKDIR /srv
COPY package*.json ./
RUN npm ci
COPY . .
# the /api proxy target is fixed at build time
ARG BACKEND_URL=http://api:3001
ENV BACKEND_URL=$BACKEND_URL
RUN npm run build
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["npm", "start"]
