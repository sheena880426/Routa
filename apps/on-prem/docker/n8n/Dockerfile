ARG N8N_VERSION=2.49.8

# 第一階段：從官方 Alpine 取得 7-Zip
# （n8n 2.x 的映像檔已移除 apk，無法在 n8n 映像檔裡直接安裝套件）
FROM alpine:3.23 AS sevenzip
RUN apk add --no-cache 7zip

# 第二階段：官方 n8n，加入 7-Zip 執行檔（指令名稱：7zz）
FROM n8nio/n8n:${N8N_VERSION}
USER root
COPY --from=sevenzip /usr/bin/7zz /usr/local/bin/7zz
USER node
