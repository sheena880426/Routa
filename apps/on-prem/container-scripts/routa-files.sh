#!/bin/sh
# Routa 暫存檔小工具（S2、S7）。只接受 fileId 與副檔名，不接受任何路徑。
#
#   sh /opt/routa/routa-files.sh hash       <fileId> <ext>   → {"exists":true,"sha256":"..."} 或 {"exists":false}
#   sh /opt/routa/routa-files.sh office     <fileId> <ext>   → 擷取 docx/xlsx/pptx 文字到 stdout（有上限）
#   sh /opt/routa/routa-files.sh clean      <fileId> <ext>   → 刪除該任務的暫存副本與工作區
#   sh /opt/routa/routa-files.sh quarantine <fileId> <ext> <rejected|failed> → 移到分區保存

FILES="${ROUTA_FILES:-/files}"
SEVENZIP="${ROUTA_7Z:-7zz}"
OFFICE_CAP_BYTES="${ROUTA_OFFICE_CAP_BYTES:-600001}"   # 比上限多 1 byte，讓呼叫端知道是否被截斷

CMD="$1"; FID="$2"; EXT="$3"; KIND="$4"
die() { printf '{"ok":false,"error":"%s"}\n' "$1"; exit 0; }

echo "$FID" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' || die bad_file_id
echo "$EXT" | grep -Eq '^[a-z0-9]{1,10}$' || die bad_extension
F="$FILES/staging/$FID.$EXT"

case "$CMD" in
  hash)
    if [ -f "$F" ]; then
      H="$(sha256sum "$F" | cut -d' ' -f1)"
      printf '{"exists":true,"sha256":"%s"}\n' "$H"
    else
      printf '{"exists":false}\n'
    fi
    ;;
  office)
    case "$EXT" in
      docx) P="word/document.xml" ;;
      xlsx) P="xl/sharedStrings.xml xl/worksheets/sheet*.xml" ;;
      pptx) P="ppt/slides/slide*.xml" ;;
      *) die unsupported_office_type ;;
    esac
    [ -f "$F" ] || die source_missing
    set -f   # 不展開 sheet*.xml，交給 7-Zip 比對壓縮檔內的名稱
    # head 限制輸出量，避免解壓炸彈；超過上限由呼叫端標示截斷
    "$SEVENZIP" e -so "$F" $P 2>/dev/null \
      | sed -e 's#</w:p># #g' -e 's#</a:p># #g' -e 's#</si># #g' -e 's#</c># #g' -e 's#<[^>]*>##g' \
      | head -c "$OFFICE_CAP_BYTES"
    exit 0
    ;;
  clean)
    [ -x "$FILES/staging" ] && [ -x "$FILES/work" ] || die inaccessible
    rm -f "$F" || die clean_failed
    rm -rf "$FILES/work/$FID" "$FILES/work/$FID.check" || die clean_failed
    [ ! -e "$F" ] && [ ! -L "$F" ] || die clean_failed
    printf '{"ok":true}\n'
    ;;
  quarantine)
    echo "$KIND" | grep -Eq '^(rejected|failed)$' || die bad_kind
    mkdir -p "$FILES/quarantine/$KIND" || die quarantine_dir_failed
    if [ -f "$F" ]; then mv -n "$F" "$FILES/quarantine/$KIND/$FID.$EXT" || die move_failed; fi
    rm -rf "$FILES/work/$FID"
    printf '{"ok":true}\n'
    ;;
  *) die unknown_command ;;
esac
