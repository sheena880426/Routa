#!/bin/sh
# Routa 歸檔（S6）：先在受限工作區產出並驗證，成功後才發布到正式目錄，絕不覆寫。
#
# 用法：sh /opt/routa/routa-archive.sh <fileId> <extension> <CATEGORY> <encrypt:0|1> <expectedSha256>
# 輸出：一行 JSON。已處理的失敗回 {"ok":false,"error":"..."} 且結束碼 0，讓 n8n 依內容分流。
#
# 參數已由 n8n Code 節點用 lib/routa-core.js 的 assertShellSafe 驗證；這裡再檢查一次。
# 原件永遠不在這裡：只處理 /files/staging 的受控副本，失敗時保留副本供復原與對帳。

FILES="${ROUTA_FILES:-/files}"
SEVENZIP="${ROUTA_7Z:-7zz}"
PW_FILE="${ROUTA_PW_FILE:-/run/secrets/routa_archive_password}"

FID="$1"; EXT="$2"; CAT="$3"; ENC="$4"; EXPECTED="$5"

out() { printf '%s\n' "$1"; exit 0; }
fail() { [ -n "$WORK" ] && rm -rf "$WORK"; out "{\"ok\":false,\"error\":\"$1\"}"; }

echo "$FID" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' || fail bad_file_id
echo "$EXT" | grep -Eq '^[a-z0-9]{1,10}$' || fail bad_extension
echo "$CAT" | grep -Eq '^(CONTRACT|INVOICE|HR|MEETING|POLICY|PROCEDURE|SPEC|RECORD|CODE|PHOTO|OTHER)$' || fail bad_category
echo "$ENC" | grep -Eq '^[01]$' || fail bad_encrypt_flag
echo "$EXPECTED" | grep -Eq '^[0-9a-f]{64}$' || fail bad_expected_hash

SRC="$FILES/staging/$FID.$EXT"
DEST_DIR="$FILES/archive/$CAT"
if [ "$ENC" = 1 ]; then DEST="$DEST_DIR/$FID.$EXT.7z"; else DEST="$DEST_DIR/$FID.$EXT"; fi
WORK=""

hash_of() { sha256sum "$1" 2>/dev/null | cut -d' ' -f1; }

# 驗證一份成品：加密檔要能用密碼解開且還原內容雜湊等於原檔
verify_artifact() {
  A="$1"; V="$2"
  if [ "$ENC" = 1 ]; then
    PW="$(cat "$PW_FILE" 2>/dev/null)" || return 1
    [ -n "$PW" ] || return 1
    "$SEVENZIP" t -p"$PW" "$A" >/dev/null 2>&1 || return 1
    rm -rf "$V"; mkdir -p "$V" || return 1
    "$SEVENZIP" e -y -p"$PW" -o"$V" "$A" >/dev/null 2>&1 || return 1
    R="$(hash_of "$V/$FID.$EXT")"
  else
    R="$(hash_of "$A")"
  fi
  [ "$R" = "$EXPECTED" ]
}

# 重跑保護：正式檔已存在時只驗證，不產生第二份
if [ -e "$DEST" ]; then
  WORK="$FILES/work/$FID.check"
  if verify_artifact "$DEST" "$WORK/restore"; then
    rm -rf "$WORK"
    out "{\"ok\":true,\"alreadyArchived\":true,\"archivePath\":\"$DEST\",\"archiveSha256\":\"$(hash_of "$DEST")\",\"encrypted\":$([ "$ENC" = 1 ] && echo true || echo false)}"
  fi
  fail dest_exists_mismatch
fi

[ -f "$SRC" ] || fail source_missing
[ "$(hash_of "$SRC")" = "$EXPECTED" ] || fail source_hash_mismatch

WORK="$FILES/work/$FID"
rm -rf "$WORK"
mkdir -p "$WORK" || fail work_dir_failed

if [ "$ENC" = 1 ]; then
  PW="$(cat "$PW_FILE" 2>/dev/null)"
  [ -n "$PW" ] || fail password_unavailable
  OUT="$WORK/out.7z"
  "$SEVENZIP" a -t7z -mhe=on -p"$PW" "$OUT" "$SRC" >/dev/null 2>&1 || fail encrypt_failed
else
  OUT="$WORK/out"
  cp "$SRC" "$OUT" 2>/dev/null || fail copy_failed
fi

verify_artifact "$OUT" "$WORK/restore" || fail verify_failed
OUT_HASH="$(hash_of "$OUT")"
[ -n "$OUT_HASH" ] || fail hash_failed

mkdir -p "$DEST_DIR" || fail dest_dir_failed
# 同一個 /files 掛載點內 mv 是原子改名；-n 不覆寫既有檔
mv -n "$OUT" "$DEST" 2>/dev/null || fail publish_failed
[ "$(hash_of "$DEST")" = "$OUT_HASH" ] || fail publish_verify_failed
rm -rf "$WORK"

out "{\"ok\":true,\"alreadyArchived\":false,\"archivePath\":\"$DEST\",\"archiveSha256\":\"$OUT_HASH\",\"encrypted\":$([ "$ENC" = 1 ] && echo true || echo false)}"
