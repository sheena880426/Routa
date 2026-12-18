# 本機讀取元件

- word.js — mammoth 1.13.1, mammoth.browser.min.js (npm mammoth, LICENSE.mammoth)
- excel.js — SheetJS CE 0.20.3, https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js (LICENSE.sheetjs)
- ocr.js, worker.js — tesseract.js 6.0.1 dist/tesseract.min.js and dist/worker.min.js (LICENSE.tesseract and *.LICENSE.txt)
- core.js — tesseract.js-core 6.1.2 tesseract-core-lstm.wasm.js (LICENSE.core)
- chi_tra.traineddata.gz, eng.traineddata.gz — @tesseract.js-data/chi_tra and @tesseract.js-data/eng 1.0.0, 4.0.0_best_int. Tesseract trained language data from https://github.com/tesseract-ocr/tessdata_fast (Apache 2.0, see LICENSE.tesseract).

scripts/build.mjs embeds these resources in both HTML outputs. No CDN required at runtime.
