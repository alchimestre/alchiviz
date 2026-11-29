FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# The browser build needs no native addons, so their install scripts stay off.
RUN npm ci --ignore-scripts
COPY index.html tsconfig.json ./
COPY src ./src
RUN npm run build

FROM nginx:1.29-alpine
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
