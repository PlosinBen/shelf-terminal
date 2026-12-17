---
type: reference
title: Notes 文字匯入
related:
  - persistence-formats
---

# Notes 文字匯入

`NotesImportDialog` 接收 `projectId`、`mode`、`onClose`、`onChanged`。成功建立至少一筆 Note 時呼叫 `onChanged`。呼叫端應在專案或模式切換時重新掛載對話框。對話框保留部分失敗與相對圖片提示，使用者關閉後回到 Notes。

`window.shelfApi.notesImport` 用 `start(projectId, mode)` 開啟原生多選或顯示遠端專案目前目錄。Main 從保存的專案取得連線和起始目錄，並依 WebContents、frame、專案和目標快照限制匯入 session。Renderer 收到顯示名稱與 session 產生的識別值。`browse(projectId, sessionId, folderId)` 只接受當前目錄發出的資料夾識別值，成功後撤銷上一層的所有選項。`commit(projectId, sessionId, fileIds)` 預先驗證整批識別值，再讀取使用者勾選的檔案。`close(projectId, sessionId)` 撤銷選擇。

本機檔案和遠端目錄均為唯讀來源。本機選擇器在本機與遠端專案皆可使用。遠端使用已保存專案的 POSIX 命令傳輸與 Python 3.7+，以目錄描述符及不追蹤 symlink 的開啟旗標驗證資料夾與檔案。遠端目標缺少相容的 Python 時，介面引導使用者將檔案存到本機後使用本機匯入。遠端只列一層的可瀏覽資料夾及 Markdown／文字一般檔案。每層遠端目錄或每次本機多選上限為 1,000 個符合範圍的項目。檔案須為 UTF-8 且符合 Notes 正文上限。

Main 經共用建立服務為每個成功檔案建立未完成的使用者 Note。標題為含副檔名的檔名，來源為選定 Project，目標為該 Project 的 root。正文保留 BOM、換行、來源 frontmatter 和圖片引用，圖片 bytes 留在原處。遠端讀取以 JSON 回傳開檔後取得的 byte 長度與 Base64 內容。遠端確認實際讀取長度，Main 確認回應結構及解碼長度。空檔同樣須有完整回應。結果以檔案識別值回報成功 Note ID、相對圖片提示或錯誤。成功項目在同個 session 不可重試。失敗項目仍可選擇重試。
