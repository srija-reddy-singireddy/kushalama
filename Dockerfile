FROM node:24-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src src
COPY scripts scripts
COPY public public
COPY supabase supabase
USER node
ENV NODE_ENV=production
# New database changes are applied first. Each one only ever runs once.
CMD ["sh", "-c", "node scripts/migrate.ts && exec node src/server.ts"]
