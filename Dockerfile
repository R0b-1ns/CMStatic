FROM node:20-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production
EXPOSE 3000

# /app is owned by root after COPY, so the non-root `node` user cannot create
# the runtime directories it needs (.staging is created per-upload by
# scanUploadedZip). Pre-create and chown them before dropping privileges.
# /app/projects is normally replaced by the bind-mounted host volume, but
# creating it here keeps a volume-less `docker run` working too.
RUN mkdir -p /app/.staging /app/projects && chown -R node:node /app/.staging /app/projects

USER node

CMD ["npm", "start"]
