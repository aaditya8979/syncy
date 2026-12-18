FROM node:22-alpine

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

COPY src ./src
RUN mkdir -p /app/data

ENV PORT=3001
EXPOSE 3001

CMD ["node", "src/index.js"]

