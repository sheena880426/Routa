#!/bin/sh
# 測試用的假 7-Zip：只模擬 a / t / e 的行為與結束碼，不做真正加密。
# 用來驗證 routa-archive.sh 的流程控制（雜湊不符、磁碟滿、重跑、拒絕覆寫）。
# STUB_FAIL=a|t|e 可讓對應指令失敗，模擬磁碟滿或檔案損壞。
set -f
op="$1"; shift
pw=""; outdir=""; so=0
args=""
for a in "$@"; do
  case "$a" in
    -p*) pw="${a#-p}" ;;
    -o*) outdir="${a#-o}" ;;
    -so) so=1 ;;
    -t7z|-mhe=on|-y) ;;
    *) args="$args
$a" ;;
  esac
done
set -- $(printf '%s' "$args")
[ "$STUB_FAIL" = "$op" ] && exit 2
case "$op" in
  a) out="$1"; src="$2"
     { printf 'STUB7Z:%s\n%s\n' "$pw" "$(basename "$src")"; cat "$src"; } > "$out" || exit 2 ;;
  t) head -n1 "$1" | grep -qx "STUB7Z:$pw" || exit 2 ;;
  e) if [ "$so" = 1 ] && head -n1 "$1" | grep -q '^STUB7Z:'; then
       head -n1 "$1" | grep -qx "STUB7Z:$pw" || exit 2
       tail -n +3 "$1"; exit 0
     fi
     if [ "$so" = 1 ]; then
       # 模擬 7zz e -so <office 檔> <壓縮檔內路徑...>：用 Python zipfile 讀出內容
       python3 -I -c 'import sys,zipfile,fnmatch
z=zipfile.ZipFile(sys.argv[1])
for pat in sys.argv[2:]:
    for n in z.namelist():
        if fnmatch.fnmatch(n,pat): sys.stdout.buffer.write(z.read(n))' "$@" || exit 2
       exit 0
     fi
     head -n1 "$1" | grep -qx "STUB7Z:$pw" || exit 2
     name="$(sed -n 2p "$1")"
     tail -n +3 "$1" > "$outdir/$name" || exit 2 ;;
  *) exit 7 ;;
esac
exit 0
