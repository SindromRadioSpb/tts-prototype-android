# -------------------------------------------------------
# LinguistPro — production Docker image
# Node 22 LTS Alpine · persistent server state in /app/data
# -------------------------------------------------------
FROM node:22-alpine AS deps

WORKDIR /app

# Build tools required to compile native sqlite3 binding via node-gyp.
# Keep the native source-build fallback available when a prebuilt binary
# cannot be downloaded. sqlite3 6 uses the maintained node-gyp 12 toolchain.
RUN apk add --no-cache python3 py3-setuptools make g++ gcc

# Copy package manifests first for layer-cache efficiency
COPY package.json package-lock.json ./

# Install production dependencies (scripts needed for sqlite3 native build)
RUN npm ci --only=production

# -------------------------------------------------------
# Final image
# -------------------------------------------------------
FROM node:22-alpine

WORKDIR /app

# The owner playlist preview only lists metadata. No media codecs or JS engine needed.
# Poppler draws the pages of the owner's books; a file without its own fonts comes out blank without the font.
RUN apk add --no-cache sqlite yt-dlp-core poppler-utils qpdf font-dejavu && python3 -I -m yt_dlp --version && pdftocairo -v && qpdf --version

# Copy production node_modules from deps stage
COPY --from=deps /app/node_modules ./node_modules

# Copy application source (everything not in .dockerignore)
COPY . .

# A fixed allowlist of source files and offline runtimes; models and user data stay local.
RUN node tools/knowledge-local/package.cjs

# Build only the separate text pilot into the image fallback. Never write or
# rebuild the legacy ulpan bundle on the persistent data volume.
RUN node scripts/course/build-course-data.cjs content/course/ulpan-cafe-b-pilot public/data/course

# Persistent data directory — mount a named volume here
# storage.js auto-creates sub-dirs (audio-cache, gemini-cache, backups, research)
VOLUME ["/app/data"]

# Override DATA_DIR so all sub-paths resolve correctly inside container
ENV DATA_DIR=/app/data \
    NODE_ENV=production \
    PORT=3000

EXPOSE 3000

CMD ["node", "server.js"]
